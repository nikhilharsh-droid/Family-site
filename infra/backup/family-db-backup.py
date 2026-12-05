#!/usr/bin/env python3
"""Nightly copy of the family site's D1 database onto the home server.

Reads every table of the shared D1 database (chess stats, game saves, drawings,
music, Paws & Keys saves) through Cloudflare's API with a read-only token, writes
a gzipped SQL file that can be loaded into a new D1 database, and checks the copy
by loading it into a throwaway SQLite database and comparing row counts.

Only Python 3's standard library is used. No secrets live in this file or in the
copies it writes: the token is read from a file only its owner can read.

Settings (environment, or ~/.config/family-backup/env as KEY=value lines):
  CF_ACCOUNT_ID   Cloudflare account id (needed with a D1-read-only token,
                  which can't list accounts)
  CF_D1_ID        D1 database id (if missing, looked up by the name pawsandkeys)
  CF_TOKEN_FILE   file holding a Cloudflare API token with only "D1 Read"
                  (default ~/.config/family-backup/token, must be mode 600)
  BACKUP_DIR      where copies go (default ~/backups/family-site)
  KEEP_DAYS       nightly copies to keep (default 30)
  KEEP_MONTHS     first-of-month copies to keep (default 12)

Usage:
  family-db-backup.py            take a copy now
  family-db-backup.py --check F  load copy F into a scratch SQLite file and report
"""
import datetime, gzip, json, os, sqlite3, sys, tempfile, time, urllib.error, urllib.request

HOME = os.path.expanduser("~")
CONF = os.path.join(HOME, ".config", "family-backup", "env")

# Tables left out of the copy. cardscout_images only holds copies of official card
# pictures that Card Scout downloads again by itself; it can grow to about 1.5 GB.
# Its table definition is still kept, so a restore recreates it empty.
SKIP_DATA = {"cardscout_images"}


def settings():
    s = {}
    if os.path.exists(CONF):
        for line in open(CONF):
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                s[k.strip()] = v.strip().strip('"')
    for k in ("CF_ACCOUNT_ID", "CF_D1_ID", "CF_TOKEN_FILE", "BACKUP_DIR", "KEEP_DAYS", "KEEP_MONTHS"):
        if os.environ.get(k):
            s[k] = os.environ[k]
    s.setdefault("CF_TOKEN_FILE", os.path.join(HOME, ".config", "family-backup", "token"))
    s.setdefault("BACKUP_DIR", os.path.join(HOME, "backups", "family-site"))
    s["KEEP_DAYS"] = int(s.get("KEEP_DAYS", 30))
    s["KEEP_MONTHS"] = int(s.get("KEEP_MONTHS", 12))
    return s


def read_token(path):
    st = os.stat(path)
    if st.st_mode & 0o077:
        raise RuntimeError(f"Token file {path} can be read by others; run: chmod 600 {path}")
    return open(path).read().strip()


DB_NAME = "pawsandkeys"


def api_get(path, token):
    req = urllib.request.Request("https://api.cloudflare.com/client/v4" + path, headers={"Authorization": "Bearer " + token})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.load(r)["result"]
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"Cloudflare API {path.split('?')[0]} failed with HTTP {e.code}") from None


class D1:
    """Runs one SQL statement at a time through Cloudflare's D1 query API."""

    def __init__(self, account, db, token):
        self.url = f"https://api.cloudflare.com/client/v4/accounts/{account}/d1/database/{db}/query"
        self.token = token

    def query(self, sql, params=None):
        body = json.dumps({"sql": sql, "params": params or []}).encode()
        for attempt in range(4):
            req = urllib.request.Request(self.url, data=body, method="POST", headers={
                "Authorization": "Bearer " + self.token, "Content-Type": "application/json"})
            try:
                with urllib.request.urlopen(req, timeout=60) as r:
                    data = json.load(r)
                if not data.get("success"):
                    raise RuntimeError("D1 said: " + json.dumps(data.get("errors")))
                return data["result"][0]["results"]
            except urllib.error.HTTPError as e:
                # Never print the request: it carries the token.
                if e.code in (429, 500, 502, 503, 504) and attempt < 3:
                    time.sleep(5 * (attempt + 1))
                    continue
                raise RuntimeError(f"D1 query failed with HTTP {e.code}") from None
            except urllib.error.URLError as e:
                if attempt < 3:
                    time.sleep(5 * (attempt + 1))
                    continue
                raise RuntimeError(f"Could not reach Cloudflare: {e.reason}") from None


def qi(name):
    return '"' + name.replace('"', '""') + '"'


# D1 refuses any single SQL statement over 100,000 bytes. A long text or picture is
# written as a short INSERT followed by UPDATEs that add it on piece by piece.
MAX_STMT = 90_000
PIECE = 60_000


