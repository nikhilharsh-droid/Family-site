import { handleTreasure } from './treasure.js';
// Card Scout saves: one row per collector, shared by every computer in the house. No sign-in.
// The page sends each collector's whole binder; the newer copy (by updated_at, ms) wins.
// Its own table in the shared database; nothing else in the database is touched.
// Card photos are never sent here: the card reader runs in the browser.
// Saved card pictures: a copy of each kept card's official picture, fetched here from the two card
// picture servers (never a camera picture), so binders still show pictures when those servers are down.
const SCHEMA = 'CREATE TABLE IF NOT EXISTS cardscout_players ( id TEXT PRIMARY KEY, data TEXT, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0 )';
const MAX_PLAYERS = 30;      // live collectors kept at most (the page itself allows 8)
const MAX_BYTES = 400000;    // a binder of 1,000 cards is about 200 KB
const IMG_SCHEMA = 'CREATE TABLE IF NOT EXISTS cardscout_images ( id TEXT PRIMARY KEY, type TEXT NOT NULL, data BLOB NOT NULL, bytes INTEGER NOT NULL, updated_at INTEGER NOT NULL )';
const IMG_MAX_ROWS = 6000;            // about 3,000 cards, small and big picture each
const IMG_MAX_TOTAL = 1500 * 1048576; // 1.5 GB of the database's 5 GB at most
const IMG_MAX = { s: 400 * 1024, l: 1536 * 1024 };
// only the two card picture servers, and only card picture addresses on them
const PIC_URL = /^https:\/\/(images\.pokemontcg\.io\/[a-z0-9]{1,20}\/[A-Za-z0-9-]{1,12}(_hires)?\.png|assets\.tcgdex\.net\/en\/[a-z0-9.-]{1,20}\/[A-Za-z0-9.-]{1,20}\/[A-Za-z0-9.-]{1,16}\/(low|high)\.webp)$/;
const CARD_ID = /^(dex:)?[A-Za-z0-9.-]{1,60}$/;
let ready = false;
async function ensure(db) {
  if (ready) return;
  await db.prepare(SCHEMA).run();
  await db.prepare(IMG_SCHEMA).run();
  ready = true;
}
function picType(buf) {
  const b = new Uint8Array(buf.slice(0, 12));
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  return '';
}
async function fetchPic(urls, max) {
  for (const u of urls) {
    try {
      const r = await fetch(u, { headers: { accept: 'image/*' } });
      if (!r.ok) continue;
      const buf = await r.arrayBuffer();
      const type = picType(buf);
      if (type && buf.byteLength > 200 && buf.byteLength <= max) return { buf, type };
    } catch (e) { /* try the other server */ }
  }
  return null;
}
async function handlePics(request, env, path) {
  const db = env.DB;
  if (path === '/api/cards/img') {
    if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405);
    const text = await request.text();
    if (text.length > 2000) return json({ error: 'too big' }, 413);
    let body; try { body = JSON.parse(text); } catch (e) { return json({ error: 'bad json' }, 400); }
    const id = body && body.id;
    if (typeof id !== 'string' || !CARD_ID.test(id)) return json({ error: 'bad id' }, 400);
    const list = (x) => (Array.isArray(x) ? x.filter((u) => typeof u === 'string' && PIC_URL.test(u)).slice(0, 2) : []);
    const want = { s: list(body.s), l: list(body.l) };
    if (!want.s.length) return json({ error: 'bad address' }, 400);
    const out = {};
    for (const size of ['s', 'l']) {
      const key = id + '/' + size;
      if (await db.prepare('SELECT 1 FROM cardscout_images WHERE id = ?1').bind(key).first()) { out[size] = true; continue; }
      if (!want[size].length) continue;
      const t = await db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS b FROM cardscout_images').first();
      if (t && (t.n >= IMG_MAX_ROWS || t.b >= IMG_MAX_TOTAL)) return json({ error: 'full', ...out }, 507);
      const pic = await fetchPic(want[size], IMG_MAX[size]);
      if (!pic) continue;
      await db.prepare('INSERT OR IGNORE INTO cardscout_images (id, type, data, bytes, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)')
        .bind(key, pic.type, pic.buf, pic.buf.byteLength, Date.now()).run();
      out[size] = true;
    }
    return out.s ? json({ ok: true, ...out }) : json({ error: 'no picture', ...out }, 502);
  }
  const m = path.match(/^\/api\/cards\/img\/([^/]+)\/(s|l)$/);
  if (!m) return json({ error: 'not found' }, 404);
  if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'method not allowed' }, 405);
  let id; try { id = decodeURIComponent(m[1]); } catch (e) { return json({ error: 'bad id' }, 400); }
  if (!CARD_ID.test(id)) return json({ error: 'bad id' }, 400);
  const row = await db.prepare('SELECT type, data FROM cardscout_images WHERE id = ?1').bind(id + '/' + m[2]).first();
  if (!row) return new Response('no saved picture', { status: 404, headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' } });
  const data = row.data instanceof ArrayBuffer ? row.data : ArrayBuffer.isView(row.data) ? row.data : new Uint8Array(row.data);
  return new Response(request.method === 'HEAD' ? null : data, { headers: { 'content-type': row.type, 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' } });
}
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export async function handleCards(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path !== '/api/cards' && !path.startsWith('/api/cards/')) return null;
  await ensure(env.DB);

  // Backup route for card lookups: the page asks the two public card databases itself, and only
  // comes here if the browser couldn't reach them. Only these two read-only addresses are passed on.
  if (path === '/api/cards/lookup') {
    if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405);
    const u = url.searchParams.get('u') || '';
    if (!/^https:\/\/(api\.pokemontcg\.io\/v2\/cards\?|api\.tcgdex\.net\/v2\/en\/(sets|cards)([/?]|$))/.test(u) || u.length > 600) return json({ error: 'bad address' }, 400);
    const r = await fetch(u, { headers: { accept: 'application/json' }, cf: { cacheTtl: 3600, cacheEverything: true } });
    return new Response(r.body, { status: r.status, headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=600' } });
  }

  if (path === '/api/cards/img' || path.startsWith('/api/cards/img/')) return handlePics(request, env, path);
  if (path === '/api/cards/treasure') return handleTreasure(request, env);

  if (path === '/api/cards') {
    if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405);
    const { results } = await env.DB.prepare('SELECT id, data, updated_at, deleted FROM cardscout_players ORDER BY updated_at').all();
    return json(results.map((r) => ({ id: r.id, data: r.deleted ? null : r.data, updated_at: r.updated_at, deleted: !!r.deleted })));
  }

  const id = decodeURIComponent(path.slice('/api/cards/'.length));
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) return json({ error: 'bad id' }, 400);
  if (request.method !== 'PUT') return json({ error: 'method not allowed' }, 405);
  const text = await request.text();
  if (text.length > MAX_BYTES) return json({ error: 'too big' }, 413);
  let body;
  try { body = JSON.parse(text); } catch (e) { return json({ error: 'bad json' }, 400); }
  const ts = body && body.updated_at;
  if (!Number.isFinite(ts) || ts <= 0 || ts > Date.now() + 7 * 864e5) return json({ error: 'bad time' }, 400);
  const at = Math.floor(ts);

  if (body.deleted === true) {
    await env.DB.prepare('INSERT INTO cardscout_players (id, data, updated_at, deleted) VALUES (?1, NULL, ?2, 1) ON CONFLICT(id) DO UPDATE SET data = NULL, updated_at = excluded.updated_at, deleted = 1 WHERE excluded.updated_at > cardscout_players.updated_at')
      .bind(id, at).run();
    return json({ ok: true });
  }

  if (typeof body.data !== 'string') return json({ error: 'no data' }, 400);
  let save;
  try { save = JSON.parse(body.data); } catch (e) { return json({ error: 'bad data' }, 400); }
  if (!save || typeof save !== 'object' || Array.isArray(save)) return json({ error: 'bad data' }, 400);

  const known = await env.DB.prepare('SELECT 1 FROM cardscout_players WHERE id = ?1').bind(id).first();
  if (!known) {
    const c = await env.DB.prepare('SELECT COUNT(*) AS n FROM cardscout_players WHERE deleted = 0').first();
    if (c && c.n >= MAX_PLAYERS) return json({ error: 'too many players' }, 409);
  }
  await env.DB.prepare('INSERT INTO cardscout_players (id, data, updated_at, deleted) VALUES (?1, ?2, ?3, 0) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, deleted = 0 WHERE excluded.updated_at > cardscout_players.updated_at')
    .bind(id, body.data, at).run();
  return json({ ok: true });
}
