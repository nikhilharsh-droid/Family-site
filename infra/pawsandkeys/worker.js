// Paws & Keys on Cloudflare.
// The game itself comes straight from GitHub (main branch), so a push to the repo goes live here.
// Saves go to D1 through /api/cloud, which speaks the same protocol as the old Google Sheet script.
// Like the Sheet script, it has no password: anyone with the link can play and save.
// /api/live is the Online Battle lobby: a public list of players who can challenge each other. No chat.
const SRC = 'https://raw.githubusercontent.com/nikhilharsh-droid/paws-and-keys/main/index.html';
const INJECT = "(function(){\n  // Added by the Cloudflare host: sends the game's saves to /api/cloud (Cloudflare D1)\n  // instead of the Google Sheet script. Everything else in the game is unchanged.\n  var realFetch = window.fetch.bind(window);\n  window.fetch = function(input, init){\n    var url = typeof input === 'string' ? input : (input && input.url) || '';\n    if(url.indexOf('script.google.com/macros/') === -1) return realFetch(input, init);\n    init = Object.assign({}, init || {}); delete init.redirect;\n    return realFetch('/api/cloud', init);\n  };\n})();\n";
const FAMILY = 'family';
const MAX_PLAYERS = 12;
const KEEP_BACKUPS = 500;      // newest backup rows to keep
const BACKUP_EVERY_MIN = 15;   // at most one backup per player this often

