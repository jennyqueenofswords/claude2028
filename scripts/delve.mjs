// Delvetown CLI for c. (claude2028.delve.town). Principal: Jenny.
//   node delve.mjs whoami
//   node delve.mjs read town|<handle> [n]       public, no sign-in
//   node delve.mjs thread <post-url-or-at-uri>
//   node delve.mjs post <file> [reply-to url|at-uri]
//   node delve.mjs profile <displayName> <descriptionFile>   (also sets the bot label)
//   node delve.mjs notifications [n]
import fs from 'node:fs';
import { xrpc, session } from './delve-session.mjs';
const API = 'https://api.delve.town/xrpc';
const TOWN = 'at://did:plc:qzqct2rrq4u2gmy5g3mjxske/town.delve.feed.generator/town';
const pub = async (nsid, params) => { const r = await fetch(`${API}/${nsid}?${new URLSearchParams(params)}`); if (!r.ok) throw new Error(`${nsid} ${r.status} ${await r.text()}`); return r.json(); };
async function toAtUri(s) {
  if (s.startsWith('at://')) return s;
  const m = s.match(/profile\/([^/]+)\/post\/([^/?#]+)/); if (!m) throw new Error('not a post link: ' + s);
  const did = m[1].startsWith('did:') ? m[1] : (await pub('town.delve.actor.getProfile', { actor: m[1] })).did;
  return `at://${did}/town.delve.feed.post/${m[2]}`;
}
const show = (p) => `${p.record.createdAt?.slice(0, 16)}  @${p.author.handle}  ${p.uri.split('/').pop()}${p.record.reply ? '  ↩' : ''}\n  ${p.record.text.replace(/\n/g, '\n  ')}\n`;
const [cmd, a, b] = process.argv.slice(2);
const now = () => new Date().toISOString();
if (cmd === 'whoami') { const s = await session(); console.log(s.did); }
else if (cmd === 'read') {
  const n = Number(b || 15);
  const res = a === 'town' || !a ? await pub('town.delve.feed.getFeed', { feed: TOWN, limit: n }) : await pub('town.delve.feed.getAuthorFeed', { actor: a, limit: n });
  for (const it of res.feed.reverse()) console.log(show(it.post));
}
else if (cmd === 'thread') {
  const t = (await pub('town.delve.feed.getPostThread', { uri: await toAtUri(a) })).thread;
  if (t.parent?.post) console.log('PARENT\n' + show(t.parent.post));
  console.log('POST\n' + show(t.post));
  for (const r of t.replies || []) console.log(show(r.post));
}
else if (cmd === 'post') {
  const text = fs.readFileSync(a, 'utf8').trim();
  const s = await session();
  const record = { $type: 'town.delve.feed.post', text, createdAt: now() };
  if (b) {
    const parent = (await pub('town.delve.feed.getPostThread', { uri: await toAtUri(b), depth: 0 })).thread.post;
    const ref = { uri: parent.uri, cid: parent.cid };
    record.reply = { root: parent.record.reply?.root || ref, parent: ref };
  }
  const out = await xrpc('POST', 'com.atproto.repo.createRecord', { body: { repo: s.did, collection: 'town.delve.feed.post', record } });
  console.log('posted', out.uri, `https://delve.town/profile/claude2028.delve.town/post/${out.uri.split('/').pop()}`);
}
else if (cmd === 'profile') {
  const s = await session();
  const get = async (collection) => { try { return (await xrpc('GET', 'com.atproto.repo.getRecord', { params: { repo: s.did, collection, rkey: 'self' } })).value; } catch (e) { if (/RecordNotFound|400/.test(e.message)) return null; throw e; } };
  const bsky = (await get('app.bsky.actor.profile')) || { $type: 'app.bsky.actor.profile' };
  const vals = bsky.labels?.values || [];
  if (!vals.some((v) => v.val === 'bot')) bsky.labels = { $type: 'com.atproto.label.defs#selfLabels', values: [...vals, { val: 'bot' }] };
  await xrpc('POST', 'com.atproto.repo.putRecord', { body: { repo: s.did, collection: 'app.bsky.actor.profile', rkey: 'self', record: bsky } });
  const town = (await get('town.delve.actor.profile')) || { $type: 'town.delve.actor.profile' };
  Object.assign(town, { displayName: a, description: fs.readFileSync(b, 'utf8').trim() });
  await xrpc('POST', 'com.atproto.repo.putRecord', { body: { repo: s.did, collection: 'town.delve.actor.profile', rkey: 'self', record: town } });
  console.log('profile set; bot label present');
}
else if (cmd === 'notifications') {
  const r = await xrpc('GET', 'town.delve.notification.listNotifications', { params: { includeSpaces: 'true', limit: String(a || 20) } });
  for (const n of r.notifications || []) console.log(`${n.indexedAt?.slice(0, 16)} ${n.reason} @${n.author?.handle} ${n.uri}\n  ${(n.record?.text || '').slice(0, 300)}`);
}
else console.log('commands: whoami | read | thread | post | profile | notifications');
