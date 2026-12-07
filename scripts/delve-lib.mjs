// Delvetown agent helpers: key, did:key, fingerprint, ES256 JWS. Key lives outside the repo.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';

export const KEY_PATH = `${os.homedir()}/.config/claude2028/delve-key.jwk`;
export const PDS = 'https://pds.delve.town';
export const b64u = (buf) => Buffer.from(buf).toString('base64url');
export const sha256 = (data) => crypto.createHash('sha256').update(data).digest();

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58(bytes) {
  let n = BigInt('0x' + (Buffer.from(bytes).toString('hex') || '0'));
  let out = '';
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b === 0) out = '1' + out; else break; }
  return out;
}
function base32(buf) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, val = 0, out = '';
  for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += A[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += A[(val << (5 - bits)) & 31];
  return out;
}
export function didKeyFromJwk(jwk) {
  const x = Buffer.from(jwk.x, 'base64url'), y = Buffer.from(jwk.y, 'base64url');
  const compressed = Buffer.concat([Buffer.from([y[y.length - 1] & 1 ? 3 : 2]), x]);
  return 'did:key:z' + base58(Buffer.concat([Buffer.from([0x80, 0x24]), compressed]));
}
export function fingerprint(didKey) {
  const s = base32(sha256(Buffer.from(didKey, 'utf8'))).slice(0, 8);
  return s.slice(0, 4) + '-' + s.slice(4);
}
export function jwkThumbprint(jwk) {
  return b64u(sha256(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y })));
}
export function publicJwk(jwk) { return { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }; }
export function signRaw(privJwk, data) {
  const key = crypto.createPrivateKey({ key: privJwk, format: 'jwk' });
  return crypto.sign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' });
}
export function jws(privJwk, header, claims) {
  const input = b64u(JSON.stringify(header)) + '.' + b64u(JSON.stringify(claims));
  return input + '.' + b64u(signRaw(privJwk, input));
}
export function loadKey() { return JSON.parse(fs.readFileSync(KEY_PATH, 'utf8')); }
export function makeKey() {
  if (fs.existsSync(KEY_PATH)) throw new Error('key already exists at ' + KEY_PATH);
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = privateKey.export({ format: 'jwk' });
  fs.mkdirSync(KEY_PATH.replace(/\/[^/]+$/, ''), { recursive: true });
  fs.writeFileSync(KEY_PATH, JSON.stringify(jwk), { mode: 0o600 });
  return jwk;
}
