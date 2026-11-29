import os

import requests
from dotenv import load_dotenv
from flask import Flask, Response, g, jsonify, redirect, render_template, request, url_for

from community import csrf, member, throttle, use_community
from providers import HEADERS, STEAM_HOSTS, image_target, search

load_dotenv()
app = Flask(__name__)
use_community(app)

IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"}
MAX_IMAGE_BYTES = 8 * 1024 * 1024


@app.get("/")
def index():
    if app.config["COMMUNITY_ENABLED"]:
        if not g.member:
            return redirect(url_for("community.login"))
        return render_template("index.html", cloud={"id":str(g.member["id"]), "nickname": g.member["nickname"],
                              "public":g.member["is_public"], "csrf":csrf()}, csrf_token=csrf())
    return render_template("index.html", cloud=None)


@app.get("/search")
def search_game():
    if app.config["COMMUNITY_ENABLED"]:
        account = member()
        if not throttle("search:" + str(account["id"]), 20):
            return jsonify(error="搜索次数过多，请稍候。"), 429
    query = request.args.get("q", "").strip()
    if not query or len(query) > 100:
        return jsonify(error="请输入 1–100 个字符的游戏名称。"), 400
    return jsonify(search(query))


def fetch_image(url):
    with requests.get(url, headers=HEADERS, stream=True, timeout=(3, 5),
                      allow_redirects=False) as upstream:
        if upstream.status_code != 200:
            return "Image unavailable", 404
        media_type = upstream.headers.get("Content-Type", "").split(";", 1)[0].lower().strip()
        if media_type not in IMAGE_TYPES:
            return "Unsupported image type", 415
        payload = bytearray()
        for chunk in upstream.iter_content(64 * 1024):
            if len(payload) + len(chunk) > MAX_IMAGE_BYTES:
                return "Image too large", 413
            payload.extend(chunk)
        return Response(bytes(payload), mimetype=media_type, headers={
            "X-Content-Type-Options": "nosniff", "Cache-Control": "public, max-age=86400",
        })


@app.get("/proxy_image")
def proxy_image():
    if app.config["COMMUNITY_ENABLED"]:
        member()
    url = request.args.get("url", "")
    if not url or len(url) > 2048:
        return "Invalid image URL", 400
    try:
        target = image_target(url)
    except ValueError:
        return "Image URL not allowed", 403
    try:
        response = fetch_image(url)
        filename = target.path.rsplit("/", 1)[-1]
        if (isinstance(response, tuple) and response[1] == 404
                and target.hostname in STEAM_HOSTS
                and filename in ("library_600x900_2x.jpg", "library_600x900.jpg")):
            fallback = target._replace(path=target.path.rsplit("/", 1)[0] + "/header.jpg")
            return fetch_image(fallback.geturl())
        return response
    except requests.RequestException:
        return "Image provider unavailable", 502


if __name__ == "__main__":
    debug = os.getenv("FLASK_DEBUG", "False").lower() == "true"
    app.run(debug=debug, host="127.0.0.1", port=int(os.getenv("PORT", "5000")))
