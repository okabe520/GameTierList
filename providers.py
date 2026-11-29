"""Search the providers independently. Provider errors stay source-specific."""
import concurrent.futures
import logging
import os
import unicodedata
from functools import lru_cache
from datetime import datetime, timezone
from time import monotonic
from urllib.parse import quote, urlsplit

import requests

STEAM_HOSTS = {
    "shared.akamai.steamstatic.com", "steamcdn-a.akamaihd.net",
    "shared.fastly.steamstatic.com", "cdn.akamai.steamstatic.com",
    "cdn.fastly.steamstatic.com", "shared.steamstatic.com",
}
IMAGE_HOSTS = STEAM_HOSTS | {"cdn.steamgriddb.com", "cdn2.steamgriddb.com", "lain.bgm.tv", "t.vndb.org"}
USER_AGENT = "okabe520/GameTierList (https://github.com/okabe520/GameTierList)"
HEADERS = {"User-Agent": USER_AGENT, "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8"}
TIMEOUT = (2, 3)
# Shared bound so repeated queries cannot create unbounded worker pools.
POOL = concurrent.futures.ThreadPoolExecutor(max_workers=12)
GRID_POOL = concurrent.futures.ThreadPoolExecutor(max_workers=8)
LOGGER = logging.getLogger(__name__)
QUERY_ALIASES = {
    "bg3": ("Baldur's Gate 3", "博德之门3"),
    "er": ("Elden Ring", "艾尔登法环"),
    "ff7r": ("Final Fantasy VII Remake", "最终幻想7 重制版"),
    "gta5": ("Grand Theft Auto V", "侠盗猎车手5"),
    "p5r": ("Persona 5 Royal", "女神异闻录5 皇家版"),
}


def image_target(url):
    parts = urlsplit(url)
    if (parts.scheme != "https" or parts.hostname not in IMAGE_HOSTS
            or parts.username is not None or parts.password is not None
            or parts.port not in (None, 443)
            or (parts.hostname == "t.vndb.org" and not parts.path.startswith("/cv/"))):
        raise ValueError("Image URL is outside the allowed providers")
    return parts


def text_key(text):
    return unicodedata.normalize("NFKC", text).strip().casefold()


def candidates(query, records, names):
    key = text_key(query)
    return sorted(records, key=lambda row: not any(
        text_key(name) == key for name in names(row) if isinstance(name, str)
    ))


def get_json(method, url, *, timeout=TIMEOUT, **kwargs):
    response = requests.request(method, url, timeout=timeout, allow_redirects=False, **kwargs)
    response.raise_for_status()
    return response.json()


def result(source, identity, name, url, *, alias="", detail="", cover_id="", fallback_url=""):
    image_target(url)
    if fallback_url:
        image_target(fallback_url)
    return {
        "source": source, "sourceId": str(identity), "name": str(name)[:200], "url": url,
        "alias": str(alias)[:200], "detail": str(detail)[:100], "coverId": str(cover_id),
        "fallbackUrl": fallback_url,
    }


def steam(query):
    data = get_json(
        "GET", "https://store.steampowered.com/api/storesearch/",
        params={"term": query, "l": "schinese", "cc": os.getenv("STEAM_COUNTRY", "CN")},
        headers=HEADERS,
    )
    results = []
    for item in candidates(query, data.get("items", []), lambda row: [row.get("name")])[:6]:
        app_id = int(item["id"])
        root = f"https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/{app_id}"
        fallback = item.get("tiny_image") or f"{root}/header.jpg"
        try:
            image_target(fallback)
        except ValueError:
            fallback = f"{root}/header.jpg"
        results.append(result("steam", app_id, item["name"], f"{root}/library_600x900.jpg",
                              detail=f"App {app_id}", fallback_url=fallback))
    return results


def bangumi(query):
    try:
        data = get_json(
            "POST", "https://api.bgm.tv/v0/search/subjects", params={"limit": 12},
            json={"keyword": query, "filter": {"type": [4]}}, headers=HEADERS,
        )
        records = data.get("data", [])
    except requests.RequestException as error:
        gateway_error = (isinstance(error, requests.HTTPError) and error.response is not None
                         and 500 <= error.response.status_code < 600)
        if not gateway_error and not isinstance(error, (requests.Timeout, requests.ConnectionError)):
            raise
        data = get_json(
            "GET", "https://api.bgm.tv/search/subject/" + quote(query, safe=""),
            params={"type": 4, "responseGroup": "medium", "max_results": 12},
            headers=HEADERS, timeout=(1, 1.5),
        )
        records = [] if data.get("code") == 404 else data["list"]
    results = []
    for item in candidates(query, records,
                           lambda row: [row.get("name"), row.get("name_cn")]):
        images = item.get("images") or {}
        url = images.get("large") or images.get("common")
        if not url:
            continue
        original, chinese = item.get("name") or "", item.get("name_cn") or ""
        try:
            results.append(result(
                "bangumi", item["id"], chinese or original, url.replace("http://", "https://", 1),
                alias=original if chinese and chinese != original else "",
                detail=item.get("date") or item.get("air_date") or f"条目 {item['id']}",
            ))
        except ValueError:
            continue
        if len(results) == 6:
            break
    return results