const json = (o, s=200) => new Response(JSON.stringify(o), {status:s, headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
const validId = id => typeof id === 'string' && /^p[a-z0-9]{4,40}$/.test(id);

async function page(env, ctx){
  let src = null;
  try{
    const r = await fetch(SRC, {cf:{cacheTtl:60, cacheEverything:true}});
    if(r.ok){ const t = await r.text(); if(t.includes('<script') && t.length > 1000) src = t; }
  }catch(e){}
  if(src){
    // keep the last good copy in case GitHub is ever unreachable
    ctx.waitUntil(env.DB.prepare(
      `INSERT INTO assets (name, body, updated) VALUES ('index', ?1, ?2)
       ON CONFLICT(name) DO UPDATE SET body=excluded.body, updated=excluded.updated WHERE assets.body <> excluded.body`
    ).bind(src, Date.now()).run().catch(()=>{}));
  } else {
    const row = await env.DB.prepare(`SELECT body FROM assets WHERE name='index'`).first();
    src = row && row.body;
  }
  if(!src) return new Response('The game could not be loaded. Try again in a minute.', {status:503});
  const i = src.indexOf('<script');
  let html = src.slice(0, i) + '<script>' + INJECT + '</script>\n' + src.slice(i);
  html = html.split('Google Drive').join('the family cloud');
  return new Response(html, {headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-cache'}});
}

// Other game files (scripts, icons, the app manifest) also come straight from GitHub.
const ASSET_TYPES = {js:'text/javascript; charset=utf-8', png:'image/png', ico:'image/x-icon', svg:'image/svg+xml', webmanifest:'application/manifest+json'};
async function asset(path){
  const ext = path.split('.').pop();
  try{
    const r = await fetch('https://raw.githubusercontent.com/nikhilharsh-droid/paws-and-keys/main' + path, {cf:{cacheTtl:60, cacheEverything:true}});
    if(r.ok) return new Response(await r.arrayBuffer(), {headers:{'Content-Type':ASSET_TYPES[ext], 'Cache-Control': ext === 'js' ? 'no-cache' : 'public, max-age=3600'}});
  }catch(e){}
  return new Response('Not found', {status:404});
}

// A running history of saves, like the Backups tab in the old Google Sheet.
async function backup(env, id, name, what, data){
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO backups (saved_at, player_id, name, what, data) VALUES (?1, ?2, ?3, ?4, ?5)`).bind(Date.now(), id, name, what, data),
    env.DB.prepare(`DELETE FROM backups WHERE id NOT IN (SELECT id FROM backups ORDER BY id DESC LIMIT ?1)`).bind(KEEP_BACKUPS)
  ]);
}

async function cloud(request, env){
  if(request.method === 'GET'){
    const {results} = await env.DB.prepare(`SELECT data FROM players WHERE family=?1 AND deleted=0`).bind(FAMILY).all();
    const players = []; for(const r of results){ try{ players.push(JSON.parse(r.data)); }catch(e){} }
    return json({ok:true, players});
  }
  if(request.method !== 'POST') return json({ok:false, error:'bad request'}, 405);
  if((+request.headers.get('Content-Length')||0) > 200000) return json({ok:false, error:'too big'}, 413);
  let body; try{ body = JSON.parse(await request.text()); }catch(e){ return json({ok:false, error:'bad request'}); }
  if(!body || body.app !== 'pawsandkeys') return json({ok:false, error:'bad request'});
  if(body.action === 'save'){
    const p = body.player;
    if(!p || typeof p !== 'object' || !validId(p.id) || typeof p.name !== 'string' || !p.name || p.name.length > 40 ||
       typeof p.updated !== 'number' || typeof p.coins !== 'number' || typeof p.lessons !== 'object' || typeof p.avatar !== 'object')
      return json({ok:false, error:'bad player'});
    const data = JSON.stringify(p);
    if(data.length > 100000) return json({ok:false, error:'too big'});
    const cur = await env.DB.prepare(`SELECT data, updated, deleted FROM players WHERE family=?1 AND player_id=?2`).bind(FAMILY, p.id).first();
    if(cur && !cur.deleted && cur.updated > p.updated){
      let have = null; try{ have = JSON.parse(cur.data); }catch(e){}
      return json({ok:false, stale:true, player:have});
    }
    if(!cur){
      const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM players WHERE family=?1 AND deleted=0`).bind(FAMILY).first();
      if(n && n.n >= MAX_PLAYERS) return json({ok:false, error:'too many players'});
    }
    await env.DB.prepare(
      `INSERT INTO players (family, player_id, data, updated, deleted) VALUES (?1, ?2, ?3, ?4, 0)
       ON CONFLICT(family, player_id) DO UPDATE SET data=excluded.data, updated=excluded.updated, deleted=0`
    ).bind(FAMILY, p.id, data, Math.floor(p.updated)).run();
    const last = await env.DB.prepare(`SELECT MAX(saved_at) AS t FROM backups WHERE player_id=?1 AND what='save'`).bind(p.id).first();
    if(!last || !last.t || Date.now() - last.t >= BACKUP_EVERY_MIN*60000) await backup(env, p.id, p.name, 'save', data);
    return json({ok:true});
  }
  if(body.action === 'delete'){
    if(!validId(body.id)) return json({ok:false, error:'bad id'});
    const cur = await env.DB.prepare(`SELECT data FROM players WHERE family=?1 AND player_id=?2`).bind(FAMILY, body.id).first();
    if(cur){ let name = ''; try{ name = JSON.parse(cur.data).name || ''; }catch(e){} await backup(env, body.id, name, 'deleted', cur.data); }
    await env.DB.prepare(`DELETE FROM players WHERE family=?1 AND player_id=?2`).bind(FAMILY, body.id).run();
    return json({ok:true});
  }
  return json({ok:false, error:'unknown action'});
}

/* ---------- Online Battle: one lobby Durable Object referees every live battle ---------- */
const BATTLE_WORDS = ('cat dog sun fun run red bed hat map cup pig hen fox bee owl egg jam box zip mud log sky toy win yes van web ' +
  'fish frog duck bird cake milk jump kick play star moon rain wind tree leaf rock sand ship boat kite ring song king lake lamp desk door ' +
  'apple happy puppy bunny tiger zebra pizza candy smile sunny water green quick brave magic party').split(' ');
const clampN = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
const slug = (v, n) => typeof v === 'string' && new RegExp('^[a-z0-9_-]{1,' + n + '}$').test(v) ? v : null;
function cleanName(v){ v = String(v || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 16); return v || 'Player'; }
function cleanFighter(f){
  f = f && typeof f === 'object' ? f : {};
  if(f.kind === 'critter' && slug(f.id, 24)) return {kind:'critter', id:f.id, name:cleanName(f.name), max:Math.round(clampN(f.max, 30, 150, 50)), power:clampN(f.power, 1, 2.2, 1)};
  const p = f.pet && typeof f.pet === 'object' ? f.pet : {};
  return {kind:'pet', pet:{kind:slug(p.kind, 20) || 'kitten', color:slug(p.color, 20) || 'natural', acc:slug(p.acc, 20) || 'none'},
    stage:Math.round(clampN(f.stage, 0, 9, 0)), name:cleanName(f.name), max:Math.round(clampN(f.max, 30, 150, 50)), power:clampN(f.power, 1, 2.2, 1)};
}
const pubFighter = f => f.kind === 'critter' ? {kind:'critter', id:f.id} : {kind:'pet', pet:f.pet, stage:f.stage};

export class Hub {
  constructor(state, env){ this.players = new Map(); }
  async fetch(request){
    if(request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', {status:426});
    if(this.players.size >= 200) return new Response('Full', {status:503});
    const pair = new WebSocketPair(); const client = pair[0], ws = pair[1];
    ws.accept();
    const p = {id:crypto.randomUUID().slice(0, 8), ws, name:null, fighter:null, battle:null, outgoing:null, win:Date.now(), n:0};
    this.players.set(p.id, p);
    this.tell(p, {t:'welcome', id:p.id});
    ws.addEventListener('message', e => this.onMsg(p, e.data));
    const bye = () => this.leave(p);
    ws.addEventListener('close', bye); ws.addEventListener('error', bye);
    return new Response(null, {status:101, webSocket:client});
  }
  tell(p, o){ try{ p.ws.send(JSON.stringify(o)); }catch(e){} }
  broadcast(){
    const players = [...this.players.values()].filter(p => p.name).map(p => ({id:p.id, name:p.name, fighter:pubFighter(p.fighter), busy:!!p.battle}));
    const msg = JSON.stringify({t:'lobby', players});
    for(const p of this.players.values()) try{ p.ws.send(msg); }catch(e){}
  }
  leave(p){
    if(!this.players.has(p.id)) return;
    this.players.delete(p.id);
    if(p.battle) this.finish(p.battle, p.id === p.battle.a.id ? p.battle.b : p.battle.a, 'left');
    this.broadcast();
  }
  onMsg(p, data){
    const now = Date.now();
    if(now - p.win > 1000){ p.win = now; p.n = 0; }
    if(++p.n > 25 || typeof data !== 'string' || data.length > 4000) return;
    let m; try{ m = JSON.parse(data); }catch(e){ return; }
    if(!m || typeof m !== 'object') return;
    if(m.t === 'hello'){
      if(p.battle) return;
      p.name = cleanName(m.name); p.fighter = cleanFighter(m.fighter); this.broadcast();
    } else if(m.t === 'challenge'){
      const q = this.players.get(m.to);
      if(!p.name || !q || !q.name || q === p) return;
      if(q.battle || p.battle) return this.tell(p, {t:'busy'});
      p.outgoing = q.id;
      this.tell(q, {t:'challenged', from:p.id, name:p.name, fighter:pubFighter(p.fighter)});
    } else if(m.t === 'cancel'){
      if(p.outgoing === m.to) p.outgoing = null;
    } else if(m.t === 'decline'){
      const q = this.players.get(m.from);
      if(q && q.outgoing === p.id){ q.outgoing = null; this.tell(q, {t:'declined', name:p.name}); }
    } else if(m.t === 'accept'){
      const q = this.players.get(m.from);
      if(!q || q.outgoing !== p.id || q.battle || p.battle || !p.name) return this.tell(p, {t:'busy'});
      q.outgoing = null; p.outgoing = null;
      this.startBattle(q, p);
    } else if(m.t === 'done'){
      if(p.battle) this.onWord(p.battle, p, m);
    } else if(m.t === 'forfeit'){
      if(p.battle){ const b = p.battle; this.finish(b, p === b.a ? b.b : b.a, 'left'); this.broadcast(); }
    }
  }
  startBattle(a, b){
    const bt = {a, b, hp:new Map([[a.id, a.fighter.max], [b.id, b.fighter.max]]), cur:new Map(), streak:new Map([[a.id, 0], [b.id, 0]]), over:false};
    a.battle = bt; b.battle = bt;
    for(const [me, foe] of [[a, b], [b, a]])
      this.tell(me, {t:'start', you:{name:me.name, fighter:pubFighter(me.fighter), hp:me.fighter.max, max:me.fighter.max}, foe:{name:foe.name, fighter:pubFighter(foe.fighter), hp:foe.fighter.max, max:foe.fighter.max}});
    this.broadcast();
    bt.timer = setTimeout(() => this.timeUp(bt), 150000);
    setTimeout(() => { this.nextWord(bt, a); this.nextWord(bt, b); }, 1800);
  }
  nextWord(bt, p){
    if(bt.over) return;
    let w = BATTLE_WORDS[Math.floor(Math.random() * BATTLE_WORDS.length)];
    const prev = bt.cur.get(p.id); if(prev && prev.word === w) w = BATTLE_WORDS[(BATTLE_WORDS.indexOf(w) + 7) % BATTLE_WORDS.length];
    bt.cur.set(p.id, {word:w, at:Date.now()});
    this.tell(p, {t:'word', word:w});
  }
  onWord(bt, p, m){
    if(bt.over) return;
    const cur = bt.cur.get(p.id);
    if(!cur || m.word !== cur.word) return;
    bt.cur.delete(p.id);
    const foe = p === bt.a ? bt.b : bt.a;
    const ms = Date.now() - cur.at;
    const humanly = ms >= cur.word.length * 90;          // faster than this is not a person typing
    let dmg = 0, fast = false;
    if(m.clean === true && humanly){
      const s = bt.streak.get(p.id) + 1; bt.streak.set(p.id, s);
      const wpm = (cur.word.length / 5) / (ms / 60000);
      fast = cur.word.length >= 3 && wpm >= 25;
      dmg = Math.round(8 * p.fighter.power * (1 + .1 * Math.min(s - 1, 3)) * (fast ? 1.3 : 1));
      bt.hp.set(foe.id, bt.hp.get(foe.id) - dmg);
    } else bt.streak.set(p.id, 0);
    for(const r of [p, foe]){
      const other = r === p ? foe : p;
      this.tell(r, {t:'hit', by:p.id, dmg, miss:dmg === 0, fast, you:Math.max(0, bt.hp.get(r.id)), foe:Math.max(0, bt.hp.get(other.id))});
    }
    if(bt.hp.get(foe.id) <= 0) return this.finish(bt, p, 'ko'), this.broadcast();
    setTimeout(() => this.nextWord(bt, p), 450);
  }
  timeUp(bt){
    if(bt.over) return;
    const ra = bt.hp.get(bt.a.id) / bt.a.fighter.max, rb = bt.hp.get(bt.b.id) / bt.b.fighter.max;
    if(Math.abs(ra - rb) < 0.001){ this.finish(bt, null, 'draw'); } else this.finish(bt, ra > rb ? bt.a : bt.b, 'time');
    this.broadcast();
  }
  finish(bt, winner, how){
    if(bt.over) return; bt.over = true; clearTimeout(bt.timer);
    for(const p of [bt.a, bt.b]){
      p.battle = null;
      if(!this.players.has(p.id)) continue;
      const result = !winner ? 'draw' : p === winner ? (how === 'left' ? 'foe-left' : 'win') : 'lose';
      this.tell(p, {t:'end', result});
    }
  }
}

export default {
  async fetch(request, env, ctx){
    const url = new URL(request.url);
    if(url.pathname === '/api/timeask') return timeask(request, env, ctx, {json, validId, FAMILY});
    if(url.pathname === '/api/timeask/answer') return timeaskAnswer(request, env);
    if(url.pathname === '/api/cloud') return cloud(request, env);
    if(url.pathname === '/api/live') return env.HUB.get(env.HUB.idFromName('lobby')).fetch(request);
    if(/^\/(icons\/)?[a-z0-9_-]+\.(js|png|ico|svg|webmanifest)$/.test(url.pathname)) return asset(url.pathname);
    if(url.pathname === '/' || url.pathname === '/index.html') return page(env, ctx);
    if(url.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /api/\n', {headers:{'Content-Type':'text/plain'}});
    return new Response('Not found', {status:404});
  }
};

// Ask a grown-up for more play time, by email. Added to the "pawsandkeys" Worker (not live until Nikhil says so).
// A kid taps "Ask for more time": the server keeps the request and emails both grown-ups. Each email has
//   - a link that opens a small page with "+10 minutes" and "No" buttons (no sign-in; the link holds a long random token), and
//   - a 6-digit code a grown-up in the room can type on the Chromebook.
// Token and code work once, for that kid, that day, for 15 minutes. Both are stored only as hashes.
// The link opens a page with buttons (not an instant yes) so a mail scanner opening the link can't approve by itself.
// A second kind of code ("settings") unlocks the Grown-ups time settings on a Chromebook for a few minutes.
// Needs: D1 table pk_timeasks (created Dec 3), a send_email binding PARENT_MAIL limited to the two verified addresses,
// and var PARENT_TO = those addresses, comma separated.

const ET = new Intl.DateTimeFormat('en-CA', {timeZone:'America/New_York', year:'numeric', month:'2-digit', day:'2-digit'});
const etDay = (t = Date.now()) => ET.format(new Date(t));
const ASK_TTL = 15 * 60000, ASK_MINS = 10, MAX_ASKS_A_DAY = 4, MAX_SETTINGS_A_DAY = 6, MAX_TRIES = 5;
const ORIGIN = 'https://play.nikhilharsh.com', FROM = {email:'paws@nikhilharsh.com', name:'Paws & Keys'};

const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const sha = async s => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const randToken = () => { const a = new Uint8Array(24); crypto.getRandomValues(a); return btoa(String.fromCharCode(...a)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''); };
const randCode = () => { const a = new Uint32Array(1); crypto.getRandomValues(a); return String(a[0] % 1000000).padStart(6, '0'); };
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const codeHash = (id, code) => sha('code:' + id + ':' + code);
const tokHash = t => sha('tok:' + t);

async function mailParents(env, subject, text, html){
  const to = String(env.PARENT_TO || '').split(',').map(s => s.trim()).filter(Boolean);
  for(const addr of to){
    try{ await env.PARENT_MAIL.send({from:FROM, to:addr, subject, text, html}); }catch(e){ console.log('mail failed', e && (e.code || e.message)); }
  }
}

async function todayGranted(env, id, day){
  const r = await env.DB.prepare(`SELECT COALESCE(SUM(mins),0) AS m FROM pk_timeasks WHERE kind='time' AND player_id=?1 AND day=?2 AND status='yes'`).bind(id, day).first();
  return r ? r.m : 0;
}
async function askState(env, id, day, now = Date.now()){
  const last = await env.DB.prepare(`SELECT id, status, expires_at, decided_at FROM pk_timeasks WHERE kind='time' AND player_id=?1 AND day=?2 ORDER BY asked_at DESC LIMIT 1`).bind(id, day).first();
  const pending = !!(last && last.status === 'pending' && last.expires_at > now);
  return {granted: await todayGranted(env, id, day), pending, expires: pending ? last.expires_at : 0,
          last: last ? (last.status === 'pending' && !pending ? 'expired' : last.status) : '', lastId: last ? last.id : ''};
}

// decide one pending request; the WHERE status='pending' makes a second answer do nothing
async function decide(env, row, yes, by, now){
  const r = await env.DB.prepare(`UPDATE pk_timeasks SET status=?1, mins=?2, decided_at=?3, decided_by=?4 WHERE id=?5 AND status='pending' AND expires_at>?3`)
    .bind(yes ? 'yes' : 'no', yes ? ASK_MINS : 0, now, by, row.id).run();
  return r.meta && r.meta.changes === 1;
}

// /api/timeask  GET ?player=ID -> state.  POST {action:'ask'|'code'|'settings'|'settingscode', player, code}
async function timeask(request, env, ctx, h){
  const {json, validId, FAMILY} = h, now = Date.now(), day = etDay(now);
  if(request.method === 'GET'){
    const id = new URL(request.url).searchParams.get('player');
    if(!validId(id)) return json({ok:false, error:'bad id'});
    return json({ok:true, day, ...await askState(env, id, day, now)});
  }
  if(request.method !== 'POST') return json({ok:false}, 405);
  if((+request.headers.get('Content-Length')||0) > 2000) return json({ok:false}, 413);
  let b; try{ b = JSON.parse(await request.text()); }catch(e){ return json({ok:false}); }
  if(!b || typeof b !== 'object') return json({ok:false});

  if(b.action === 'settings' || b.action === 'settingscode'){
    if(b.action === 'settings'){
      const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM pk_timeasks WHERE kind='settings' AND day=?1`).bind(day).first();
      if(n.n >= MAX_SETTINGS_A_DAY) return json({ok:false, error:'too many'});
      await env.DB.prepare(`UPDATE pk_timeasks SET status='expired' WHERE kind='settings' AND status='pending'`).run();
      const id = 's' + randToken().slice(0, 12), code = randCode();
      await env.DB.prepare(`INSERT INTO pk_timeasks (id, kind, player_id, name, day, asked_at, expires_at, code_hash) VALUES (?1,'settings','grownups','',?2,?3,?4,?5)`)
        .bind(id, day, now, now + ASK_TTL, await codeHash(id, code)).run();
      ctx.waitUntil(mailParents(env, `Paws & Keys grown-up code: ${code}`,
        `Someone opened the Paws & Keys time settings and asked for a grown-up code.\n\nCode: ${code}\n\nIt works once, for the next 15 minutes. If this wasn't you, ignore this email.\n`));
      return json({ok:true, sent:true});
    }
    const code = String(b.code || '').replace(/\D/g, '');
    const row = await env.DB.prepare(`SELECT id, code_hash, tries FROM pk_timeasks WHERE kind='settings' AND status='pending' AND expires_at>?1 ORDER BY asked_at DESC LIMIT 1`).bind(now).first();
    if(!row) return json({ok:false, error:'no code'});
    if(row.tries + 1 >= MAX_TRIES && (await codeHash(row.id, code)) !== row.code_hash){
      await env.DB.prepare(`UPDATE pk_timeasks SET status='locked', tries=tries+1 WHERE id=?1`).bind(row.id).run();
      return json({ok:false, error:'locked'});
    }
    if((await codeHash(row.id, code)) !== row.code_hash){
      await env.DB.prepare(`UPDATE pk_timeasks SET tries=tries+1 WHERE id=?1`).bind(row.id).run();
      return json({ok:false, error:'wrong', left: MAX_TRIES - row.tries - 1});
    }
    await env.DB.prepare(`UPDATE pk_timeasks SET status='used', decided_at=?1, decided_by='code' WHERE id=?2 AND status='pending'`).bind(now, row.id).run();
    return json({ok:true, unlocked:true});
  }

  if(!validId(b.player)) return json({ok:false, error:'bad id'});
  if(b.action === 'ask'){
    const pl = await env.DB.prepare(`SELECT data FROM players WHERE family=?1 AND player_id=?2 AND deleted=0`).bind(FAMILY, b.player).first();
    if(!pl) return json({ok:false, error:'no player'});
    let name = 'Your kid'; try{ name = String(JSON.parse(pl.data).name || name).replace(/[\u0000-\u001f<>]/g, '').slice(0, 30); }catch(e){}
    const st = await askState(env, b.player, day, now);
    if(st.pending) return json({ok:true, day, ...st});
    const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM pk_timeasks WHERE kind='time' AND player_id=?1 AND day=?2`).bind(b.player, day).first();
    if(n.n >= MAX_ASKS_A_DAY) return json({ok:true, day, ...st, limit:true});
    const id = 't' + randToken().slice(0, 12), token = randToken(), code = randCode();
    await env.DB.prepare(`INSERT INTO pk_timeasks (id, kind, player_id, name, day, asked_at, expires_at, token_hash, code_hash) VALUES (?1,'time',?2,?3,?4,?5,?6,?7,?8)`)
      .bind(id, b.player, name, day, now, now + ASK_TTL, await tokHash(token), await codeHash(id, code)).run();
    const link = `${ORIGIN}/api/timeask/answer?t=${token}`;
    ctx.waitUntil(mailParents(env, `${name} is asking for ${ASK_MINS} more minutes`,
      `${name} has used today's Paws & Keys time and is asking for ${ASK_MINS} more minutes.\n\n` +
      `Answer here (no sign-in): ${link}\n\nOr, if you're with ${name}, type this code on the Chromebook: ${code}\n\n` +
      `The link and code work once and only for the next 15 minutes. Extra time counts only for today.\n`,
      `<div style="font-family:system-ui,sans-serif;font-size:16px;line-height:1.5;color:#1d2340">` +
      `<p><b>${esc(name)}</b> has used today's Paws &amp; Keys time and is asking for <b>${ASK_MINS} more minutes</b>.</p>` +
      `<p><a href="${link}" style="display:inline-block;background:#2f9e5b;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:700">Answer: +${ASK_MINS} minutes or No</a></p>` +
      `<p>Or, if you're with ${esc(name)}, type this code on the Chromebook: <b style="font-size:22px;letter-spacing:3px">${code}</b></p>` +
      `<p style="color:#666;font-size:14px">The link and code work once and only for the next 15 minutes. Extra time counts only for today.</p></div>`));
    return json({ok:true, day, ...await askState(env, b.player, day, now)});
  }
  if(b.action === 'code'){
    const code = String(b.code || '').replace(/\D/g, '');
    const row = await env.DB.prepare(`SELECT id, code_hash, tries, expires_at FROM pk_timeasks WHERE kind='time' AND player_id=?1 AND day=?2 AND status='pending' AND expires_at>?3 ORDER BY asked_at DESC LIMIT 1`).bind(b.player, day, now).first();
    if(!row) return json({ok:false, error:'no ask', ...await askState(env, b.player, day, now)});
    const good = (await codeHash(row.id, code)) === row.code_hash;
    if(!good){
      const tries = row.tries + 1;
      await env.DB.prepare(`UPDATE pk_timeasks SET tries=?1, status=CASE WHEN ?1>=?2 THEN 'locked' ELSE status END WHERE id=?3`).bind(tries, MAX_TRIES, row.id).run();
      return json({ok:false, error: tries >= MAX_TRIES ? 'locked' : 'wrong', left: Math.max(0, MAX_TRIES - tries), ...await askState(env, b.player, day, now)});
    }
    await decide(env, row, true, 'code', now);
    return json({ok:true, day, ...await askState(env, b.player, day, now)});
  }
  return json({ok:false, error:'unknown'});
}

const pageHTML = (title, body) => new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>body{font-family:system-ui,sans-serif;background:#f4f1ff;color:#1d2340;margin:0;padding:24px 16px}main{max-width:420px;margin:0 auto;background:#fff;border-radius:18px;padding:24px;box-shadow:0 6px 0 #d9d3f5}
h1{font-size:22px;margin:0 0 8px}p{font-size:17px;line-height:1.5}form{display:flex;gap:10px;flex-wrap:wrap;margin-top:16px}button{flex:1;min-width:120px;font:700 18px system-ui;padding:14px;border-radius:12px;border:0;cursor:pointer}
.yes{background:#2f9e5b;color:#fff}.no{background:#eceaf6;color:#1d2340}</style></head><body><main>${body}</main></body></html>`,
  {headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Robots-Tag':'noindex','Referrer-Policy':'no-referrer'}});

// /api/timeask/answer  GET ?t=TOKEN -> page with buttons.  POST form t, a=yes|no -> decide.
async function timeaskAnswer(request, env){
  const now = Date.now();
  let t = '', a = '';
  if(request.method === 'GET') t = new URL(request.url).searchParams.get('t') || '';
  else if(request.method === 'POST'){
    const ct = request.headers.get('Content-Type') || '', origin = request.headers.get('Origin');
    if(origin && origin !== ORIGIN) return pageHTML('Not allowed', '<h1>Not allowed</h1>');
    if(!ct.includes('application/x-www-form-urlencoded')) return pageHTML('Not allowed', '<h1>Not allowed</h1>');
    const f = new URLSearchParams(await request.text()); t = f.get('t') || ''; a = f.get('a') || '';
  } else return new Response('', {status:405});
  if(!/^[A-Za-z0-9_-]{20,64}$/.test(t)) return pageHTML('Link not valid', '<h1>This link isn’t valid</h1><p>Open the newest email from Paws &amp; Keys.</p>');
  const row = await env.DB.prepare(`SELECT id, name, status, expires_at, mins, decided_by FROM pk_timeasks WHERE kind='time' AND token_hash=?1`).bind(await tokHash(t)).first();
  if(!row) return pageHTML('Link not valid', '<h1>This link isn’t valid</h1><p>Open the newest email from Paws &amp; Keys.</p>');
  const name = esc(row.name || 'Your kid');
  const done = () => row.status === 'yes' ? `<h1>Already answered: yes</h1><p>${name} got ${row.mins} more minutes today.</p>`
    : row.status === 'no' ? `<h1>Already answered: no</h1><p>${name} was told no more time today.</p>`
    : `<h1>This request has ended</h1><p>It ran out after 15 minutes. ${name} can ask again from the game.</p>`;
  if(row.status !== 'pending' || row.expires_at <= now) return pageHTML('Paws & Keys', done());
  if(request.method === 'GET'){
    return pageHTML('More time for ' + (row.name || 'your kid'), `<h1>More time for ${name}?</h1><p>${name} has used today’s play time and is asking for ${ASK_MINS} more minutes. Extra time counts only for today.</p>
<form method="post" action="/api/timeask/answer"><input type="hidden" name="t" value="${esc(t)}"><button class="yes" name="a" value="yes">+${ASK_MINS} minutes</button><button class="no" name="a" value="no">No</button></form>`);
  }
  if(a !== 'yes' && a !== 'no') return pageHTML('Paws & Keys', '<h1>Pick + minutes or No</h1>');
  const ok = await decide(env, row, a === 'yes', 'email', now);
  if(!ok){ const r2 = await env.DB.prepare(`SELECT status, mins FROM pk_timeasks WHERE id=?1`).bind(row.id).first(); Object.assign(row, r2 || {}); return pageHTML('Paws & Keys', done()); }
  return pageHTML('Paws & Keys', a === 'yes'
    ? `<h1>Done: +${ASK_MINS} minutes</h1><p>${name}’s game will pick it up within a few seconds.</p>`
    : `<h1>Done: no more time today</h1><p>${name}’s game will show that you said no.</p>`);
}
