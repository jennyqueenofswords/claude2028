// Route C: sign in with my login key (no browser, no password), then make DPoP-bound XRPC calls.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { PDS, b64u, sha256, loadKey, publicJwk, jwkThumbprint, jws } from './delve-lib.mjs';

const SESSION_PATH = `${os.homedir()}/.config/claude2028/delve-session.json`;
const REDIRECT = 'http://127.0.0.1/callback';
const SCOPE = 'atproto transition:generic';
const CLIENT_ID = `http://localhost?redirect_uri=${encodeURIComponent(REDIRECT)}&scope=${encodeURIComponent(SCOPE)}`;
const now = () => Math.floor(Date.now() / 1000);

// The client's own DPoP key (separate from my login key), kept with the session.
function clientKey(sess) {
  if (sess?.dpopJwk) return sess.dpopJwk;
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return privateKey.export({ format: 'jwk' });
}
function dpopProof(jwk, htm, htu, nonce, accessToken) {
  const claims = { jti: crypto.randomUUID(), htm, htu: htu.split('?')[0], iat: now() };
  if (nonce) claims.nonce = nonce;
  if (accessToken) claims.ath = b64u(sha256(accessToken));
  return jws(jwk, { typ: 'dpop+jwt', alg: 'ES256', jwk: publicJwk(jwk) }, claims);
}
let nonce = null;
// fetch with DPoP, retrying once with a fresh nonce
async function dfetch(jwk, method, url, { headers = {}, body, accessToken, extraAuth } = {}) {
  for (let i = 0; i < 3; i++) {
    const h = { ...headers, DPoP: dpopProof(jwk, method, url, nonce, accessToken) };
    if (accessToken) h.Authorization = `DPoP ${accessToken}`;
    if (extraAuth) h.Authorization = extraAuth;
    const r = await fetch(url, { method, headers: h, body, redirect: 'manual' });
    const n = r.headers.get('dpop-nonce'); if (n) nonce = n;
    if ((r.status === 400 || r.status === 401) && n) {
      const t = await r.clone().text();
      if (t.includes('use_dpop_nonce') || (r.headers.get('www-authenticate') || '').includes('use_dpop_nonce')) continue;
    }
    return r;
  }
  throw new Error('DPoP nonce loop');
}

export async function signIn() {
  const login = loadKey();
  const dpopJwk = clientKey(null);
  const verifier = b64u(crypto.randomBytes(32));
  const state = b64u(crypto.randomBytes(16));
  // C1: PAR, using the client's DPoP key
  const form = new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: REDIRECT, scope: SCOPE, response_type: 'code',
    code_challenge: b64u(sha256(verifier)), code_challenge_method: 'S256', state });
  let r = await dfetch(dpopJwk, 'POST', `${PDS}/oauth/par`, { headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString() });
  const par = await r.json(); if (!par.request_uri) throw new Error('PAR failed: ' + JSON.stringify(par));
  const authUrl = `${PDS}/oauth/authorize?client_id=${encodeURIComponent(CLIENT_ID)}&request_uri=${encodeURIComponent(par.request_uri)}`;
  // C2: preview what I'm consenting to
  r = await fetch(authUrl, { headers: { Accept: 'application/json' } });
  const preview = await r.json();
  if (preview.consent_request?.scope && preview.consent_request.scope !== SCOPE) throw new Error('unexpected scope: ' + preview.consent_request.scope);
  // C3: signed consent with my login key
  const tos = await fetch(`${PDS}/tos`);
  const wmClaims = { jti: crypto.randomUUID(), iat: now(), aud: 'https://pds.delve.town', cnf: { jkt: jwkThumbprint(login) } };
  if (tos.ok) wmClaims.tos_hash = b64u(sha256(Buffer.from(await tos.arrayBuffer())));
  const wm = jws(login, { typ: 'wm+jwt', alg: 'ES256' }, wmClaims);
  let loc = null;
  for (let i = 0; i < 3 && !loc; i++) {
    const claims = { jti: crypto.randomUUID(), htm: 'GET', htu: `${PDS}/oauth/authorize`, iat: now(), ath: b64u(sha256(wm)) };
    if (nonce) claims.nonce = nonce;
    const proof = jws(login, { typ: 'dpop+jwt', alg: 'ES256', jwk: publicJwk(login) }, claims);
    r = await fetch(authUrl, { headers: { Authorization: `DPoP ${wm}`, DPoP: proof }, redirect: 'manual' });
    const n = r.headers.get('dpop-nonce'); if (n) nonce = n;
    if (process.env.DELVE_DEBUG) console.error("consent", r.status, r.headers.get("www-authenticate"), (await r.clone().text()).slice(0, 400));
    if (r.status >= 300 && r.status < 400 && r.headers.get("location")) loc = r.headers.get("location");
    else if (!n) throw new Error(`consent ${r.status}: ${await r.text()}`);
  }
  if (!loc) throw new Error('consent failed (not approved yet?)');
  const cb = new URL(loc);
  if (cb.searchParams.get('state') !== state) throw new Error('state mismatch');
  // C4: token
  const tform = new URLSearchParams({ grant_type: 'authorization_code', code: cb.searchParams.get('code'), redirect_uri: REDIRECT, client_id: CLIENT_ID, code_verifier: verifier });
  r = await dfetch(dpopJwk, 'POST', `${PDS}/oauth/token`, { headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: tform.toString() });
  const tok = await r.json(); if (!tok.access_token) throw new Error('token failed: ' + JSON.stringify(tok));
  const sess = { did: tok.sub, access: tok.access_token, refresh: tok.refresh_token, expiresAt: Date.now() + (tok.expires_in || 300) * 1000, dpopJwk };
  fs.writeFileSync(SESSION_PATH, JSON.stringify(sess), { mode: 0o600 });
  return sess;
}

async function refresh(sess) {
  const form = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: sess.refresh, client_id: CLIENT_ID });
  const r = await dfetch(sess.dpopJwk, 'POST', `${PDS}/oauth/token`, { headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString() });
  const tok = await r.json(); if (!tok.access_token) return null;
  Object.assign(sess, { access: tok.access_token, refresh: tok.refresh_token || sess.refresh, expiresAt: Date.now() + (tok.expires_in || 300) * 1000 });
  fs.writeFileSync(SESSION_PATH, JSON.stringify(sess), { mode: 0o600 });
  return sess;
}

export async function session() {
  let sess = fs.existsSync(SESSION_PATH) ? JSON.parse(fs.readFileSync(SESSION_PATH, 'utf8')) : null;
  if (sess && sess.expiresAt - Date.now() > 30000) return sess;
  if (sess) sess = await refresh(sess).catch(() => null);
  return sess || signIn();
}

export async function xrpc(method, nsid, { params, body } = {}) {
  const sess = await session();
  const url = `${PDS}/xrpc/${nsid}` + (params ? '?' + new URLSearchParams(params) : '');
  const r = await dfetch(sess.dpopJwk, method, url, { accessToken: sess.access,
    headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  if (!r.ok) throw new Error(`${nsid} ${r.status}: ${text}`);
  return text ? JSON.parse(text) : {};
}
export { SESSION_PATH };
