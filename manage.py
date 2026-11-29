"""Local PostgreSQL setup, migration and encrypted backup tools."""
import argparse
import base64
import hashlib
import json
import os
import secrets
import subprocess
from copy import deepcopy
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from cryptography.fernet import Fernet
from dotenv import load_dotenv
from psycopg.conninfo import conninfo_to_dict

from community import username
from community_db import connect, migrate, save_board, validate_tiers

ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / ".env")
load_dotenv(ROOT / ".env.cloud")


def dsn():
    value = os.getenv("DATABASE_DIRECT_URL") or os.getenv("DATABASE_URL")
    if not value:
        raise SystemExit("Set DATABASE_DIRECT_URL in the private environment.")
    return value


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def exact_board(conn, owner, year):
    row = conn.execute("SELECT tiers FROM boards WHERE user_id=%s AND year=%s", (owner, year)).fetchone()
    if not row:
        raise SystemExit("No board found.")
    tiers = row["tiers"]
    for group in tiers.values():
        for game in group:
            cover = game["cover"]
            asset = cover.pop("digest", None)
            if asset:
                media = conn.execute("SELECT media_type,content FROM cover_assets WHERE user_id=%s AND digest=%s",
                                     (owner, asset)).fetchone()
                cover["data"] = "data:" + media["media_type"] + ";base64," + base64.b64encode(media["content"]).decode()
    return tiers


def owner_import(args):
    path = Path(args.archive)
    raw = path.read_bytes()
    source = json.loads(raw.decode("utf-8-sig"))
    target = str(args.year)
    if source.get("version") != 2 or set(source.get("boards", {})) != {target}:
        raise SystemExit("Expected a version 2 archive containing exactly the selected year.")
    tiers = source["boards"][target]
    validate_tiers(tiers)
    slug = username(args.username)
    token = secrets.token_urlsafe(48)
    output = Path(args.setup_file)
    if output.exists():
        raise SystemExit("The setup file already exists.")
    output.parent.mkdir(parents=True, exist_ok=True)
    database = dsn()
    with connect(database) as conn:
        account = conn.execute("SELECT id,is_admin FROM users WHERE username=%s", (slug,)).fetchone()
        if account:
            if not account["is_admin"]:
                raise SystemExit("This username belongs to a non-administrator.")
            if exact_board(conn, account["id"], args.year) != tiers:
                raise SystemExit("Existing administrator board differs; no changes made.")
            print("Existing private board matches the input exactly.")
            return
        owner = uuid4()
        conn.execute("""INSERT INTO users(id,username,nickname,is_admin,activation_hash,activation_expiry)
                        VALUES(%s,%s,%s,true,%s,now()+interval '7 days')""",
                     (owner, slug, args.nickname or slug, digest(token)))
        revision, conflict = save_board(conn, owner, args.year, 0, uuid4(), "", False, deepcopy(tiers))
        if revision != 1 or conflict or exact_board(conn, owner, args.year) != tiers:
            raise SystemExit("Verification failed. Import rolled back.")
    try:
        with output.open("x", encoding="utf-8") as file:
            file.write("GameTierList administrator password setup\nUsername: " + slug + "\n"
                       "One-time code: " + token + "\nUse /activate on your own deployment. Expires after seven days.\n")
    except OSError:
        raise SystemExit("Import committed; setup code could not be saved. Run owner-code to replace it.")
    with connect(database) as conn:
        selected = conn.execute("""SELECT b.published,u.is_public,u.is_admin,b.revision FROM users u
                                   JOIN boards b ON b.user_id=u.id WHERE u.id=%s AND b.year=%s""",
                                (owner, args.year)).fetchone()
        if selected != {"published":False,"is_public":False,"is_admin":True,"revision":1} or exact_board(conn, owner, args.year) != tiers:
            raise SystemExit("Post-commit verification failed.")
    print("Exact private administrator import verified:", args.year,
          {name: len(items) for name, items in tiers.items()}, "SHA-256", hashlib.sha256(raw).hexdigest())


def owner_code(args):
    output = Path(args.setup_file)
    if output.exists():
        raise SystemExit("Setup file already exists.")
    output.parent.mkdir(parents=True, exist_ok=True)
    slug = username(args.username)
    token = secrets.token_urlsafe(48)
    with connect(dsn()) as conn:
        row = conn.execute("""UPDATE users SET activation_hash=%s,activation_expiry=now()+interval '7 days'
                               WHERE username=%s AND is_admin AND NOT disabled RETURNING id""",
                           (digest(token), slug)).fetchone()
        if not row:
            raise SystemExit("No matching owner account.")
        with output.open("x", encoding="utf-8") as file:
            file.write("Username: " + slug + "\nOne-time code: " + token + "\nUse the private /activate page.\n")


