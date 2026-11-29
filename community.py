import hashlib
import hmac
import os
import re
import secrets
from datetime import date, timedelta
from time import time
from uuid import uuid4

from flask import Blueprint, Response, abort, current_app, g, jsonify, redirect, render_template, request, session, url_for
from werkzeug.security import check_password_hash, generate_password_hash

from community_db import add_asset, connect, empty, save_board, short, uuid, SHA256

routes = Blueprint("community", __name__)
USERNAME = re.compile(r"[a-z0-9_.-]{3,32}\Z")
YEAR = re.compile(r"(?:19|20|21)[0-9]{2}\Z")
VISIBILITY_NOTICE = "你可以自主决定是否向其他成员展示自己的排行榜。隐藏的榜单不会向其他普通用户展示，但平台管理员仍可出于数据管理、维护和备份目的访问。"


def configured(app):
    url = os.environ.get("DATABASE_URL", "")
    app.config["COMMUNITY_ENABLED"] = bool(url)
    app.config["DATABASE_URL"] = url
    if not url:
        if os.getenv("VERCEL_ENV") == "production":
            raise RuntimeError("Production requires DATABASE_URL.")
        return
    secret = os.environ.get("SESSION_SECRET", "")
    if len(secret) < 32:
        raise RuntimeError("Set a unique SESSION_SECRET of at least 32 characters.")
    app.secret_key = secret
    app.config.update(
        SESSION_COOKIE_NAME="gtl_session",
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SECURE=bool(os.getenv("VERCEL") or os.getenv("GTL_SECURE_COOKIE")),
        SESSION_COOKIE_SAMESITE="Lax",
        PERMANENT_SESSION_LIFETIME=timedelta(days=30),
        MAX_CONTENT_LENGTH=4 * 1024 * 1024,
    )
    app.register_blueprint(routes)


def db():
    return connect(current_app.config["DATABASE_URL"])


def csrf():
    if not session.get("csrf"):
        session["csrf"] = secrets.token_urlsafe(32)
    return session["csrf"]


def setting(conn, key, default):
    row = conn.execute("SELECT value FROM settings WHERE key=%s", (key,)).fetchone()
    return row["value"] if row else default


def throttle(bucket, limit, seconds=60):
    now = int(time())
    slot = now // seconds * seconds
    with db() as conn:
        row = conn.execute("""INSERT INTO throttle(bucket,slot,hits) VALUES(%s,%s,1)
            ON CONFLICT(bucket,slot) DO UPDATE SET hits=throttle.hits+1 RETURNING hits""",
                           (bucket, slot)).fetchone()
        if secrets.randbelow(200) == 0:
            conn.execute("DELETE FROM throttle WHERE slot<%s", (now - 7200,))
    return row["hits"] <= limit


def remote_bucket():
    if os.getenv("VERCEL"):
        address = request.headers.get("X-Vercel-Forwarded-For", request.remote_addr or "").split(",")[0]
    else:
        address = request.remote_addr or ""
    return hashlib.sha256(address.encode()).hexdigest()


def use_community(app):
    configured(app)
    if not app.config["COMMUNITY_ENABLED"]:
        return

    @app.before_request
    def load_member():
        g.member = None
        if request.endpoint == "static":
            return
        if session.get("uid"):
            with db() as conn:
                row = conn.execute("""SELECT id,username,nickname,is_admin,is_public,disabled,session_version
                    FROM users WHERE id=%s""", (session["uid"],)).fetchone()
            if row and not row["disabled"] and row["session_version"] == session.get("sv"):
                g.member = row
            else:
                session.clear()
        if request.method in {"POST", "PUT", "PATCH", "DELETE"}:
            incoming = request.headers.get("X-CSRF-Token") if request.is_json else request.form.get("csrf")
            if not incoming or not incoming.isascii() or not hmac.compare_digest(session.get("csrf", ""), incoming):
                return jsonify(error="页面验证已过期，请重新登录或刷新。"), 403

    @app.after_request
    def cache_policy(response):
        response.headers["X-Robots-Tag"] = "noindex, nofollow"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["X-Frame-Options"] = "DENY"
        if request.endpoint != "static":
            response.headers["Cache-Control"] = "private, no-store"
        return response


def member(admin=False):
    if not g.member:
        abort(401)
    if admin and not g.member["is_admin"]:
        abort(403)
    return g.member


def start_session(account):
    session.clear()
    session["uid"] = str(account["id"])
    session["sv"] = account["session_version"]
    session.permanent = True
    csrf()


