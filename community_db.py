import base64
import binascii
import hashlib
import re
from pathlib import Path
from uuid import UUID

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

TIERS = ("tier-hang", "tier-top", "tier-upper", "tier-npc", "tier-trash")
SHA256 = re.compile(r"[0-9a-f]{64}\Z")
IMAGE_DATA = re.compile(r"data:(image/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)\Z")
SOURCES = {"steam", "bangumi", "sgdb", "vndb", "legacy", "upload"}


def connect(dsn):
    return psycopg.connect(dsn, row_factory=dict_row, connect_timeout=7, prepare_threshold=None)


def migrate(dsn):
    with connect(dsn) as conn:
        conn.execute("SELECT pg_advisory_xact_lock(484803178)")
        for file in sorted((Path(__file__).parent / "migrations").glob("*.sql")):
            conn.execute(file.read_text(encoding="utf-8"), prepare=False)


def empty():
    return {tier: [] for tier in TIERS}


def uuid(value):
    if not isinstance(value, str):
        raise ValueError("无效的记录编号。")
    return UUID(value)


def validate_tiers(tiers):
    if not isinstance(tiers, dict) or set(tiers) != set(TIERS):
        raise ValueError("等级格式无效。")
    seen = set()
    for name in TIERS:
        if not isinstance(tiers[name], list):
            raise ValueError("等级内容无效。")
        for game in tiers[name]:
            if not isinstance(game, dict) or not short(game.get("id"), 100, True) or not short(game.get("name"), 200, True):
                raise ValueError("游戏记录无效。")
            if game["id"] in seen:
                raise ValueError("档内记录编号重复。")
            seen.add(game["id"])
            identities = game.get("identities")
            if not isinstance(identities, list) or len(identities) > 30 or any(
                not isinstance(key, dict) or key.get("source") not in SOURCES
                or not short(key.get("id"), 150, True) for key in identities
            ):
                raise ValueError("游戏身份信息无效。")
            cover = game.get("cover")
            if not isinstance(cover, dict) or cover.get("source") not in SOURCES or not short(cover.get("id"), 150):
                raise ValueError("封面来源无效。")
            for field in ("url", "fallback"):
                if not short(cover.get(field), 2048):
                    raise ValueError("封面地址无效。")
                if cover[field] and not cover[field].startswith(("https://", "http://")):
                    raise ValueError("封面地址无效。")
            if cover.get("digest") is not None and (not isinstance(cover["digest"], str) or not SHA256.fullmatch(cover["digest"])):
                raise ValueError("封面标识无效。")
            if not (cover["url"] or cover.get("data") or cover.get("digest")):
                raise ValueError("缺少封面。")
    if len(seen) > 1000:
        raise ValueError("单个榜单最多 1,000 款游戏。")


def short(value, maximum, required=False):
    return isinstance(value, str) and len(value) <= maximum and (bool(value.strip()) or not required)


def add_asset(conn, owner, data):
    if not isinstance(data, str) or len(data) > 384 * 1024:
        raise ValueError("封面太大。")
    match = IMAGE_DATA.fullmatch(data)
    if not match:
        raise ValueError("封面格式无效。")
    media, encoded = match.groups()
    try:
        content = base64.b64decode(encoded, validate=True)
    except binascii.Error as error:
        raise ValueError("封面数据无效。") from error
    media_matches = (
        media == "image/png" and content.startswith(b"\x89PNG\r\n\x1a\n")
        or media == "image/jpeg" and content.startswith(b"\xff\xd8\xff")
        or media == "image/webp" and content.startswith(b"RIFF") and content[8:12] == b"WEBP"
    )
    if not media_matches:
        raise ValueError("封面数据无效。")
    digest = hashlib.sha256(content).hexdigest()
    conn.execute("""INSERT INTO cover_assets(user_id,digest,media_type,content) VALUES(%s,%s,%s,%s)
                    ON CONFLICT DO NOTHING""", (owner, digest, media, content))
    return digest


def normalize_tiers(conn, owner, tiers):
    validate_tiers(tiers)
    digests = set()
    for group in tiers.values():
        for game in group:
            cover = game["cover"]
            cover.pop("assetUrl", None)
            if cover.get("data"):
                cover["digest"] = add_asset(conn, owner, cover["data"])
            cover["data"] = ""
            if cover.get("digest"):
                digests.add(cover["digest"])
    if digests:
        owned = conn.execute("SELECT digest FROM cover_assets WHERE user_id=%s AND digest=ANY(%s)", (owner, list(digests))).fetchall()
        if len(owned) != len(digests):
            raise ValueError("部分封面尚未保存。")
    return sorted(digests)


def save_board(conn, owner, year, expected, change_id, title, published, tiers):
    conn.execute("SELECT id FROM users WHERE id=%s FOR UPDATE", (owner,)).fetchone()
    receipt = conn.execute("""SELECT revision FROM board_receipts WHERE user_id=%s
                              AND year=%s AND change_id=%s""", (owner, year, change_id)).fetchone()
    if receipt:
        return receipt["revision"], False
    existing = conn.execute("SELECT revision FROM boards WHERE user_id=%s AND year=%s", (owner, year)).fetchone()
    current = existing["revision"] if existing else 0
    if current != expected:
        return current, True
    digests = normalize_tiers(conn, owner, tiers)
    revision = current + 1
    conn.execute("""INSERT INTO boards(user_id,year,revision,title,published,tiers) VALUES(%s,%s,%s,%s,%s,%s)
                    ON CONFLICT(user_id,year) DO UPDATE SET revision=excluded.revision, title=excluded.title,
                    published=excluded.published, tiers=excluded.tiers, updated_at=now()""",
                 (owner, year, revision, title, published, Jsonb(tiers)))
    conn.execute("DELETE FROM board_assets WHERE user_id=%s AND year=%s", (owner, year))
    if digests:
        conn.execute("INSERT INTO board_assets(user_id,year,digest) SELECT %s,%s,unnest(%s::text[])",
                     (owner, year, digests))
    conn.execute("INSERT INTO board_receipts(user_id,year,change_id,revision) VALUES(%s,%s,%s,%s)",
                 (owner, year, change_id, revision))
    # A live retry never needs arbitrarily old receipts.
    conn.execute("DELETE FROM board_receipts WHERE user_id=%s AND year=%s AND revision<%s",
                 (owner, year, max(0, revision - 200)))
    return revision, False