def child_env(url):
    mapping = {"host": "PGHOST", "port": "PGPORT", "user": "PGUSER", "password": "PGPASSWORD",
               "dbname": "PGDATABASE", "sslmode": "PGSSLMODE", "channel_binding": "PGCHANNELBINDING",
               "sslrootcert": "PGSSLROOTCERT"}
    env = {name: value for name, value in os.environ.items() if name not in mapping.values()}
    for key, value in conninfo_to_dict(url).items():
        if key in mapping:
            env[mapping[key]] = str(value)
    env["LC_ALL"] = "C"
    return env


def bin_path(name):
    root = os.getenv("PG_BIN")
    suffix = ".exe" if os.name == "nt" else ""
    return str(Path(root, name + suffix)) if root else name


def pg(name, args, *, url=None, data=None):
    result = subprocess.run([bin_path(name), *args], input=data, capture_output=True,
                            env=child_env(url) if url else None, check=False)
    if result.returncode != 0:
        # Do not echo a connection string or raw database diagnostic.
        raise SystemExit(f"{name} failed with status {result.returncode}.")
    return result.stdout


def cipher():
    key = os.getenv("GTL_BACKUP_KEY")
    if not key:
        raise SystemExit("Configure a separate GTL_BACKUP_KEY first.")
    return Fernet(key.encode())


def backup(args):
    folder = Path(args.directory)
    folder.mkdir(parents=True, exist_ok=True)
    database = dsn()
    encryption = cipher()
    dump = pg("pg_dump", ["-w", "-Fc", "--no-owner", "--no-privileges"], url=database)
    pg("pg_restore", ["-l"], data=dump)
    encrypted = encryption.encrypt(dump)
    if encryption.decrypt(encrypted) != dump:
        raise SystemExit("Encrypted backup did not verify.")
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    path = folder / ("GameTierList_" + stamp + ".pgdump.enc")
    with path.open("xb") as file:
        file.write(encrypted)
        file.flush()
        os.fsync(file.fileno())
    if encryption.decrypt(path.read_bytes()) != dump:
        raise SystemExit("The written backup did not verify.")
    with connect(database) as conn:
        conn.execute("""INSERT INTO settings(key,value) VALUES('last_disaster_backup',to_jsonb(now()))
                        ON CONFLICT(key) DO UPDATE SET value=excluded.value""")
    print("Verified encrypted backup:", path)


def restore(args):
    target = os.getenv("GTL_RESTORE_DATABASE_URL")
    if not target:
        raise SystemExit("Set GTL_RESTORE_DATABASE_URL to a separate empty database.")
    source = conninfo_to_dict(dsn())
    target_parts = conninfo_to_dict(target)
    if (source.get("host"), source.get("port"), source.get("dbname")) == (
            target_parts.get("host"), target_parts.get("port"), target_parts.get("dbname")):
        raise SystemExit("Restore target is the source database.")
    with connect(target) as conn:
        found = conn.execute("""SELECT count(*) AS count FROM pg_tables WHERE schemaname
                             NOT IN ('pg_catalog','information_schema')""").fetchone()["count"]
        if found:
            raise SystemExit("Restore target is not empty.")
    dump = cipher().decrypt(Path(args.archive).read_bytes())
    pg("pg_restore", ["-w", "-1", "--exit-on-error", "--no-owner", "--no-privileges", "--dbname",
                      target_parts["dbname"]], url=target, data=dump)
    print("Encrypted archive restored to the separate test database.")


def main():
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("migrate")
    init = commands.add_parser("import-owner")
    init.add_argument("archive")
    init.add_argument("--username", required=True)
    init.add_argument("--nickname", default="")
    init.add_argument("--year", type=int, required=True)
    init.add_argument("--setup-file", required=True)
    reset = commands.add_parser("owner-code")
    reset.add_argument("--username", required=True)
    reset.add_argument("--setup-file", required=True)
    save = commands.add_parser("backup")
    save.add_argument("--directory", default=str(ROOT / "backups"))
    recover = commands.add_parser("restore")
    recover.add_argument("archive")
    args = parser.parse_args()
    if args.command == "migrate":
        migrate(dsn())
        print("Database schema is up to date.")
    else:
        {"import-owner":owner_import,"owner-code":owner_code,"backup":backup,"restore":restore}[args.command](args)


if __name__ == "__main__":
    main()