def username(value):
    slug = str(value or "").strip().lower()
    if not USERNAME.fullmatch(slug):
        raise ValueError("用户名须为 3–32 位英文字母、数字、点、下划线或连字符。")
    return slug


def checked_password(value, confirmation):
    if not isinstance(value, str) or not 12 <= len(value) <= 128:
        raise ValueError("密码须为 12–128 个字符。")
    if value != confirmation:
        raise ValueError("两次密码输入不一致。")
    return generate_password_hash(value, method="scrypt")


def auth_view(kind, message=None, status=200):
    return render_template("auth.html", kind=kind, csrf_token=csrf(), message=message,
                           privacy_notice=VISIBILITY_NOTICE), status


@routes.route("/login", methods=["GET", "POST"])
def login():
    if request.method == "GET":
        return auth_view("login")
    if not throttle("login:" + remote_bucket(), 15, 600):
        return auth_view("login", "尝试次数过多，请稍后再试。", 429)
    slug = request.form.get("username", "").strip().lower()
    password = request.form.get("password", "")
    with db() as conn:
        row = conn.execute("SELECT id,password_hash,disabled,session_version FROM users WHERE username=%s", (slug,)).fetchone()
    if not row or row["disabled"] or not row["password_hash"] or len(password) > 128 or not check_password_hash(row["password_hash"], password):
        return auth_view("login", "用户名或密码不正确。", 401)
    start_session(row)
    return redirect(url_for("index"), code=303)


@routes.route("/register", methods=["GET", "POST"])
def register():
    if request.method == "GET":
        return auth_view("register")
    if not throttle("signup:" + remote_bucket(), 10, 3600):
        return auth_view("register", "注册请求过多，请稍后再试。", 429)
    try:
        slug = username(request.form.get("username"))
        nickname = request.form.get("nickname", "").strip() or slug
        if not short(nickname, 60, True):
            raise ValueError("昵称长度须为 1–60 个字符。")
        password = checked_password(request.form.get("password"), request.form.get("confirm"))
    except ValueError as error:
        return auth_view("register", str(error), 400)
    with db() as conn:
        if not setting(conn, "registration_open", True):
            return auth_view("register", "注册暂未开放。", 403)
        row = conn.execute("""INSERT INTO users(id,username,nickname,password_hash) VALUES(%s,%s,%s,%s)
             ON CONFLICT DO NOTHING RETURNING id,session_version""", (uuid4(), slug, nickname, password)).fetchone()
    if not row:
        return auth_view("register", "这个用户名已被使用。", 409)
    start_session(row)
    return redirect(url_for("index"), code=303)


@routes.route("/activate", methods=["GET", "POST"])
def activate():
    if request.method == "GET":
        return auth_view("activate")
    if not throttle("activation:" + remote_bucket(), 12, 600):
        return auth_view("activate", "尝试次数过多，请稍后再试。", 429)
    try:
        slug = username(request.form.get("username"))
        token = request.form.get("token", "")
        if len(token) < 32 or len(token) > 128:
            raise ValueError("设置码无效。")
        password = checked_password(request.form.get("password"), request.form.get("confirm"))
    except ValueError as error:
        return auth_view("activate", str(error), 400)
    digest = hashlib.sha256(token.encode()).hexdigest()
    with db() as conn:
        row = conn.execute("""UPDATE users SET password_hash=%s, activation_hash=NULL, activation_expiry=NULL,
                             session_version=session_version+1 WHERE username=%s AND activation_hash=%s
                             AND activation_expiry>now() AND NOT disabled RETURNING id,session_version""",
                           (password, slug, digest)).fetchone()
    if not row:
        return auth_view("activate", "设置码无效或已过期。", 400)
    start_session(row)
    return redirect(url_for("index"), code=303)


@routes.post("/logout")
def logout():
    session.clear()
    return redirect(url_for("community.login"), code=303)


def json_body():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        raise ValueError("请求格式无效。")
    return data


def require_year(value):
    if not YEAR.fullmatch(value):
        abort(404)
    return int(value)


def show_tiers(tiers, owner):
    for cards in tiers.values():
        for game in cards:
            cover = game["cover"]
            if cover.get("digest"):
                cover["assetUrl"] = url_for("community.cover_asset", owner=str(owner), digest=cover["digest"])
    return tiers


def board_payload(row, owner):
    return {"tiers": show_tiers(row["tiers"], owner), "revision": row["revision"], "title": row["title"],
            "published": row["published"]}


