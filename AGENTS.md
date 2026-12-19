# Guide for AI tools working on this site

This repo is the Harsh family website at https://nikhilharsh.com: a home page of small games for two young kids, plus an About page. Read this whole file before changing anything. It explains what lives where, how changes go live, where saved data is kept, and the rules the owner (Nikhil) has set.

**This repo is public, and must stay public** (the family area loads Doodle Studio straight from it). Never commit secrets, tokens, account IDs, email addresses, the kids' names, anyone's saves, or links to private pages. Nikhil wants the repo to hold what's needed to rebuild the site and nothing more.

Last checked against the code and the live Cloudflare setup: 2026-12-05. If something here disagrees with the code or with Cloudflare, trust those and fix this file.

To rebuild the whole setup on a fresh Cloudflare account (database, all three Workers, email, sign-in), follow [REBUILD.md](REBUILD.md).

## House rules

These come from Nikhil and override any default you'd otherwise follow.

1. **Nothing goes live without Nikhil's yes.** A push to `main` publishes immediately (see Deploy), so work on a side branch, show him a preview, and merge only when he says so.
2. **Kids never sign in to anything.** No accounts, passwords, PINs or family codes for the public games. Needing the internet is fine.
3. **Never lose save data.** Every update must load old saves. Add new fields with defaults (each game has a `fixSave`/`fixPlayer` function that fills missing fields); never rename or remove a field, and never drop, rename or empty a database table.
4. **Original art and designs only.** The kids like Pokémon and Minecraft, but no characters, names, art, music or look from those (or any other) games. Card Scout shows official card pictures from the card databases it credits; that is the one exception.
5. **Fixes must work without changing phone or computer settings** (for example, sound must work without asking anyone to turn off silent mode).
6. **One feature per preview.** Keep separate features on separate branches and previews so each can be approved on its own.
7. **Check the live page after every release** in a real browser (see Checking a change).
8. **Stay on Cloudflare's free plan.** Don't turn on paid products or anything that bills per request without asking.

## What's on the site

Each page is a single self-contained HTML file (inline CSS and JS, no build step, no framework).

| Address | File | What it is | Where it saves |
|---|---|---|---|
| `/` | `index.html` | Kids' home: "Pick a game" tiles, featured art wall (hidden until a drawing is featured). Links out to the typing game and the private family area. | Reads `/api/featured` |
| `/about/` | `about/index.html` | Nikhil's bio and a scrolling row of company logos (`assets/logos/`) | Nothing |
| `/chess/` | `chess/index.html`, `chess/engine.js` (rules) | Chess Club: two-player chess, six board themes, puzzles from the free Lichess puzzle API (built-in fallback set if Lichess is down) | Browser (`chess.*` keys) plus shared stats via `/api/chess/*` |
| `/draw/` | `draw/index.html` | Doodle Studio: drawing, comic and coloring pages | Browser only (`doodle.*` keys). The same file also runs inside the private family area, where it can post drawings to the art wall. |
| `/hello-hatch/` | `hello-hatch/index.html` | Hello Hatch: language game (Spanish, Chinese, Hindi); progress is per language | Browser (`hellohatch.v1`) plus `/api/hellohatch` |
| `/cards/` | `cards/index.html`, `cards/read.js`, `cards/names.js` (Pokémon names), `cards/other-names.js` (Trainer and Energy names), `cards/ptcg-sets.json`, `cards/reader/` | Card Scout: Pokémon card lookup (Pokémon, Trainer and Energy cards). The camera picture is read by a picture model on Workers AI through `/api/cards/read` (never saved); if that can't answer, the card is read on the device (a basic Energy by its colour) (Tesseract in `cards/reader/`, see its README). `?reader=old` switches one browser to the on-device reader, `?reader=new` back. Per-kid binders with a running total. | Browser (`cardscout.v1`) plus `/api/cards` |
| `/privacy` | `privacy.html` | What the site keeps. **Update it** when a game starts saving something new. | |
| any wrong address | `404.html` | Kid-friendly missing page with game links | |
| `/status.json` | `worker/index.js` | Health check: which version of key pages is served, art wall count, backup state, music search check | |

Shared files: `assets/fonts/` (self-hosted fonts, see the OFL licence file), `assets/icon-*.png`, `assets/og.png`, `favicon.ico`, `apple-touch-icon.png`, `site.webmanifest`.

When you add a game: give it its own folder with an `index.html`, add a tile to `index.html` and a link in `404.html`, and if it saves anything, add a paragraph to `privacy.html`.

### Related things that are not in this repo

