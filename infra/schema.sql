-- Every table in the shared D1 database (named pawsandkeys), as it stood on 2026-12-05.
-- Safe to run on a new or existing database: nothing is dropped or replaced.
--   npx wrangler d1 execute pawsandkeys --remote --file infra/schema.sql
-- Some Workers also create their own tables on first use; the family area and Paws & Keys do not, so run this first.

-- Chess Club (this repo, worker/chess-api.js)
CREATE TABLE IF NOT EXISTS chess_players ( name TEXT PRIMARY KEY COLLATE NOCASE, w INTEGER NOT NULL DEFAULT 0, l INTEGER NOT NULL DEFAULT 0, d INTEGER NOT NULL DEFAULT 0, pz INTEGER NOT NULL DEFAULT 0, streak INTEGER NOT NULL DEFAULT 0, best INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL DEFAULT (unixepoch()));
CREATE TABLE IF NOT EXISTS chess_calls (pair TEXT PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chess_games ( id INTEGER PRIMARY KEY AUTOINCREMENT, white TEXT NOT NULL, black TEXT NOT NULL, result TEXT NOT NULL, k INTEGER NOT NULL, at INTEGER NOT NULL);

-- Hello Hatch and Card Scout (this repo, worker/hellohatch-api.js and worker/cards-api.js)
CREATE TABLE IF NOT EXISTS hellohatch_players ( id TEXT PRIMARY KEY, data TEXT, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0 );
CREATE TABLE IF NOT EXISTS cardscout_players ( id TEXT PRIMARY KEY, data TEXT, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0 );
CREATE TABLE IF NOT EXISTS cardscout_images ( id TEXT PRIMARY KEY, type TEXT NOT NULL, data BLOB NOT NULL, bytes INTEGER NOT NULL, updated_at INTEGER NOT NULL );
-- Card Scout Treasure cards (worker/treasure.js): the dearest cards per set from TCGCSV, refreshed by the cron trigger
CREATE TABLE IF NOT EXISTS cardscout_treasure ( pid INTEGER PRIMARY KEY, gid INTEGER NOT NULL, name TEXT NOT NULL, set_name TEXT NOT NULL, num TEXT NOT NULL, rarity TEXT, variant TEXT, price REAL NOT NULL, released TEXT, at INTEGER NOT NULL );
CREATE TABLE IF NOT EXISTS cardscout_treasure_state ( k TEXT PRIMARY KEY, v TEXT NOT NULL );

-- Family area (private repo family-private): art wall, music, backup status
CREATE TABLE IF NOT EXISTS art (id INTEGER PRIMARY KEY AUTOINCREMENT, created INTEGER NOT NULL, by_email TEXT NOT NULL, artist TEXT NOT NULL, title TEXT, full BLOB NOT NULL, thumb BLOB NOT NULL, w INTEGER, h INTEGER, deleted INTEGER, featured INTEGER, featured_at INTEGER);
CREATE INDEX IF NOT EXISTS art_by ON art(by_email, created);
CREATE TABLE IF NOT EXISTS music_songs (id INTEGER PRIMARY KEY, name TEXT, artist TEXT, art TEXT, embed TEXT, seen INTEGER);
CREATE TABLE IF NOT EXISTS music_favs (who TEXT NOT NULL, song_id INTEGER NOT NULL, name TEXT, artist TEXT, art TEXT, embed TEXT NOT NULL, added INTEGER NOT NULL, PRIMARY KEY (who, song_id));
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS tcg_games (id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER, by_email TEXT, kids TEXT NOT NULL, opp TEXT NOT NULL, result TEXT NOT NULL, kids_deck TEXT, kids_type TEXT, kids_mons TEXT, opp_deck TEXT, opp_type TEXT, opp_mons TEXT, note TEXT, deleted INTEGER);

-- Paws & Keys (infra/pawsandkeys/worker.js)
CREATE TABLE IF NOT EXISTS players (family TEXT NOT NULL, player_id TEXT NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (family, player_id));
CREATE TABLE IF NOT EXISTS backups (id INTEGER PRIMARY KEY AUTOINCREMENT, saved_at INTEGER NOT NULL, player_id TEXT NOT NULL, name TEXT, what TEXT NOT NULL, data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS backups_player ON backups(player_id, saved_at);
CREATE TABLE IF NOT EXISTS assets (name TEXT PRIMARY KEY, body TEXT NOT NULL, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pk_timeasks (id TEXT PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'time', player_id TEXT NOT NULL, name TEXT, day TEXT NOT NULL, asked_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending', mins INTEGER NOT NULL DEFAULT 0, token_hash TEXT, code_hash TEXT, tries INTEGER NOT NULL DEFAULT 0, decided_at INTEGER, decided_by TEXT);
CREATE INDEX IF NOT EXISTS pk_timeasks_pd ON pk_timeasks(player_id, day);
