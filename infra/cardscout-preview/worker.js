// Card Scout preview Worker (cardscout-preview on workers.dev). Not the live site and not built from this repo:
// it is uploaded by hand (see README.md here) to let Nikhil try a Card Scout branch on his phone before it goes live.
// - Pages and scripts are fetched from the branch named in BRANCH on GitHub (this repo is public), so a push to
//   that branch shows up here within a minute or two.
// - /api/cards/* runs that branch's worker/cards-api.js, with the AI binding, but with NO database: a stand-in that
//   keeps nothing replaces it. The preview can never read or change the family's binders.
// - The page keeps binders in the browser only here (it syncs only on nikhilharsh.com).
import { handleCards } from './cards-api.js';

const BRANCH = 'claude/cardscout-vision-scanner';
const RAW = 'https://raw.githubusercontent.com/nikhilharsh-droid/family-site/refs/heads/' + BRANCH + '/';
// models the preview may be asked to compare (header x-read-model); anything else uses the branch's default
const MODELS = ['@cf/meta/llama-4-scout-17b-16e-instruct', '@cf/google/gemma-4-26b-a4b-it', '@cf/mistralai/mistral-small-3.1-24b-instruct', '@cf/moondream/moondream3.1-9B-A2B', '@cf/qwen/qwen3.8-27b'];
const PREVIEW_CAP = 400; // reads per running copy of this Worker, on top of the branch's own daily cap
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', json: 'application/json', css: 'text/css', png: 'image/png', ico: 'image/x-icon', webmanifest: 'application/manifest+json', woff2: 'font/woff2', gz: 'application/gzip', wasm: 'application/wasm', txt: 'text/plain; charset=utf-8', svg: 'image/svg+xml' };
const SECURITY = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'SAMEORIGIN',
  'Strict-Transport-Security': 'max-age=31536000', 'X-Robots-Tag': 'noindex, nofollow',
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), payment=(), usb=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://images.pokemontcg.io https://images.scrydex.com https://assets.tcgdex.net; font-src 'self'; connect-src 'self' https://api.pokemontcg.io https://api.tcgdex.net https://images.pokemontcg.io https://images.scrydex.com https://assets.tcgdex.net; media-src 'self' data: blob:; worker-src 'self' blob:; frame-ancestors 'self'; base-uri 'self'; form-action 'self'; object-src 'none'",
};
// stand-in for the database: only the daily read count is kept, in memory, and lost when this copy stops
const counts = new Map();
const noDB = {
  prepare(sql) {
    let args = [];
    const st = {
      bind(...a) { args = a; return st; },
      async run() { return { success: true, meta: {} }; },
      async all() { return { results: [] }; },
      async first() {
        if (/INSERT INTO cardscout_reads/.test(sql)) { const n = (counts.get(args[0]) || 0) + 1; counts.set(args[0], n); return { n }; }
        return null;
      },
    };
    return st;
  },
};
let reads = 0;
export default {
  async fetch(request, env) {
    const res = await route(request, env).catch(() => new Response('Something went wrong.', { status: 500 }));
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(SECURITY)) out.headers.set(k, v);
    return out;
  },
};
async function route(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path.startsWith('/api/cards')) {
    if (path === '/api/cards/read' && ++reads > PREVIEW_CAP) return new Response(JSON.stringify({ error: 'resting until tomorrow' }), { status: 429 });
    const want = request.headers.get('x-read-model');
    const e = { AI: env.AI, DB: noDB, READ_MODEL: MODELS.includes(want) ? want : undefined };
    return (await handleCards(request, e)) || new Response('Not found', { status: 404 });
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
  if (path === '/' || path === '/cards') return Response.redirect(url.origin + '/cards/', 302);
  let file = path.slice(1);
  if (file.endsWith('/')) file += 'index.html';
  const ok = /^(cards|assets)\/[A-Za-z0-9._\/-]+$/.test(file) || /^(favicon\.ico|apple-touch-icon\.png|site\.webmanifest)$/.test(file);
  if (!ok || file.includes('..')) return new Response('Not found', { status: 404 });
  const r = await fetch(RAW + file, { cf: { cacheTtl: 60, cacheEverything: true } });
  if (!r.ok) return new Response('Not found', { status: 404 });
  const ext = (file.match(/\.([a-z0-9]+)$/) || [])[1] || '';
  return new Response(r.body, { headers: { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' } });
}