def vndb(query):
    data = get_json(
        "POST", "https://api.vndb.org/kana/vn", headers=HEADERS,
        json={
            "filters": ["search", "=", query], "sort": "searchrank", "results": 12,
            "fields": ("title,alttitle,titles.lang,titles.title,released,"
                       "image.id,image.url,image.sexual,image.violence"),
        },
    )
    games = []
    for item in data.get("results", []):
        image = item.get("image") or {}
        url = image.get("url")
        if not url or image.get("sexual", 2) > 1 or image.get("violence", 2) > 1:
            continue
        localized = {entry["lang"]: entry["title"] for entry in item.get("titles", [])}
        name = localized.get("zh-Hans") or localized.get("zh-Hant") or item["title"]
        alias = localized.get("ja") or item.get("alttitle") or item["title"]
        detail = " · ".join(part for part in (item.get("released"), item["id"]) if part)
        try:
            games.append(result("vndb", item["id"], name, url, alias=alias if alias != name else "",
                                detail=detail, cover_id=image.get("id", "")))
        except ValueError:
            continue
        if len(games) == 6:
            break
    return games


def sgdb_grids(game, headers):
    game_id = int(game["id"])
    data = get_json("GET", f"https://www.steamgriddb.com/api/v2/grids/game/{game_id}",
                    params={"dimensions": "600x900", "types": "static"}, headers=headers)
    if not data.get("success"):
        raise ValueError("SteamGridDB rejected the grid request")
    results = []
    timestamp = game.get("release_date")
    detail = f"Game {game_id}"
    if timestamp:
        detail = f"{datetime.fromtimestamp(timestamp, timezone.utc).year} · {detail}"
    for grid in data.get("data", []):
        try:
            results.append(result("sgdb", game_id, game["name"], grid["url"],
                                  detail=detail, cover_id=grid["id"]))
        except ValueError:
            continue
        if len(results) == 3:
            break
    return results


def steamgriddb(query, deadline):
    headers = {"Authorization": f"Bearer {os.environ['SGDB_API_KEY'].strip()}", "User-Agent": USER_AGENT}
    data = get_json("GET", f"https://www.steamgriddb.com/api/v2/search/autocomplete/{quote(query, safe='')}",
                    headers=headers)
    if not data.get("success"):
        raise ValueError("SteamGridDB rejected the search")

    games = candidates(query, data.get("data", []), lambda row: [row.get("name")])[:3]
    jobs = [GRID_POOL.submit(sgdb_grids, game, headers) for game in games]
    _, pending = concurrent.futures.wait(jobs, timeout=max(0, deadline - monotonic()))
    results = []
    incomplete = bool(pending)
    for job in jobs:
        if job in pending:
            job.cancel()
            continue
        try:
            results.extend(job.result())
        except requests.HTTPError as exc:
            if exc.response is None or exc.response.status_code != 404:
                incomplete = True
        except (requests.RequestException, ValueError, KeyError, TypeError):
            incomplete = True
    if incomplete:
        return {"state": "partial" if results else "unavailable", "results": results}
    return results

def search(query):
    western, chinese = QUERY_ALIASES.get(text_key(query), (query, query))
    return search_cached(western, chinese, int(monotonic()) // 180)

@lru_cache(maxsize=512)
def source_results(source, query, cache_window):
    if source == "sgdb":
        return steamgriddb(query, monotonic() + 6.25)
    return {"steam": steam, "bangumi": bangumi, "vndb": vndb}[source](query)


def search_cached(query, bangumi_query, cache_window):
    deadline = monotonic() + 6.5
    configured = bool(os.getenv("SGDB_API_KEY", "").strip())
    jobs = {
        "steam": POOL.submit(source_results, "steam", query, cache_window),
        "bangumi": POOL.submit(source_results, "bangumi", bangumi_query, cache_window),
        "vndb": POOL.submit(source_results, "vndb", query, cache_window),
    }
    if configured:
        jobs["sgdb"] = POOL.submit(source_results, "sgdb", query, cache_window)
    _, pending = concurrent.futures.wait(jobs.values(), timeout=max(0, deadline - monotonic()))
    output = {"sgdb": {"state": "unconfigured", "results": []}} if not configured else {}
    for source, task in jobs.items():
        try:
            if task in pending:
                task.cancel()
                output[source] = {"state": "timeout", "results": []}
            else:
                found = task.result()
                output[source] = found if isinstance(found, dict) else {
                    "state": "ok" if found else "empty", "results": found,
                }
        except requests.Timeout:
            output[source] = {"state": "timeout", "results": []}
        except requests.HTTPError as exc:
            status = exc.response.status_code if exc.response is not None else 0
            state = "unauthorized" if source == "sgdb" and status in (401, 403) else "unavailable"
            output[source] = {"state": state, "results": []}
        except (requests.RequestException, ValueError, KeyError, TypeError, AttributeError):
            LOGGER.warning("%s search failed", source)
            output[source] = {"state": "unavailable", "results": []}
    return {"sources": output}
