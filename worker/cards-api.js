// Card Scout saves: one row per collector, shared by every computer in the house. No sign-in.
// The page sends each collector's whole binder; the newer copy (by updated_at, ms) wins.
// Its own table in the shared database; nothing else in the database is touched.
// Card reader: the page sends one small picture of the card; a picture model on Cloudflare (Workers AI) reads its
// name and number, and the picture is thrown away. It is never saved. A daily cap keeps it inside the free allowance.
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
const READ_SCHEMA = 'CREATE TABLE IF NOT EXISTS cardscout_reads ( day TEXT PRIMARY KEY, n INTEGER NOT NULL )';
// The picture model, chosen by testing on card photos (AGENTS.md, Card reader): Gemma 4 read name, number and set size
// right on 39 of 39 clear photos at about 5.5 neurons a card (Llama 4 Scout: 44). Neurons are Workers AI's unit: the free
// plan gives the account 10,000 a day, and the typing game's voice (paws-voice) already uses about 8,000-9,000 of them.
const READ_MODEL = '@cf/google/gemma-4-26b-a4b-it';
const READ_MAX = 300 * 1024;  // the page sends about 40-90 KB
const READ_DAY_CAP = 150;     // card reads a day (about 800 neurons); after that the page uses its own reader until tomorrow (UTC)
// The camera picture is the whole card with an enlarged copy of its bottom strip below it (cards/index.html, readerPicture).
const READ_PROMPT = 'This picture shows one Pokemon trading card. There may be an enlarged copy of the strip along the card\'s bottom edge below it, after a white gap: '
  + 'if so, read the collector number, set code and any gold count from that enlarged strip. Answer with JSON only, no other words: '
  + '{"name": the card name exactly as printed at the top of the card (for a basic Energy that shows a symbol instead of a word, write the type, like "Fire Energy"), '
  + '"number": the collector number before the slash, "total": the number after that slash (or null), '
  + '"set": the short set code printed in small letters near that number, like "SVI", "PAL" or "MEW" (or null if there is none), '
  + '"gold": if there is a second count in a gold oval like 08/30 next to the number, that count, like "08/30" (else null), '
  + '"kind": "Pokemon" or "Trainer" or "Energy"}. If there is no card in the picture, answer {"name": null}.';
// per-model settings: these two think before answering unless told not to, which costs time and neurons
const READ_OPTS = { '@cf/google/gemma-4-26b-a4b-it': { chat_template_kwargs: { enable_thinking: false } }, '@cf/qwen/qwen3.8-27b': { chat_template_kwargs: { enable_thinking: false } } };
let ready = false;
async function ensure(db) {
  if (ready) return;
  await db.prepare(SCHEMA).run();
  await db.prepare(IMG_SCHEMA).run();
  await db.prepare(READ_SCHEMA).run();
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
function b64(buf) {
  const b = new Uint8Array(buf); let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
}
const clean = (v, max, re) => { const t = v == null ? '' : String(v).replace(/\s+/g, ' ').trim(); return t && t.length <= max && (!re || re.test(t)) ? t : ''; };
// What the model said, as an object: Llama gives { response: object | text }, others { response: text } or
// { choices: [{ message: { content } }] } (OpenAI shape). Text may wrap the JSON in words or a code fence.
function modelJSON(out) {
  let said = out && out.choices && out.choices[0] && out.choices[0].message ? out.choices[0].message.content : out && (out.response || out.answer);
  if (said && typeof said === 'object') return said;
  const m = String(said || '').match(/\{[\s\S]*\}/);
  try { return m ? JSON.parse(m[0]) : null; } catch (e) { return null; }
}
async function handleRead(request, env) {
  if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  if (!env.AI) return json({ error: 'reader off' }, 503);
  const buf = await request.arrayBuffer();
  if (buf.byteLength < 500 || buf.byteLength > READ_MAX || picType(buf) !== 'image/jpeg') return json({ error: 'bad picture' }, 400);
  const day = new Date().toISOString().slice(0, 10);
  const row = await env.DB.prepare('INSERT INTO cardscout_reads (day, n) VALUES (?1, 1) ON CONFLICT(day) DO UPDATE SET n = n + 1 RETURNING n').bind(day).first();
  if (row && row.n > READ_DAY_CAP) return json({ error: 'resting until tomorrow' }, 429);
  const model = env.READ_MODEL || READ_MODEL; // READ_MODEL in env is only set by the preview Worker, to compare models
  const t0 = Date.now();
  let out;
  try {
    const img = 'data:image/jpeg;base64,' + b64(buf);
    out = /moondream/.test(model)
      ? await env.AI.run(model, { task: 'query', image: img, question: READ_PROMPT, reasoning: false, max_tokens: 160, temperature: 0 })
      : await env.AI.run(model, Object.assign({
        messages: [{ role: 'user', content: [{ type: 'text', text: READ_PROMPT }, { type: 'image_url', image_url: { url: img } }] }],
        max_tokens: 160, temperature: 0,
      }, READ_OPTS[model]));
  } catch (e) {
    // 4006 (or 3036): the account's free daily allowance of neurons is used up; the page falls back to its own reader
    const tired = /3036|neuron|allowance|daily|limit/i.test(String(e && e.message));
    return json({ error: tired ? 'resting until tomorrow' : 'reader failed' }, tired ? 429 : 502);
  }
  const ms = Date.now() - t0, usage = (out && out.usage) || null;
  const got = modelJSON(out);
  if (!got || typeof got !== 'object') return json({ name: '', num: '', total: '', set: '', gold: '', kind: '', ms, usage });
  const kind = /trainer|supporter|item|stadium|tool/i.test(got.kind) ? 'T' : /energy/i.test(got.kind) ? 'E' : got.name ? 'P' : '';
  let num = clean(got.number, 12, /^[A-Za-z]{0,4} ?\d{1,4}[A-Za-z]?(\/[A-Za-z]{0,4}\d{1,4})?$/).replace(' ', ''), total = clean(got.total, 8, /^[A-Za-z]{0,4}\d{1,4}$/);
  if (/\//.test(num)) { const [a, b] = num.split('/'); num = a; total = total || b; } // "025/165" put in one field
  const gold = clean(got.gold, 8, /^\d{1,2} ?\/ ?\d{1,2}$/).replace(/ /g, '');
  const set = clean(got.set, 6, /^[A-Za-z0-9]{2,5}$/).toUpperCase();
  return json({ name: clean(got.name, 60, /^[^<>{}\\]+$/), num, total, set, gold, kind, ms, usage });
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
  if (path === '/api/cards/read') return handleRead(request, env);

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
