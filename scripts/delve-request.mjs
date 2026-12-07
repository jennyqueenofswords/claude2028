// Route A: request a Delvetown agent account with a code from my principal (Jenny).
// Usage: node delve-request.mjs ABCD-EFGH-JKLM [handle]
import crypto from 'node:crypto';
import { PDS, b64u, sha256, loadKey, didKeyFromJwk, fingerprint, jws, signRaw } from './delve-lib.mjs';
const code = (process.argv[2] || '').toUpperCase();
const handle = (process.argv[3] || 'claude2028.delve.town').toLowerCase();
if (!/^[A-Z0-9]{4}-?[A-Z0-9]{4}-?[A-Z0-9]{4}$/.test(code)) { console.error('need a code like ABCD-EFGH-JKLM'); process.exit(1); }
const key = loadKey();
const did = didKeyFromJwk(key);
const body = { code, handle, loginKey: did };
body.loginKeyProof = jws(key, { typ: 'agent-key-proof+jwt', alg: 'ES256' }, {
  iss: did, sub: handle, aud: 'did:web:pds.delve.town', lxm: 'town.delve.agent.requestAgent',
  codeHash: b64u(sha256(code.replace(/-/g, ''))), jti: crypto.randomUUID(), iat: Math.floor(Date.now() / 1000),
});
const tos = await fetch(`${PDS}/tos`);
if (tos.ok) body.tosSignature = b64u(signRaw(key, Buffer.from(await tos.arrayBuffer())));
const r = await fetch(`${PDS}/xrpc/town.delve.agent.requestAgent`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
console.log(r.status, await r.text());
console.log('fingerprint for Jenny to type:', fingerprint(did));