def text_pieces(lit):
    """Splits a quoted SQL text literal ('...') into quoted pieces of at most PIECE bytes."""
    raw = lit[1:-1].replace("''", "'")
    pieces, cur, size = [], [], 0
    for ch in raw:
        b = len(ch.encode()) * (2 if ch == "'" else 1)
        if size + b > PIECE:
            pieces.append(cur)
            cur, size = [], 0
        cur.append(ch)
        size += b
    pieces.append(cur)
    return ["'" + "".join(p).replace("'", "''") + "'" for p in pieces]


def insert_sql(table, cols, pks, lits, rowid):
    stmt = ("INSERT INTO " + qi(table) + " (" + ",".join(qi(c) for c in cols) + ") VALUES(" + ",".join(lits) + ");")
    if len(stmt.encode()) <= MAX_STMT:
        return [stmt]
    keycols, keylits, first = list(cols), list(lits), list(lits)
    if pks:
        where = " AND ".join(qi(k) + " = " + lits[cols.index(k)] for k in pks)
    else:
        keycols, first = ["rowid"] + keycols, [str(rowid)] + first
        where = "rowid = " + str(rowid)
    later = []
    for i, (c, lit) in enumerate(zip(cols, lits)):
        if len(lit.encode()) <= PIECE // 2 or c in pks:
            continue
        j = i + (len(keycols) - len(cols))
        if lit.startswith("X'"):
            hexs = lit[2:-1]
            first[j] = "X''"
            for k in range(0, len(hexs), PIECE):
                later.append(f"UPDATE {qi(table)} SET {qi(c)} = CAST({qi(c)} || X'{hexs[k:k + PIECE]}' AS BLOB) WHERE {where};")
        else:
            first[j] = "''"
            for piece in text_pieces(lit):
                later.append(f"UPDATE {qi(table)} SET {qi(c)} = {qi(c)} || {piece} WHERE {where};")
    head = "INSERT INTO " + qi(table) + " (" + ",".join(qi(c) for c in keycols) + ") VALUES(" + ",".join(first) + ");"
    return [head] + later