- **Paws & Keys** (typing game) at https://play.nikhilharsh.com. Its page lives in a separate repo, `paws-and-keys` (`index.html` on `main`). It is served by its own Worker, `pawsandkeys`, which was uploaded straight to Cloudflare (not built from any repo): it fetches that `index.html` from GitHub's raw file host and keeps a copy in the database's `assets` table, so a push to that repo's `main` reaches players within about a minute. The Worker also handles saves (`/api/cloud`), the online battle lobby (`/api/live`, a Durable Object) and the "ask for more time" email flow (`/api/timeask`). An exact copy of its code and settings is in `infra/pawsandkeys/` (private values left out). Don't change the live Worker without Nikhil's yes, and when it does change, update that copy.
- **Family area** at the family subdomain linked from the home page: a separate, private repo (`family-private`) and Worker behind Google sign-in (Cloudflare Access). It holds the art wall uploads, music, calendar and Card League (a family card game scoreboard). It is for adults and approved family accounts only and never part of the public games. That repo keeps an exact copy of the family area's Worker code under `server/family-private/`. It also has an old copy of this site's Worker under `server/family-site/`; that one is out of date, and this repo is the real source.

## How it runs

- **Cloudflare Worker `family-site`**, set up in `wrangler.jsonc`. Static files in this folder are served as they are; `worker/` handles only the paths listed in `run_worker_first`: `/api/*`, `/featured/*` and `/status.json`.
- `.assetsignore` decides which files are **not** published. Everything else in the repo is served publicly, so add any new non-page file (docs, scripts, notes) to `.assetsignore`.
- `html_handling: auto-trailing-slash` means `/chess` and `/chess/` both work; `not_found_handling: 404-page` serves `404.html`.
- **Security headers** are set in two places that must match: `_headers` (for page files) and the `SECURITY` object in `worker/index.js` (for Worker responses). The Content Security Policy only allows this site plus a few named hosts (Lichess; on `/cards/*`, the two card databases and their picture servers). A new outside host must be added to the right CSP or the browser will block it.

### Worker routes (`worker/`)

| Route | File | What it does |
|---|---|---|
| `GET /api/chess/state`, `POST /api/chess/events` | `chess-api.js` | Chess Club player list, win/loss/draw counts, puzzle streaks, who called the coin toss. Events are batched (max 50). |
| `GET /api/hellohatch`, `PUT /api/hellohatch/{id}` | `hellohatch-api.js` | All Hello Hatch players, or save one player's whole save |
| `GET /api/cards`, `PUT /api/cards/{id}` | `cards-api.js` | All Card Scout binders, or save one collector's binder |
| `GET /api/cards/lookup?u=` | `cards-api.js` | Backup route for card lookups when the browser can't reach the card databases. Only passes on read-only addresses on the two card APIs. |
| `POST /api/cards/read` | `cards-api.js` | Card reader: takes one JPEG of a card (300 KB max), asks Workers AI (`@cf/google/gemma-4-26b-a4b-it`, about 5.5 neurons a read) for its name, number, set size, set code and the 30th Celebration gold count, and throws the picture away. The camera picture is the whole card plus an enlarged copy of its bottom strip (`readerPicture` in the page). Capped at 150 reads a day (UTC, counted in `cardscout_reads`); over the cap or the account's free AI allowance it answers 429 and the page uses its on-device reader. Needs the `AI` binding in `wrangler.jsonc`. **The free allowance (10,000 neurons a day) is shared with the typing game's voice (`paws-voice`), which uses about 8,000-9,000 a day**: raise the cap only with that in mind. |
| `POST /api/cards/img`, `GET /api/cards/img/{card}/{s\|l}` | `cards-api.js` | Saves and serves a copy of each kept card's official picture (small `s` and large `l`), so binders still show pictures if the picture servers are down. Never camera photos. |
| `GET /api/featured`, `GET /featured/{id}.jpg` | `index.js` | Art wall: only drawings a family member chose to feature |
| `GET /status.json` | `index.js` | Health check |

Each API module creates its own tables with `CREATE TABLE IF NOT EXISTS` on first use. Every table in the database, from all three Workers, is in `infra/schema.sql`; add any new table there too.

## Database

One Cloudflare D1 database (named `pawsandkeys`, bound as `DB`) is **shared by all three Workers**: this site, the family area and Paws & Keys. A table you change here may be used by another Worker. Each feature keeps to its own tables.

