import json
import os
import unittest
from unittest.mock import patch

import requests

import providers
from app import app


def http_error(code):
    response = requests.Response()
    response.status_code = code
    return requests.HTTPError(response=response)


class ProviderTests(unittest.TestCase):
    def setUp(self):
        providers.source_results.cache_clear()
    def test_timeout_preserves_other_providers(self):
        match = {"source": "bangumi", "name": "Fictional"}
        with (patch.dict(os.environ, {"SGDB_API_KEY": ""}),
              patch.object(providers, "steam", side_effect=requests.Timeout),
              patch.object(providers, "bangumi", return_value=[match]),
              patch.object(providers, "vndb", side_effect=http_error(429))):
            response = app.test_client().get("/search", query_string={"q": "月港列车"})
        sources = response.json["sources"]
        self.assertEqual(response.status_code, 200)
        self.assertEqual(sources["steam"]["state"], "timeout")
        self.assertEqual(sources["bangumi"], {"state": "ok", "results": [match]})
        self.assertEqual(sources["sgdb"]["state"], "unconfigured")
        self.assertEqual(sources["vndb"]["state"], "unavailable")

    def test_sgdb_auth_is_reported_without_exposing_configuration(self):
        with (patch.dict(os.environ, {"SGDB_API_KEY": "synthetic-test-value"}),
              patch.object(providers, "steam", return_value=[]),
              patch.object(providers, "bangumi", return_value=[]),
              patch.object(providers, "steamgriddb", side_effect=http_error(401)),
              patch.object(providers, "vndb", return_value=[])):
            response = app.test_client().get("/search?q=fiction")
        self.assertEqual(response.json["sources"]["sgdb"]["state"], "unauthorized")
        self.assertNotIn("synthetic-test-value", json.dumps(response.json))

    def test_bangumi_game_filter_stable_id_translation_and_order(self):
        def subject(id_, original, chinese):
            return {"id": id_, "name": original, "name_cn": chinese, "date": "2025-01-02",
                    "images": {"large": f"https://lain.bgm.tv/pic/cover/{id_}.jpg"}}
        with patch.object(providers, "get_json", return_value={"data": [
            subject(1, "月港列車 続編", "续作"), subject(2, "月港列車", "月港列车"),
        ]}) as request:
            games = providers.bangumi("月港列車")
        self.assertEqual([game["sourceId"] for game in games], ["2", "1"])
        self.assertEqual(games[0]["alias"], "月港列車")
        self.assertEqual(request.call_args.kwargs["json"]["filter"], {"type": [4]})

    def test_bangumi_uses_legacy_search_after_timeout_or_gateway_error(self):
        legacy = {"list": [{"id": 13, "name": "CLANNAD", "type": 4, "air_date": "2004-04-28",
                            "images": {"large": "http://lain.bgm.tv/pic/cover/13.jpg"}}]}
        for failure in (requests.Timeout(), http_error(502)):
            with self.subTest(failure=type(failure).__name__):
                with patch.object(providers, "get_json", side_effect=[failure, legacy]) as request:
                    games = providers.bangumi("CLANNAD")
                self.assertEqual(games[0]["sourceId"], "13")
                self.assertEqual(games[0]["detail"], "2004-04-28")
                self.assertEqual(games[0]["url"], "https://lain.bgm.tv/pic/cover/13.jpg")
                self.assertEqual(request.call_args.args,
                                 ("GET", "https://api.bgm.tv/search/subject/CLANNAD"))
                self.assertEqual(request.call_args.kwargs["params"]["type"], 4)

    def test_bangumi_error_retries_without_repeating_healthy_sources(self):
        with (patch.dict(os.environ, {"SGDB_API_KEY": ""}),
              patch.object(providers, "steam", return_value=[]) as steam,
              patch.object(providers, "vndb", return_value=[]) as vndb,
              patch.object(providers, "bangumi", side_effect=[requests.Timeout(), []]) as bangumi):
            client = app.test_client()
            self.assertEqual(client.get("/search?q=fixture").json["sources"]["bangumi"]["state"], "timeout")
            self.assertEqual(client.get("/search?q=fixture").json["sources"]["bangumi"]["state"], "empty")
        self.assertEqual(bangumi.call_count, 2)
        steam.assert_called_once()
        vndb.assert_called_once()

    def test_vndb_uses_localized_titles_and_validated_cover_urls(self):
        def entry(id_, url, sexual=0):
            return {"id": id_, "title": "Amber Novel", "released": "2025-01-02",
                    "titles": [{"lang": "zh-Hans", "title": "琥珀小说"},
                               {"lang": "ja", "title": "琥珀ノベル"}],
                    "image": {"id": "cv29", "url": url, "sexual": sexual, "violence": 0}}
        with patch.object(providers, "get_json", return_value={"results": [
            entry("v2", "https://t.vndb.org/cv/29/29.jpg"),
            entry("v3", "https://t.vndb.org/cv/29/30.jpg", sexual=2),
            entry("v4", "https://t.vndb.org/sf/29/31.jpg"),
            entry("v5", "https://example.com/cover.jpg"),
        ]}) as request:
            games = providers.vndb("琥珀小说")
        self.assertEqual(request.call_args.kwargs["json"]["filters"], ["search", "=", "琥珀小说"])
        self.assertEqual([game["sourceId"] for game in games], ["v2"])
        self.assertEqual((games[0]["name"], games[0]["alias"], games[0]["coverId"]),
                         ("琥珀小说", "琥珀ノベル", "cv29"))

    def test_multiple_sgdb_games_keep_game_and_cover_ids_distinct(self):
        from time import monotonic
        games = {"success": True, "data": [{"id": 1, "name": "Fiction II"}, {"id": 2, "name": "Fiction"}]}
        grids = {"success": True, "data": [{"id": 20, "url": "https://cdn2.steamgriddb.com/grid/test.png"}]}
        with (patch.dict(os.environ, {"SGDB_API_KEY": "synthetic-test-value"}),
              patch.object(providers, "get_json", side_effect=[games, grids, grids])):
            results = providers.steamgriddb("Fiction", monotonic() + 5)
        self.assertEqual([item["sourceId"] for item in results], ["2", "1"])
        self.assertTrue(all(item["coverId"] == "20" for item in results))

    def test_common_aliases_are_expanded_by_source(self):
        with (patch.dict(os.environ, {"SGDB_API_KEY": ""}),
              patch.object(providers, "steam", return_value=[]) as steam,
              patch.object(providers, "bangumi", return_value=[]) as bangumi,
              patch.object(providers, "vndb", return_value=[])):
            app.test_client().get("/search?q=P5R")
        steam.assert_called_once_with("Persona 5 Royal")
        bangumi.assert_called_once_with("女神异闻录5 皇家版")

    def test_input_validation(self):
        client = app.test_client()
        self.assertEqual(client.get("/search").status_code, 400)
        self.assertEqual(client.get("/search", query_string={"q": "x" * 101}).status_code, 400)
        self.assertEqual(client.get("/proxy_image", query_string={"url": "https://example.com/cover.png"}).status_code, 403)


if __name__ == "__main__":
    unittest.main()