@routes.get("/api/boards")
def own_boards():
    user = member()
    with db() as conn:
        rows = conn.execute("""SELECT year,revision,title,published,tiers FROM boards
                               WHERE user_id=%s ORDER BY year DESC""", (user["id"],)).fetchall()
    return jsonify(boards={str(row["year"]): board_payload(row, user["id"]) for row in rows})


@routes.put("/api/boards/<year>")
def edit_board(year):
    user = member()
    value = require_year(year)
    try:
        body = json_body()
        revision = body.get("revision")
        title = body.get("title", "")
        published = body.get("published", False)
        change_id = uuid(body.get("changeId"))
        if type(revision) is not int or revision < 0 or not short(title, 100) or type(published) is not bool:
            raise ValueError("榜单版本、名称或发布状态无效。")
        with db() as conn:
            revision, conflict = save_board(conn, user["id"], value, revision, change_id, title.strip(),
                                            published, body.get("tiers"))
    except ValueError as error:
        return jsonify(error=str(error)), 400
    return (jsonify(error="另一台设备已更新该榜单。", revision=revision), 409) if conflict else jsonify(revision=revision)


@routes.post("/api/assets")
def upload_asset():
    user = member()
    if not throttle("cover:" + str(user["id"]), 100):
        return jsonify(error="封面上传请求过多，请稍候。"), 429
    try:
        with db() as conn:
            digest = add_asset(conn, user["id"], json_body().get("data"))
    except ValueError as error:
        return jsonify(error=str(error)), 400
    return jsonify(digest=digest, assetUrl=url_for("community.cover_asset", owner=str(user["id"]), digest=digest))


@routes.get("/api/cover/<uuid:owner>/<digest>")
def cover_asset(owner, digest):
    user = member()
    if not SHA256.fullmatch(digest):
        abort(404)
    with db() as conn:
        row = conn.execute("""SELECT a.media_type,a.content FROM cover_assets a JOIN users u ON u.id=a.user_id
            WHERE a.user_id=%s AND a.digest=%s AND
            (%s OR a.user_id=%s OR (u.is_public AND NOT u.disabled AND EXISTS (
                SELECT 1 FROM board_assets ba JOIN boards b ON b.user_id=ba.user_id AND b.year=ba.year
                WHERE ba.user_id=a.user_id AND ba.digest=a.digest AND b.published)))""",
                           (owner, digest, user["is_admin"], user["id"])).fetchone()
    if not row:
        abort(404)
    return Response(row["content"], mimetype=row["media_type"])


@routes.get("/community")
def directory():
    if not g.member:
        return redirect(url_for("community.login"))
    try:
        year = require_year(request.args.get("year", str(date.today().year)))
    except ValueError:
        abort(404)
    with db() as conn:
        rows = conn.execute("""SELECT u.id,u.nickname,b.year,b.title,
            (SELECT count(*) FROM jsonb_each(b.tiers) group_rows CROSS JOIN LATERAL jsonb_array_elements(group_rows.value)) AS total
            FROM users u JOIN boards b ON u.id=b.user_id
            WHERE u.is_public AND NOT u.disabled AND b.published AND b.year=%s ORDER BY u.nickname,u.id""",
                            (year,)).fetchall()
        years = conn.execute("""SELECT DISTINCT b.year FROM users u JOIN boards b ON u.id=b.user_id
                                WHERE u.is_public AND NOT u.disabled AND b.published ORDER BY b.year DESC""").fetchall()
    return render_template("community.html", boards=rows, years=years, year=year, csrf_token=csrf())


@routes.get("/member/<uuid:owner>/<year>")
def public_board(owner, year):
    user = member()
    value = require_year(year)
    with db() as conn:
        row = conn.execute("""SELECT b.*,u.nickname FROM boards b JOIN users u ON u.id=b.user_id
            WHERE b.user_id=%s AND b.year=%s AND (%s OR u.id=%s OR (u.is_public AND NOT u.disabled AND b.published))""",
                           (owner, value, user["is_admin"], user["id"])).fetchone()
    if not row:
        abort(404)
    return render_template("view.html", board=board_payload(row, owner), year=year, nickname=row["nickname"],
                           csrf_token=csrf())


