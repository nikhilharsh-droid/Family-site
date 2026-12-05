# Rebuilding everything from scratch

How to bring back nikhilharsh.com, the Paws & Keys typing game and the private family area on a fresh Cloudflare account. Read [AGENTS.md](AGENTS.md) first for what each part does.

This repo is public, so it holds the code and settings but none of the private values: email addresses, keys, the family's Google accounts or anyone's saves. Where a step needs one, it says so and you supply it. Checked against the live setup on 2026-12-05.

## What you need

- A Cloudflare account (everything here runs on free plans) with the `nikhilharsh.com` zone added and its nameservers pointed at Cloudflare.
- Three GitHub repos under one account:
  - `family-site` (this repo, **must stay public**: the family area loads Doodle Studio from it without a key).
  - `paws-and-keys` (the typing game's page, **must stay public**: its Worker loads the game from it without a key).
  - `family-private` (private: the family area's pages and a copy of its Worker code).
- Node.js, to run `npx wrangler`.

## 1. Database

All three Workers share one D1 database.

1. Create it: `npx wrangler d1 create pawsandkeys`. Note the database id it prints.
2. Create every table: `npx wrangler d1 execute pawsandkeys --remote --file infra/schema.sql`.
3. Put the new id in `wrangler.jsonc` (this repo) and in `infra/pawsandkeys/wrangler.jsonc`.
4. To bring players, saves and drawings back, load the newest copy from Nikhil's home server into the new database (see [infra/backup/README.md](infra/backup/README.md), Restoring). When moving to a new account while the old one still works, copy the data across as in Moving the data below.

## 2. The main site (`family-site` Worker)

1. In Cloudflare: Workers & Pages, Create, Import a repository, and pick this repo. Settings that match the live one: production branch `main`, build command empty, deploy command `npx wrangler deploy`, root directory `/`. No builds for other branches.
2. The custom domains `nikhilharsh.com` and `www.nikhilharsh.com` come from `routes` in `wrangler.jsonc`; Cloudflare creates their DNS records on deploy.
3. Push to `main` (or retry the first build). Check `https://nikhilharsh.com/status.json`, then each game.

No secrets or other settings are needed.

## 3. Paws & Keys (`pawsandkeys` Worker)

The code is `infra/pawsandkeys/worker.js`, an exact copy of the live Worker. It serves the game from the `paws-and-keys` repo, keeps saves in the `players` table, runs the online battle lobby, and emails the grown-ups when a kid asks for more time.

1. **Email first.** In the zone: Email, Email Routing, enable it. Cloudflare adds its MX, SPF and DKIM records. If the zone has a "no mail" null MX record (`.`) or an SPF record of `v=spf1 -all`, remove them first or Email Routing won't turn on. Keep the DMARC record (`p=reject`). No routing rules are needed: the catch-all is off, so mail sent to the domain is dropped.
2. Under Destination addresses, add each grown-up's email address. Each person must click Cloudflare's confirmation email before the Worker can send to them.
3. Fill in the `<...>` values in `infra/pawsandkeys/wrangler.jsonc` (database id and the grown-ups' addresses). Don't commit them.
4. From `infra/pawsandkeys/`: `npx wrangler deploy`. This creates the battle lobby (Durable Object `Hub`, SQLite-backed) and the custom domain `play.nikhilharsh.com`.
5. Open `https://play.nikhilharsh.com` and check that the game loads and a test player saves. Emails come from `paws@nikhilharsh.com`, which only works with Email Routing on.

The game's page itself is updated by pushing to `main` in the `paws-and-keys` repo; it reaches players within about a minute. Its built-in setting may still name an old Google Sheet: the Worker reroutes those saves to `/api/cloud`, so the Sheet is not needed.

## 4. Family area (`family-private` Worker)

Its pages and an exact copy of its Worker code (checked 2026-12-05) are in the private repo, under `server/family-private/worker.js`; that folder's README lists its settings. The code stays private because it names family members.

1. **Sign-in.** Cloudflare Zero Trust (free plan): add Google as an identity provider (needs a Google Cloud OAuth client). Create a self-hosted Access application for `family.nikhilharsh.com`, session length 720 hours, skip the identity provider picker and go straight to Google. Add one Allow policy, "Family members", that includes each allowed Google account by email.
2. In the Worker code, change `TEAM` to your Zero Trust team address and `AUD` to the new application's audience tag. The Worker checks the sign-in token itself as a second lock.
3. Deploy it as `family-private` with: D1 binding `DB` (the shared database); secret `GH_TOKEN`, a GitHub fine-grained token that can read contents of `family-private`; secret `ICS_URL`, the family Google Calendar's secret iCal address. Compatibility date `2026-11-01`. Custom domain `family.nikhilharsh.com`.
4. No cron trigger: the code still contains an old nightly backup job to GitHub, switched off on purpose. Leave it off; the home server's nightly copy (infra/backup/) replaced it.

## Moving the data

The kids' saves and drawings live only in the database. To move them to a new account while the old one still works, export from the old one:

```
npx wrangler d1 export pawsandkeys --remote --output family-db.sql
```

Then load it into the new database with `npx wrangler d1 execute pawsandkeys --remote --file family-db.sql`, and delete the file afterwards. **Never commit it to this repo**: it holds the kids' names and saves.

## Keeping this file true

When a Worker, table or setting changes in Cloudflare, update this file in the same change:

- New or changed table: add it to `infra/schema.sql`.
- Paws & Keys Worker changed: copy the live code over `infra/pawsandkeys/worker.js` and check that its SHA-256 matches the live script.
- Family area Worker changed: update the copy in the private repo, not here.