| Table | Written by | Holds |
|---|---|---|
| `chess_players`, `chess_games`, `chess_calls` | this site | Chess Club stats, game log, coin-toss calls |
| `hellohatch_players` | this site | One row per Hello Hatch player: `data` (JSON save), `updated_at` (ms), `deleted` |
| `cardscout_players` | this site | One row per Card Scout collector, same shape |
| `cardscout_images` | this site | Saved card pictures (capped at about 1.5 GB and 6,000 rows) |
| `cardscout_reads` | this site | How many cards the card reader read each day (no pictures) |
| `art` | family area | Drawings; this site only reads featured ones |
| `music_songs`, `music_favs` | family area | Music search memory and favourites |
| `meta` | family area | Backup status |
| `tcg_games` | family area | Card League: family card game results (one row per game, removed games only marked) |
| `players` | Paws & Keys | One row per typing game player (JSON save) |
| `backups` | Paws & Keys | Recent copies of typing game saves, trimmed automatically |
| `assets` | Paws & Keys | The served copy of its page |
| `pk_timeasks` | Paws & Keys | "Ask for more time" requests (codes are stored only as hashes) |

**Backup: a nightly copy on Nikhil's home server.** Since 2026-12-05 the home server pulls the whole database every night with a read-only token and keeps 30 nightly and 12 monthly copies there (card picture copies left out). How it works, where the copies live and how to restore one: [infra/backup/README.md](infra/backup/README.md). The old family-area backup to GitHub stays off; don't turn it back on. D1 Time Travel (point-in-time restore in the Cloudflare dashboard) is still the quickest undo for a bad write, so ask Nikhil before any write that isn't a normal game save. A new table is copied automatically, with nothing to change in the backup.

## How saves work

No sign-in anywhere; every family computer sees every player. The pattern for Hello Hatch and Card Scout:

1. The game keeps its full state in `localStorage` and works offline.
2. On `*.nikhilharsh.com` it also syncs: it pulls everyone from `GET /api/{game}` and pushes a changed player's whole save with `PUT /api/{game}/{id}`.
3. Each save carries `updated_at` (ms). The server keeps the newer copy and ignores an older one; deletes are kept as markers (`deleted = 1`) so they spread to other computers.
4. On load, `fixSave`/`fixPlayer` fills in any missing field with a default. **Every new field needs a default there.**

Chess Club keeps its own state in the browser and sends small events (game result, puzzle solved) to `/api/chess/events`. Doodle saves only in the browser on the public site.

The privacy page tells families that anyone who opens these games can see the players' first names and progress. Don't save anything more personal than that.

## Deploy and rollback

- **Deploy:** Cloudflare Workers Builds watches this repo. Every push to `main` runs `npx wrangler deploy` and the change is live within a few minutes. Only `main` builds; other branches are not built or previewed by Cloudflare.
- **Rollback:** Cloudflare dashboard, Workers, `family-site`, Deployments, roll back to an earlier version. Or revert the commit on `main` and push. Rollback restores code only, not database rows.
- **Local run:** `npm install`, then `npm run dev` (Wrangler with a local stand-in database). Don't point local runs at the live database.

## Working on a change

The pattern that has worked here:

1. Branch off `main` (`claude/...` or similar). Keep one feature per branch.
2. Make the change. Keep each page self-contained, phone-friendly (test at a narrow width) and working on the kids' Chromebooks.
3. Show Nikhil a preview. Cloudflare doesn't build branches, so use a private hosted preview of the page (for example, an artifact or a local `npm run dev` screenshot). A preview that talks to the live API will read and write real family data: use a test player, or stub the API.
4. On his "put it live", merge to `main` and push.
5. Check the live page.

### Checking a change

- Open the live page in a browser (not only the shell: some AI sandboxes can't reach the site with curl, but a browser can). Hard-reload, check the change, check a phone-width window, and look at the browser console for errors.
- `https://nikhilharsh.com/status.json` shows a short hash of the home page and Doodle as served, which confirms a deploy landed.
- Don't play or save as one of the kids to test: their saves are live and shared. Create a clearly named test player and delete it afterwards. (In Paws & Keys, even opening a kid's profile hands out that day's gift and uses their play time.)

## Work in progress

- **Card Scout picture reader** (branch `claude/cardscout-vision-scanner`, waiting for Nikhil's yes): `/api/cards/read` on Workers AI, page changes in `cards/index.html`. Try it at the preview Worker `cardscout-preview` (workers.dev; see `infra/cardscout-preview/README.md`), which has no database, so binders there stay in that browser. Test results and cost are in that README. It replaces branch `claude/project-thread-dwegs2` (the first try, with Llama 4 Scout).

- Three finished but unreleased games (Critter Match `match/`, Sky Tower `tower/`, Burrow Buddies `buddies/`) are on branch `claude/project-thread-1c3v3p`. Nikhil has held them back; don't merge them without his yes.
- The art wall stays hidden on the home page until a drawing is featured from the family area.