def dump(d1):
    """Returns (sql_text, {table: rows_copied}) for the whole database."""
    objs = d1.query(
        "SELECT type, name, tbl_name, sql FROM sqlite_master "
        "WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%' "
        "ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END, name")
    tables = [o for o in objs if o["type"] == "table"]
    out = ["-- Family site database copy, taken " + datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
           "-- Load into a new D1 database: npx wrangler d1 execute <name> --remote --file <this file, unzipped>",
           "PRAGMA defer_foreign_keys = true;"]
    counts = {}
    for t in tables:
        name = t["name"]
        ddl = t["sql"]
        if ddl.upper().startswith("CREATE TABLE ") and "IF NOT EXISTS" not in ddl.upper()[:30]:
            ddl = "CREATE TABLE IF NOT EXISTS " + ddl[len("CREATE TABLE "):]
        out.append(ddl + ";")
        if name in SKIP_DATA:
            counts[name] = 0
            continue
        info = d1.query("SELECT name, pk FROM pragma_table_info(?)", [name])
        cols = [c["name"] for c in info]
        pks = [c["name"] for c in sorted(info, key=lambda c: c["pk"]) if c["pk"]]
        # Rows go into one response page each up to about 1.5 MB.
        biggest = d1.query("SELECT max(" + " + ".join(
            "coalesce(length(CAST(" + qi(c) + " AS BLOB)), 0)" for c in cols) + ") AS m FROM " + qi(name))[0]["m"] or 0
        page = max(1, min(300, 1_500_000 // (2 * biggest + 50)))
        picks = ", ".join(f"quote({qi(c)}) AS c{i}" for i, c in enumerate(cols))
        sql = f"SELECT rowid AS r, {picks} FROM {qi(name)} WHERE rowid > ? ORDER BY rowid LIMIT {page}"
        last, n = -(2 ** 63), 0
        while True:
            rows = d1.query(sql, [last])
            for row in rows:
                out.extend(insert_sql(name, cols, pks, [row[f"c{i}"] for i in range(len(cols))], row["r"]))
                last = row["r"]
                n += 1
            if len(rows) < page:
                break
        counts[name] = n
    for o in objs:
        if o["type"] != "table":
            ddl = o["sql"]
            for kind in ("CREATE INDEX ", "CREATE UNIQUE INDEX ", "CREATE TRIGGER ", "CREATE VIEW "):
                if ddl.upper().startswith(kind) and "IF NOT EXISTS" not in ddl.upper()[:40]:
                    ddl = kind + "IF NOT EXISTS " + ddl[len(kind):]
            out.append(ddl + ";")
    return "\n".join(out) + "\n", counts


def check(sql_text):
    """Loads a copy into a throwaway SQLite file and returns its row counts."""
    with tempfile.TemporaryDirectory() as d:
        db = sqlite3.connect(os.path.join(d, "restore-test.sqlite3"))
        db.executescript(sql_text)
        ok = db.execute("PRAGMA integrity_check").fetchone()[0]
        if ok != "ok":
            raise RuntimeError("Restored copy failed SQLite's integrity check: " + ok)
        names = [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
        counts = {n: db.execute("SELECT COUNT(*) FROM " + qi(n)).fetchone()[0] for n in names}
        db.close()
        return counts


def prune(root, keep_days, keep_months):
    daily = os.path.join(root, "daily")
    monthly = os.path.join(root, "monthly")
    files = sorted(f for f in os.listdir(daily) if f.endswith(".sql.gz"))
    for f in files[:-keep_days] if keep_days > 0 else []:
        os.remove(os.path.join(daily, f))
    mfiles = sorted(f for f in os.listdir(monthly) if f.endswith(".sql.gz"))
    for f in mfiles[:-keep_months] if keep_months > 0 else []:
        os.remove(os.path.join(monthly, f))


def log(root, msg):
    line = datetime.datetime.now().astimezone().isoformat(timespec="seconds") + " " + msg
    print(line)
    with open(os.path.join(root, "backup.log"), "a") as f:
        f.write(line + "\n")


def main():
    if len(sys.argv) == 3 and sys.argv[1] == "--check":
        counts = check(gzip.open(sys.argv[2], "rt").read())
        print(json.dumps(counts, indent=1, sort_keys=True))
        return
    s = settings()
    root = s["BACKUP_DIR"]
    for sub in ("daily", "monthly"):
        os.makedirs(os.path.join(root, sub), mode=0o700, exist_ok=True)
    os.chmod(root, 0o700)
    try:
        token = read_token(s["CF_TOKEN_FILE"])
        account, db = s.get("CF_ACCOUNT_ID"), s.get("CF_D1_ID")
        if not account:
            accounts = api_get("/accounts", token)
            if len(accounts) != 1:
                raise RuntimeError(f"The token sees {len(accounts)} accounts; set CF_ACCOUNT_ID in {CONF}")
            account = accounts[0]["id"]
        if not db:
            found = [d for d in api_get(f"/accounts/{account}/d1/database?name={DB_NAME}", token) if d.get("name") == DB_NAME]
            if len(found) != 1:
                raise RuntimeError(f"Couldn't find the D1 database named {DB_NAME}; set CF_D1_ID in {CONF}")
            db = found[0]["uuid"]
        d1 = D1(account, db, token)
        sql_text, copied = dump(d1)
        restored = check(sql_text)
        live = {t: d1.query("SELECT COUNT(*) AS n FROM " + qi(t))[0]["n"] for t in copied if t not in SKIP_DATA}
        bad = {t: (restored.get(t), live[t]) for t in live if restored.get(t) != copied[t] or abs(live[t] - copied[t]) > 5}
        if bad:
            raise RuntimeError("Row counts don't match (copy, live): " + json.dumps(bad))
        day = datetime.date.today().isoformat()
        final = os.path.join(root, "daily", f"family-{day}.sql.gz")
        tmp = final + ".part"
        with gzip.open(tmp, "wt", compresslevel=9) as f:
            f.write(sql_text)
        os.chmod(tmp, 0o600)
        os.replace(tmp, final)
        if day.endswith("-01") or not os.listdir(os.path.join(root, "monthly")):
            mdest = os.path.join(root, "monthly", f"family-{day[:7]}.sql.gz")
            with open(final, "rb") as a, open(mdest, "wb") as b:
                b.write(a.read())
            os.chmod(mdest, 0o600)
        prune(root, s["KEEP_DAYS"], s["KEEP_MONTHS"])
        status = {"ok": True, "at": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
                  "file": os.path.basename(final), "bytes": os.path.getsize(final), "rows": copied}
        log(root, f"OK {os.path.basename(final)} {os.path.getsize(final)} bytes, rows {json.dumps(copied, sort_keys=True)}")
    except Exception as e:
        status = {"ok": False, "at": datetime.datetime.now().astimezone().isoformat(timespec="seconds"), "error": str(e)}
        log(root, "FAILED " + str(e))
    with open(os.path.join(root, "last-run.json"), "w") as f:
        json.dump(status, f, indent=1)
    sys.exit(0 if status["ok"] else 1)


if __name__ == "__main__":
    main()
