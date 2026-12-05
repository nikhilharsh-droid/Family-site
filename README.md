# Family site

The Harsh family home page at https://nikhilharsh.com: small games for the kids plus an About page. The typing game is at https://play.nikhilharsh.com (separate repo).

**Working on this with an AI tool?** Start with [AGENTS.md](AGENTS.md): it has the site map, the database, how saves work, how to deploy and roll back, and the house rules. [REBUILD.md](REBUILD.md) rebuilds everything on a fresh Cloudflare account.

- **What's here:** each page is one self-contained file: `index.html` (home), `about/`, `chess/` (Chess Club), `draw/` (Doodle Studio), `hello-hatch/` (language game), `cards/` (Card Scout), `privacy.html`, `404.html`.
- **How it runs:** `wrangler.jsonc` is the Cloudflare setup. Page files in this folder are served as they are; `worker/` handles the live parts (`/api/*` for Chess Club stats, Hello Hatch saves, Card Scout binders and the art wall, plus `/status.json`). Security headers are in `_headers` and in `worker/index.js`. Files listed in `.assetsignore` are not published; everything else is public.
- **Publishing:** push to `main` and Cloudflare publishes it within a few minutes. Only `main` is built; other branches don't get a preview link from Cloudflare. The database is shared with the live games, so test with a test player.
- **Try it locally:** `npm install`, then `npm run dev` (uses a stand-in database on your computer).
- **LinkedIn link:** in `about/index.html` (the Connect button) and `privacy.html` (contact line).
- **Company logos:** stored in `assets/logos/` and listed on the About page (`about/index.html`). Logos show in white on the dark background.
- **Chess Club:** `chess/index.html` for the page, `engine.js` for the rules. Puzzles come live from the free Lichess puzzle API; if Lichess can't be reached it falls back to a small built-in set.
- **Rolling back:** in Cloudflare, open Workers, family-site, then Deployments, and roll back to an earlier version. Each push to `main` makes a new one. This rolls back code, not saved data.
