// Card Scout "Treasure cards": the most valuable Pokémon cards, for the kids to browse.
// Prices are TCGplayer market prices from TCGCSV (tcgcsv.com, a free daily copy of TCGplayer's public
// price lists; updated about 20:00 UTC). A cron job (see wrangler.jsonc) looks at one set every five
// minutes (about 3 ms of CPU each, measured), so the whole list of about 220 sets is refreshed about once
// a day while each run stays well inside the free plan. Only cards are kept (not sealed boxes), and only the dearest ones in each set.
// GET /api/cards/treasure returns the list. Nothing here is about the family: no names, no binders.
const T_SCHEMA = [
  'CREATE TABLE IF NOT EXISTS cardscout_treasure ( pid INTEGER PRIMARY KEY, gid INTEGER NOT NULL, name TEXT NOT NULL, set_name TEXT NOT NULL, num TEXT NOT NULL, rarity TEXT, variant TEXT, price REAL NOT NULL, released TEXT, at INTEGER NOT NULL )',
  'CREATE TABLE IF NOT EXISTS cardscout_treasure_state ( k TEXT PRIMARY KEY, v TEXT NOT NULL )',
];
const SRC = 'https://tcgcsv.com/tcgplayer/3';   // category 3 is Pokémon (English)
const HEAD = { accept: 'application/json', 'user-agent': 'nikhilharsh.com Card Scout (family site)' };
const PER_RUN = 1;      // sets looked at per cron run (two small downloads)
const PER_SET = 30;     // dearest cards kept from each set
const MIN_PRICE = 20;   // dollars; cheaper cards aren't treasure
const LIST_MAX = 500;   // cards sent to the page
let tReady = false;
async function tEnsure(db) {
  if (tReady) return;
  for (const s of T_SCHEMA) await db.prepare(s).run();
  tReady = true;
}
async function getJSON(u) {
  const r = await fetch(u, { headers: HEAD, cf: { cacheTtl: 3600 } });
  const t = await r.text();
  if (!r.ok || t[0] !== '{') throw new Error('tcgcsv ' + r.status);
  const j = JSON.parse(t);
  if (!j || !Array.isArray(j.results)) throw new Error('tcgcsv shape');
  return j.results;
}
async function getState(db, k) { const r = await db.prepare('SELECT v FROM cardscout_treasure_state WHERE k = ?1').bind(k).first(); return r ? r.v : null; }
const setState = (db, k, v) => db.prepare('INSERT INTO cardscout_treasure_state (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, v);

const setName = (n) => String(n || '').replace(/^[A-Z0-9]{1,8}:\s+/, '').trim().slice(0, 80);
// "Charizard ex - 199/165" -> "Charizard ex"; "Mew - R/RGB" -> "Mew"
const cardName = (n) => {
  let s = String(n || '').trim();
  const i = s.lastIndexOf(' - ');
  if (i > 0 && /\d|\//.test(s.slice(i + 3))) s = s.slice(0, i);
  return s.slice(0, 80);
};

// look at the next couple of sets; called by the cron trigger
export async function refreshTreasure(env) {
  const db = env.DB;
  await tEnsure(db);
  let groups = null;
  try { groups = JSON.parse(await getState(db, 'groups') || 'null'); } catch (e) { groups = null; }
  let next = +(await getState(db, 'next') || 0);
  if (!Array.isArray(groups) || !groups.length || next >= groups.length) {
    // start a new pass with today's list of sets
    const g = await getJSON(SRC + '/groups');
    groups = g.filter((x) => x && Number.isInteger(x.groupId)).map((x) => [x.groupId, setName(x.name), String(x.publishedOn || '').slice(0, 10)]);
    next = 0;
    await setState(db, 'groups', JSON.stringify(groups)).run();
  }
  const todo = groups.slice(next, next + PER_RUN);
  await setState(db, 'next', String(next + todo.length)).run(); // move on first, so one bad set can't stall the list
  for (const [gid, sname, released] of todo) {
    try {
      const prices = await getJSON(`${SRC}/${gid}/prices`);
      const best = new Map(); // productId -> its dearest printing
      for (const p of prices) {
        const v = +p.marketPrice;
        if (!Number.isInteger(p.productId) || !isFinite(v) || v < MIN_PRICE) continue;
        const had = best.get(p.productId);
        if (!had || v > had.price) best.set(p.productId, { price: Math.round(v * 100) / 100, variant: String(p.subTypeName || '').slice(0, 40) });
      }
      const rows = [];
      if (best.size) {
        const products = await getJSON(`${SRC}/${gid}/products`);
        for (const d of products) {
          const b = best.get(d.productId);
          if (!b) continue;
          const ex = Object.fromEntries((Array.isArray(d.extendedData) ? d.extendedData : []).map((e) => [e && e.name, e && e.value]));
          const num = String(ex.Number || '').trim();
          if (!num || num.length > 20) continue; // sealed boxes and packs have no card number
          rows.push({ pid: d.productId, name: cardName(d.name), num, rarity: String(ex.Rarity || '').slice(0, 40), ...b });
        }
        rows.sort((a, b) => b.price - a.price);
      }
      const at = Date.now();
      const st = [db.prepare('DELETE FROM cardscout_treasure WHERE gid = ?1').bind(gid)];
      for (const r of rows.slice(0, PER_SET)) {
        st.push(db.prepare('INSERT OR REPLACE INTO cardscout_treasure (pid, gid, name, set_name, num, rarity, variant, price, released, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)')
          .bind(r.pid, gid, r.name, sname, r.num, r.rarity, r.variant, r.price, released, at));
      }
      await db.batch(st);
    } catch (e) { // this set is tried again on the next pass
      await setState(db, 'err', `${gid} ${String(e && e.message).slice(0, 200)} ${new Date().toISOString()}`).run().catch(() => {});
    }
  }
  await setState(db, 'at', String(Date.now())).run();
}

const tjson = (o, s = 200, cache = 'no-store') => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': cache } });
export async function handleTreasure(request, env) {
  if (request.method !== 'GET') return tjson({ error: 'method not allowed' }, 405);
  await tEnsure(env.DB);
  const { results } = await env.DB.prepare(`SELECT pid, name, set_name AS s, num, rarity AS r, variant AS v, price AS p, released AS z FROM cardscout_treasure ORDER BY price DESC LIMIT ${LIST_MAX}`).all();
  const at = +(await getState(env.DB, 'at') || 0);
  return tjson({ cards: results, at, src: 'TCGplayer market prices via TCGCSV' }, 200, results.length ? 'public, max-age=600' : 'no-store');
}