@routes.route("/account", methods=["GET", "POST"])
def account():
    if not g.member:
        return redirect(url_for("community.login"))
    user = member()
    message = None
    if request.method == "POST":
        try:
            with db() as conn:
                if request.form.get("action") == "password":
                    if not throttle("password:" + str(user["id"]), 8, 600):
                        raise ValueError("尝试次数过多，请稍候。")
                    row = conn.execute("SELECT password_hash FROM users WHERE id=%s FOR UPDATE", (user["id"],)).fetchone()
                    current = request.form.get("current", "")
                    if len(current) > 128 or not check_password_hash(row["password_hash"], current):
                        raise ValueError("当前密码不正确。")
                    replacement = checked_password(request.form.get("password"), request.form.get("confirm"))
                    row = conn.execute("""UPDATE users SET password_hash=%s,session_version=session_version+1 WHERE id=%s
                                         RETURNING id,session_version""", (replacement, user["id"])).fetchone()
                    start_session(row)
                    message = "密码已更新，其他设备需要重新登录。"
                else:
                    nickname = request.form.get("nickname", "").strip() or user["username"]
                    if not short(nickname, 60, True):
                        raise ValueError("昵称长度须为 1–60 个字符。")
                    public = request.form.get("public") == "on"
                    conn.execute("UPDATE users SET nickname=%s,is_public=%s WHERE id=%s", (nickname, public, user["id"]))
                    user.update(nickname=nickname, is_public=public)
                    message = "账户设置已保存。"
        except ValueError as error:
            message = str(error)
    return render_template("account.html", user=user, notice=VISIBILITY_NOTICE, message=message, csrf_token=csrf())


@routes.get("/admin")
def admin():
    member(True)
    with db() as conn:
        accounts = conn.execute("""SELECT u.id,u.username,u.nickname,u.is_admin,u.is_public,u.disabled,
            coalesce(jsonb_agg(jsonb_build_object('year',b.year,'published',b.published) ORDER BY b.year DESC)
            FILTER (WHERE b.year IS NOT NULL),'[]'::jsonb) AS boards
            FROM users u LEFT JOIN boards b ON u.id=b.user_id GROUP BY u.id ORDER BY u.created_at""").fetchall()
        registration_open = setting(conn, "registration_open", True)
        backup_time = setting(conn, "last_readable_backup", None)
        disaster_backup = setting(conn, "last_disaster_backup", None)
    return render_template("admin.html", accounts=accounts, registration_open=registration_open,
                           backup_time=backup_time, disaster_backup=disaster_backup, csrf_token=csrf())


@routes.post("/admin/user/<uuid:owner>")
def admin_user(owner):
    member(True)
    action = request.form.get("action")
    with db() as conn:
        target = conn.execute("SELECT username,is_admin,disabled FROM users WHERE id=%s FOR UPDATE", (owner,)).fetchone()
        if not target or target["is_admin"]:
            abort(404)
        if action == "toggle":
            conn.execute("UPDATE users SET disabled=NOT disabled,session_version=session_version+1 WHERE id=%s", (owner,))
        elif action == "reset":
            token = secrets.token_urlsafe(32)
            conn.execute("""UPDATE users SET activation_hash=%s,activation_expiry=now()+interval '1 day'
                            WHERE id=%s""", (hashlib.sha256(token.encode()).hexdigest(), owner))
        else:
            abort(400)
    if action == "reset":
        return render_template("reset.html", username=target["username"], token=token, csrf_token=csrf())
    return redirect(url_for("community.admin"), code=303)


@routes.post("/admin/settings")
def admin_settings():
    member(True)
    with db() as conn:
        conn.execute("""INSERT INTO settings(key,value) VALUES('registration_open',to_jsonb(%s::boolean))
            ON CONFLICT(key) DO UPDATE SET value=excluded.value""", (request.form.get("registration") == "on",))
    return redirect(url_for("community.admin"), code=303)


@routes.get("/api/admin/archive")
def admin_manifest():
    member(True)
    with db() as conn:
        users = conn.execute("""SELECT id,username,nickname,is_admin,is_public,disabled,created_at FROM users
                                ORDER BY created_at,id""").fetchall()
        rows = conn.execute("SELECT user_id,year FROM boards ORDER BY user_id,year").fetchall()
    return jsonify(version=1, users=users, boards=rows)


@routes.get("/api/admin/archive/<uuid:owner>/<year>")
def admin_board(owner, year):
    member(True)
    with db() as conn:
        row = conn.execute("""SELECT user_id,year,revision,title,published,tiers,created_at,updated_at
                              FROM boards WHERE user_id=%s AND year=%s""", (owner, require_year(year))).fetchone()
    if not row:
        abort(404)
    row["tiers"] = show_tiers(row["tiers"], owner)
    return jsonify(row)


@routes.post("/api/admin/archive/completed")
def admin_finished():
    member(True)
    with db() as conn:
        conn.execute("""INSERT INTO settings(key,value) VALUES('last_readable_backup',to_jsonb(now()))
                        ON CONFLICT(key) DO UPDATE SET value=excluded.value""")
    return jsonify(ok=True)
