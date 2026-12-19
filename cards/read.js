// Card Scout: turning what the card reader saw into a name and a card number.
// Pure functions only (no page, no network), so they can be tested on their own.
(function (root) {
  'use strict';
  const fold = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

  function lev(a, b) {
    if (a === b) return 0;
    const m = a.length, n = b.length;
    if (!m) return n; if (!n) return m;
    let prev = new Array(n + 1), cur = new Array(n + 1);
    for (let j = 0; j <= n; j++) prev[j] = j;
    for (let i = 1; i <= m; i++) {
      cur[0] = i;
      for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      [prev, cur] = [cur, prev];
    }
    return prev[n];
  }
  const sim = (a, b) => 1 - lev(a, b) / Math.max(a.length, b.length);

  // Reader mistakes inside numbers: O for 0, l or I for 1, S for 5, B for 8 ...
  const DIGIT = { o: '0', O: '0', D: '0', Q: '0', l: '1', I: '1', i: '1', '|': '1', '!': '1', L: '1', S: '5', s: '5', B: '8', Z: '2', z: '2', G: '6', g: '9', T: '7' };
  const toDigits = (s) => s.split('').map((c) => (/\d/.test(c) ? c : DIGIT[c] || '')).join('');

  // "025/165", "4/102", "TG05/TG30", "GG12/GG70", "SV049/SV122". Returns { num, total, text } or null.
  function parseNumber(text, loose) {
    const t = String(text || '').replace(/[⁄∕\\]/g, '/');
    const out = [];
    // letter prefixes used by subset cards (trainer gallery, galarian gallery, shiny vault...)
    const re1 = /\b(TG|GG|SV|RC|SH|H)\s?(\d{1,3})\s*\/\s*(?:TG|GG|SV|RC|SH|H)?\s?(\d{2,3})\b/gi;
    let m;
    while ((m = re1.exec(t))) out.push({ num: m[1].toUpperCase() + m[2].padStart(2, '0'), total: +m[3], pre: m[1].toUpperCase(), at: m.index, raw: m[0] });
    // loose: a blurry webcam often turns the slash into a dot or comma ("025, 16s")
    const re2 = loose ? /(?<![0-9A-Za-z])([0-9OoIlL|!SsBZDQ]{2,3})\s?[\/.,]\s?([0-9OoIlL|!SsBZDQ]{2,3})(?![0-9A-Za-z])/g
      : /([0-9OoIlL|!SBZDQ]{1,3})\s*\/\s*([0-9OoIlL|!SBZDQ]{2,3})(?![0-9])/g;
    while ((m = re2.exec(t))) {
      const a = toDigits(m[1]), b = toDigits(m[2]);
      if (!a || b.length < 2 || !/\d/.test(m[1] + m[2])) continue;
      const n = +a, tot = +b;
      if (!n || !tot || tot < 5 || n > 500) continue;
      // a real number has at least one actual digit on each side most of the time
      const digitsSeen = (m[1].match(/\d/g) || []).length + (m[2].match(/\d/g) || []).length;
      if (digitsSeen < (loose ? 4 : 2)) continue;
      out.push({ num: String(n), total: tot, at: m.index, raw: m[0] });
    }
    if (!out.length) return null;
    // the collector number is printed near the bottom: prefer the last line with a number on it.
    // On that line, the first one: some cards print a second count after it ("030/128 ⚡08/30").
    out.sort((x, y) => y.at - x.at);
    const last = out[0];
    const same = out.filter((o) => !/\n/.test(t.slice(Math.min(o.at, last.at), Math.max(o.at, last.at))));
    same.sort((x, y) => x.at - y.at);
    return same.length > 1 ? Object.assign({}, same[0], { also: same.slice(1) }) : same[0];
  }

  // words: [{ text, h }] (h = letter height in pixels; the name is the biggest text at the top)
  // names: list of Pokémon names. other: [[name, 'T' or 'E']] Trainer and Energy names.
  // Returns { name, score, sim, kind } (kind 'P', 'T' or 'E') or null.
  const keyCache = new WeakMap();
  // letters the reader mixes up: "lono" for Iono, "0ran" for Oran
  const look = (t) => t.replace(/[l1]/g, 'i').replace(/0/g, 'o');
  const keysOf = (list, kind) => {
    let k = keyCache.get(list);
    if (!k) { k = list.map((n) => (Array.isArray(n) ? [n[0], fold(n[0]), n[1]] : [n, fold(n), kind])).map((x) => x.concat(look(x[1]))); keyCache.set(list, k); }
    return k;
  };
  function findName(words, names, other) {
    if (!words || !words.length) return null;
    const keys = keysOf(names, 'P').concat(other ? keysOf(other) : []);
    const cand = [];
    const ws = words.map((w) => ({ t: fold(w.text), raw: w.text, h: w.h || 1 })).filter((w) => w.t.length >= 2);
    const maxH = Math.max(...ws.map((w) => w.h), 1);
    const SKIP = new Set(['evolves', 'from', 'basic', 'stage', 'stage1', 'stage2', 'hp', 'put', 'on', 'the', 'card', 'pokemon', 'trainer', 'item', 'supporter', 'stadium', 'tool', 'pokemontool', 'energy', 'basicenergy', 'specialenergy', 'ability', 'weakness', 'resistance', 'retreat', 'illus', 'nintendo', 'creatures', 'gamefreak', 'ex', 'gx', 'vmax', 'vstar']);
    // the strip at the top of a Trainer or Energy card says so ("Item ... TRAINER", "ENERGY")
    const header = ws.some((w) => /^(trainer|supporter|item|stadium|energy|pokemontool)$/.test(w.t));
    for (let i = 0; i < ws.length; i++) {
      const single = ws[i];
      const prev = i > 0 ? ws[i - 1].t : '';
      const evolvesFrom = prev === 'from' || (i > 1 && ws[i - 2].t === 'evolves');
      const tries = [single.t];
      // names of more than one word: "Mr. Mime", "Iron Crown", "Professor's Research", "Double Turbo Energy"
      for (let j = i + 1, t = single.t; j < Math.min(ws.length, i + 4); j++) { t += ws[j].t; tries.push(t); }
      for (const t of tries) {
        if (t.length < 3 || SKIP.has(t)) continue;
        const tl = look(t);
        for (const [name, k, kind, kl] of keys) {
          if (Math.abs(k.length - t.length) > 4 && !t.startsWith(k)) continue;
          let s = sim(k, t);
          if (s < 1 && (kl !== k || tl !== t)) s = Math.max(s, sim(kl, tl) - 0.01);
          // name glued to its suffix: "VictiniV", "Charizardex"
          if (t.length > k.length && t.startsWith(k) && k.length >= 4) s = Math.max(s, 0.97);
          if (s < (k.length <= 4 ? 0.95 : 0.74)) continue;
          let score = s * (0.35 + 0.65 * (single.h / maxH));
          if (evolvesFrom) score *= 0.4;
          if (kind !== 'P' && !header) score *= 0.85; // a Pokémon card's own text can mention items and energy
          if (kind === 'P' && header) score *= 0.85;
          cand.push({ name, score, sim: s, kind });
        }
      }
    }
    if (!cand.length) return null;
    cand.sort((a, b) => b.score - a.score);
    return cand[0];
  }

  const api = { fold, lev, sim, parseNumber, findName };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ScoutRead = api;
})(typeof window !== 'undefined' ? window : this);
