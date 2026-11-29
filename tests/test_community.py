import os
import re
import unittest
from uuid import uuid4

from flask import Flask, g, jsonify
from psycopg.conninfo import conninfo_to_dict
from werkzeug.security import generate_password_hash

from community import csrf, use_community
from community_db import connect, empty, migrate

TEST_URL = os.getenv("GTL_TEST_DATABASE_URL")


@unittest.skipUnless(TEST_URL, "Set GTL_TEST_DATABASE_URL to an isolated test PostgreSQL database.")
class CommunityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        parts = conninfo_to_dict(TEST_URL)
        if parts.get("host") != "127.0.0.1" or not parts.get("dbname", "").startswith("gametier_test_"):
            raise RuntimeError("Community tests require a dedicated loopback gametier_test database.")
        migrate(TEST_URL)
        from unittest.mock import patch
        config = patch.dict(os.environ, {"DATABASE_URL":TEST_URL,"SESSION_SECRET":"synthetic-tests-only-secret-value-42"})
        config.start()
        cls.addClassCleanup(config.stop)
        from pathlib import Path
        cls.app = Flask(__name__, template_folder=str(Path(__file__).resolve().parent.parent / "templates"))

        @cls.app.get("/")
        def index():
            return jsonify(user=g.member["username"] if g.member else None, csrf=csrf())

        use_community(cls.app)

    def setUp(self):
        with connect(TEST_URL) as conn:
            conn.execute("TRUNCATE users,boards,board_assets,board_receipts,cover_assets,throttle,settings CASCADE")
            self.admin_id = uuid4()
            conn.execute("""INSERT INTO users(id,username,nickname,password_hash,is_admin)
                            VALUES(%s,'test-admin','Admin',%s,true)""",
                         (self.admin_id, generate_password_hash("synthetic-admin-password")))
        self.a = self.app.test_client()
        self.b = self.app.test_client()
        self.admin = self.app.test_client()
        self.anonymous = self.app.test_client()
        self.signup(self.a, "fixture-alpha")
        self.signup(self.b, "fixture-beta")
        self.sign_in(self.admin, "test-admin", "synthetic-admin-password")

    def csrf(self, client):
        return client.get("/").json["csrf"]

    def signup(self, client, user):
        response = client.post("/register", data={"username":user,"password":"unit-test-only-pass",
            "confirm":"unit-test-only-pass","csrf":self.csrf(client)})
        self.assertEqual(response.status_code, 303)

    def sign_in(self, client, user, password="unit-test-only-pass"):
        response = client.post("/login",data={"username":user,"password":password,"csrf":self.csrf(client)})
        self.assertEqual(response.status_code,303)

    def save(self, client, revision=0, publish=False, order=("1","2"), year="2026", change=None):
        board = empty()
        board["tier-hang"] = [{"id":id_,"name":"Fiction "+id_,"identities":[],
            "cover":{"url":"https://lain.bgm.tv/test.png","fallback":"","id":"","source":"legacy","data":""}}
                            for id_ in order]
        return client.put("/api/boards/"+year, headers={"X-CSRF-Token":self.csrf(client)},
            json={"revision":revision,"changeId":str(change or uuid4()),"title":"Fictional ranking",
                  "published":publish,"tiers":board})

    def user(self, name):
        with connect(TEST_URL) as conn:
            return conn.execute("SELECT * FROM users WHERE username=%s",(name,)).fetchone()

    def test_independent_accounts_and_persistent_login(self):
        self.assertEqual(self.save(self.a).status_code,200)
        self.assertEqual(self.save(self.b,order=("3",)).status_code,200)
        self.assertEqual(self.save(self.a,year="2025").status_code,200)
        self.assertFalse(self.user("fixture-alpha")["is_admin"])
        self.assertTrue(self.user("fixture-alpha")["password_hash"].startswith("scrypt:"))
        fresh = self.app.test_client()
        self.sign_in(fresh,"fixture-alpha")
        snapshot = fresh.get("/api/boards").json["boards"]
        self.assertEqual(set(snapshot),{"2025","2026"})
        self.assertEqual([x["id"] for x in snapshot["2026"]["tiers"]["tier-hang"]],["1","2"])
        self.assertEqual(self.anonymous.get("/api/boards").status_code,401)

    def test_share_requires_user_public_and_published_year(self):
        owner = self.user("fixture-alpha")["id"]
        link="/member/"+str(owner)+"/2026"
        self.assertEqual(self.save(self.a,publish=True).status_code,200)
        self.assertEqual(self.b.get(link).status_code,404)
        self.assertEqual(self.anonymous.get(link).status_code,401)
        self.assertEqual(self.admin.get(link).status_code,200)
        self.a.post("/account",data={"csrf":self.csrf(self.a),"nickname":"Fixture Alpha","public":"on"})
        self.assertEqual(self.b.get(link).status_code,200)
        self.assertIn(b"Fixture Alpha",self.b.get("/community?year=2026").data)
        self.assertEqual(self.save(self.a,revision=1,publish=False).status_code,200)
        self.assertEqual(self.b.get(link).status_code,404)
        self.assertNotIn(b"Fixture Alpha",self.b.get("/community?year=2026").data)
        self.assertEqual(self.save(self.a,revision=2,publish=True).status_code,200)
        self.a.post("/account",data={"csrf":self.csrf(self.a),"nickname":"Fixture Alpha"})
        self.assertEqual(self.b.get(link).status_code,404)

    def test_idempotency_conflict_and_csrf(self):
        change=uuid4()
        self.assertEqual(self.save(self.a,change=change).json["revision"],1)
        self.assertEqual(self.save(self.a,revision=1,order=("2","1")).json["revision"],2)
        self.assertEqual(self.save(self.a,change=change).json["revision"],1)
        self.assertEqual(self.save(self.a,revision=1).status_code,409)
        self.assertEqual(self.a.put("/api/boards/2026",json={}).status_code,403)
        board=self.a.get("/api/boards").json["boards"]["2026"]
        self.assertEqual(board["revision"],2)
        self.assertEqual([x["id"] for x in board["tiers"]["tier-hang"]],["2","1"])

    def test_admin_archive_and_disabled_session(self):
        self.assertEqual(self.save(self.a).status_code,200)
        owner=self.user("fixture-alpha")["id"]
        self.assertEqual(self.b.get("/api/admin/archive").status_code,403)
        archive=self.admin.get("/api/admin/archive").json
        for account in archive["users"]:
            self.assertNotIn("password_hash",account)
            self.assertNotIn("activation_hash",account)
        self.assertEqual(self.admin.get(f"/api/admin/archive/{owner}/2026").status_code,200)
        response=self.admin.post(f"/admin/user/{owner}",data={"action":"toggle","csrf":self.csrf(self.admin)})
        self.assertEqual(response.status_code,303)
        self.assertEqual(self.a.get("/api/boards").status_code,401)
