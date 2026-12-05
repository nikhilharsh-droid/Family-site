# Nightly database copy on the home server

`family-db-backup.py` copies the shared D1 database (named `pawsandkeys`: chess stats, Hello Hatch and Card Scout saves, Paws & Keys saves, art wall drawings, music) to Nikhil's home server every night. It needs only Python 3 (standard library) and a Cloudflare API token that can **read** D1, nothing more.

Each night it:

1. Reads every table through Cloudflare's D1 query API, a page at a time (drawings two rows at a time), using `SELECT` only.
2. Writes one gzipped SQL file that loads into a new D1 database or into plain SQLite.
3. Loads that file into a throwaway SQLite database, runs SQLite's integrity check and compares every table's row count with the live database. A copy that fails is not kept.
4. Keeps the last 30 nightly copies and one copy from the 1st of each month for 12 months.

Left out: the rows of `cardscout_images` (copies of official card pictures that Card Scout downloads again by itself). Its table is still created on restore, empty.

## Where things live on the server

| Path | What |
|---|---|
| `~/bin/family-db-backup.py` | This script |
| `~/.config/family-backup/env` | `CF_ACCOUNT_ID=` and `CF_D1_ID=` (a token that can only read D1 can't look the account up), plus optional `KEEP_DAYS=` and `KEEP_MONTHS=` |
| `~/.config/family-backup/token` | The read-only API token, nothing else in the file (mode 600; the script refuses a token file others can read) |
| `~/backups/family-site/daily/family-YYYY-MM-DD.sql.gz` | Nightly copies |
| `~/backups/family-site/monthly/family-YYYY-MM.sql.gz` | Monthly copies |
| `~/backups/family-site/last-run.json`, `backup.log` | Result of the last run, and one line per run (no token, no data) |

The job runs from the owner's crontab, so it needs no admin rights and opens no ports:

```
30 3 * * * /usr/bin/python3 $HOME/bin/family-db-backup.py >/dev/null 2>&1
```

(3:30 AM Eastern, the server's time zone. Set up and first run on 2026-12-05.)

## The token

Cloudflare dashboard, My Profile, API Tokens, Create Token, Custom token. One permission: **Account, D1, Read**. Account resources: only the family account. No zone access. D1 permissions apply to the whole account, not one database, so this token can read every D1 database on the account and change none.

## Restoring

Check a copy without touching anything live:

```
python3 ~/bin/family-db-backup.py --check ~/backups/family-site/daily/family-YYYY-MM-DD.sql.gz
```

Load a copy into a new D1 database (never into the live one unless Nikhil says so, since it would add rows on top of what's there):

```
gunzip -k family-YYYY-MM-DD.sql.gz
npx wrangler d1 create pawsandkeys-restore
npx wrangler d1 execute pawsandkeys-restore --remote --file family-YYYY-MM-DD.sql
```

Then point the Workers' `DB` binding at the restored database, or copy single rows back. D1 Time Travel in the Cloudflare dashboard is still the quickest undo for a bad write in the last 7 days (the free plan's limit).
