import http.client
import io
import json
import sqlite3
import tempfile
import threading
import time
import unittest
from contextlib import closing
from pathlib import Path
from unittest import mock
from urllib.parse import parse_qs, quote, urlencode, urlsplit

from cryptography.fernet import Fernet

import server


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name)
        server.ROOT = root
        server.DATA = root / "data"
        server.DB = server.DATA / "accounts.sqlite3"
        (root / "index.html").write_text("workspace", encoding="utf-8")
        (root / "login.html").write_text("login", encoding="utf-8")
        (root / ".env").write_text("private", encoding="utf-8")
        server.initialize()
        server.add_user("admin", "test-password", "admin")
        server.attempts.clear()
        server.oauth_attempts.clear()
        self.httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.port = self.httpd.server_address[1]
        server.ORIGIN = f"https://127.0.0.1:{self.port}"
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join()
        self.temp.cleanup()

    def request(self, method, path, body=None, cookie=None, csrf=None, origin=True):
        headers = {}
        if body is not None:
            headers["Content-Type"] = "application/json"
            body = json.dumps(body)
        if origin:
            headers["Origin"] = server.ORIGIN
        if cookie:
            headers["Cookie"] = cookie
        if csrf:
            headers["X-CSRF-Token"] = csrf
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        connection.request(method, path, body, headers)
        response = connection.getresponse()
        data = response.read()
        result = (response.status, dict(response.getheaders()), data)
        connection.close()
        return result

    def login(self, body):
        status, headers, _ = self.request("POST", "/api/login", body)
        self.assertEqual(status, 200)
        self.assertIn("HttpOnly", headers["Set-Cookie"])
        self.assertIn("Secure", headers["Set-Cookie"])
        return headers["Set-Cookie"].split(";", 1)[0]

    def csrf(self, cookie):
        status, _, data = self.request("GET", "/session.js", cookie=cookie)
        self.assertEqual(status, 200)
        return json.loads(data.decode().removeprefix("window.nextstepSession = ").removesuffix(";"))["csrf"]

    def test_guest_login_and_private_files(self):
        self.assertEqual(self.request("GET", "/")[0], 303)
        self.assertEqual(self.request("GET", "/.env")[0], 404)
        guest = self.login({"guest": True})
        self.assertEqual(self.request("GET", "/", cookie=guest)[0], 200)
        self.assertEqual(self.request("GET", "/api/users", cookie=guest)[0], 403)
        self.assertEqual(self.request("POST", "/api/users", {"username": "x", "password": "password", "role": "user"}, cookie=guest, csrf=self.csrf(guest))[0], 403)

    def test_project_and_k_assets_are_served(self):
        for path in ("projects.js", "k-worker.js", "k.wasm", "K-NOTICE.txt"):
            (server.ROOT / path).write_bytes(b"asset")
            status, headers, body = self.request("GET", f"/{path}")
            self.assertEqual((status, body), (200, b"asset"))
            content_type = "application/wasm" if path.endswith(".wasm") else (
                "text/plain; charset=utf-8" if path.endswith(".txt") else "application/javascript; charset=utf-8"
            )
            self.assertEqual(headers["Content-Type"], content_type)

    def test_wallpapers_are_discovered_dynamically_and_served(self):
        folder = server.ROOT / "wallpapers"
        folder.mkdir()
        names = ("Beach view.JPG", "night (sky)'s #1.png", "zebra.webp")
        for name in names:
            (folder / name).write_bytes(b"image")
        (folder / "private.txt").write_text("private", encoding="utf-8")
        (folder / "nested.png").mkdir()
        status, headers, body = self.request("GET", "/api/wallpapers")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Cache-Control"], "no-store")
        images = json.loads(body)["wallpapers"]
        self.assertEqual(images, [
            {"name": Path(name).stem, "url": "/wallpapers/" + quote(name, safe="")}
            for name in names
        ])
        for image, content_type in zip(images, ("image/jpeg", "image/png", "image/webp")):
            status, headers, body = self.request("GET", image["url"])
            self.assertEqual((status, body), (200, b"image"))
            self.assertEqual(headers["Content-Type"], content_type)
        (folder / "added.gif").write_bytes(b"new")
        self.assertEqual(len(json.loads(self.request("GET", "/api/wallpapers")[2])["wallpapers"]), 4)
        (folder / names[0]).unlink()
        self.assertEqual(self.request("GET", images[0]["url"])[0], 404)
        for path in ("/wallpapers/private.txt", "/wallpapers/nested.png", "/wallpapers/%2e%2e%2f.env",
                     "/wallpapers/../.env", "/wallpapers/%2e%2e%5c.env"):
            self.assertEqual(self.request("GET", path)[0], 404)

    def test_wallpaper_empty_folder_and_read_errors(self):
        self.assertEqual(json.loads(self.request("GET", "/api/wallpapers")[2]), {"wallpapers": []})
        (server.ROOT / "wallpapers").mkdir()
        self.assertEqual(json.loads(self.request("GET", "/api/wallpapers")[2]), {"wallpapers": []})
        with mock.patch.object(server, "wallpaper_files", side_effect=PermissionError("denied")):
            status, _, body = self.request("GET", "/api/wallpapers")
        self.assertEqual(status, 500)
        self.assertIn("error", json.loads(body))

    def test_chat_authorization_retention_and_admin_moderation(self):
        guest = self.login({"guest": True})
        admin = self.login({"username": "admin", "password": "test-password"})
        server.add_user("alice", "alice-password", "user")
        alice = self.login({"username": "alice", "password": "alice-password"})
        alice_csrf = self.csrf(alice)
        admin_csrf = self.csrf(admin)
        self.assertEqual(self.request("GET", "/api/chat")[0], 401)
        self.assertEqual(self.request("POST", "/api/chat", {"message": "guest"}, cookie=guest, csrf=self.csrf(guest))[0], 403)
        self.assertEqual(self.request("POST", "/api/chat", {"message": "hello"}, cookie=alice)[0], 403)
        self.assertEqual(self.request("POST", "/api/chat", {"message": " "}, cookie=alice, csrf=alice_csrf)[0], 400)
        self.assertEqual(self.request("POST", "/api/chat", {"message": "hello"}, cookie=alice, csrf=alice_csrf)[0], 201)
        self.assertEqual(self.request("POST", "/api/chat", {"message": "again"}, cookie=alice, csrf=alice_csrf)[0], 429)
        messages = json.loads(self.request("GET", "/api/chat", cookie=guest)[2])["messages"]
        self.assertEqual([(m["author"], m["message"]) for m in messages], [("alice", "hello")])
        message_id = messages[0]["id"]
        self.assertEqual(self.request("POST", "/api/chat-delete", {"id": message_id}, cookie=alice, csrf=alice_csrf)[0], 403)
        with server.connect() as db:
            db.execute("UPDATE chat_messages SET created = ?", (int(time.time()) - server.CHAT_RETENTION_SECONDS,))
        self.assertEqual(json.loads(self.request("GET", "/api/chat", cookie=guest)[2])["messages"], [])
        server.prune_chat()
        with server.connect() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM chat_messages").fetchone()[0], 0)
        self.assertEqual(self.request("POST", "/api/chat", {"message": "moderate"}, cookie=alice, csrf=alice_csrf)[0], 201)
        message_id = json.loads(self.request("GET", "/api/chat", cookie=guest)[2])["messages"][0]["id"]
        self.assertEqual(self.request("POST", "/api/chat-delete", {"id": message_id}, cookie=admin, csrf=admin_csrf)[0], 200)
        self.assertEqual(json.loads(self.request("GET", "/api/chat", cookie=guest)[2])["messages"], [])

    def test_chat_messages_removed_when_account_deleted(self):
        server.add_user("alice", "alice-password", "user")
        alice = self.login({"username": "alice", "password": "alice-password"})
        self.assertEqual(self.request("POST", "/api/chat", {"message": "hello"}, cookie=alice, csrf=self.csrf(alice))[0], 201)
        admin = self.login({"username": "admin", "password": "test-password"})
        with server.connect() as db:
            user_id = db.execute("SELECT id FROM users WHERE username = 'alice'").fetchone()[0]
        self.assertEqual(self.request("POST", "/api/user-delete", {"id": user_id}, cookie=admin, csrf=self.csrf(admin))[0], 200)
        with server.connect() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM chat_messages").fetchone()[0], 0)

    def test_new_app_settings_sync_with_revision_checks(self):
        user_id = server.discord_user("123", "alice")
        account = f"{server.COOKIE}={server.create_session(user_id, '')}"
        csrf = self.csrf(account)
        for name in ("nextstep-calendar", "nextstep-stickies", "nextstep-arcade-scores", "nextstep-studio"):
            body = {"name": name, "revision": 0, "value": '{"test":true}'}
            self.assertEqual(self.request("POST", "/api/settings", body, cookie=account, csrf=csrf)[0], 200)
            self.assertEqual(self.request("POST", "/api/settings", body, cookie=account, csrf=csrf)[0], 409)
            self.assertEqual(server.read_settings(user_id)[name]["value"], '{"test":true}')

    def test_spotify_assets_are_public_but_environment_is_not(self):
        for name in ("music.js", "spotify-config.js", "spotify-callback.html", "spotify-callback.js"):
            (server.ROOT / name).write_text("public asset", encoding="utf-8")
            self.assertEqual(self.request("GET", f"/{name}")[0], 200)
        self.assertEqual(self.request("GET", "/.env")[0], 404)

    def test_code_editor_asset_is_public(self):
        for name in ("code-editor.js", "local-drive.js"):
            (server.ROOT / name).write_text("public asset", encoding="utf-8")
            self.assertEqual(self.request("GET", f"/{name}")[0], 200)

    def test_windows_xp_asset_is_public(self):
        (server.ROOT / "windows-xp.js").write_text("public asset", encoding="utf-8")
        self.assertEqual(self.request("GET", "/windows-xp.js")[0], 200)
        (server.ROOT / "winxp").mkdir()
        (server.ROOT / "winxp" / "installer.iso").write_bytes(b"private")
        self.assertEqual(self.request("GET", "/winxp/installer.iso")[0], 404)

    def test_admin_can_create_users_with_csrf(self):
        self.assertEqual(self.request("POST", "/api/login", {"username": "admin", "password": "wrong"})[0], 401)
        admin = self.login({"username": "admin", "password": "test-password"})
        csrf = self.csrf(admin)
        body = {"username": "alice", "password": "alice-password", "role": "user"}
        self.assertEqual(self.request("POST", "/api/users", body, cookie=admin)[0], 403)
        self.assertEqual(self.request("POST", "/api/users", body, cookie=admin, csrf=csrf, origin=False)[0], 403)
        self.assertEqual(self.request("POST", "/api/users", body, cookie=admin, csrf=csrf)[0], 201)
        self.assertEqual(self.request("POST", "/api/users", body, cookie=admin, csrf=csrf)[0], 409)
        alice = self.login({"username": "alice", "password": "alice-password"})
        self.assertEqual(self.request("GET", "/api/users", cookie=alice)[0], 403)
        with closing(sqlite3.connect(server.DB)) as db:
            encoded = db.execute("SELECT password_hash FROM users WHERE username = 'alice'").fetchone()[0]
        self.assertNotIn("alice-password", encoded)
        self.assertTrue(server.verify_password("alice-password", encoded))
        self.assertEqual(self.request("POST", "/api/logout", {}, cookie=admin, csrf=csrf)[0], 200)
        self.assertEqual(self.request("GET", "/", cookie=admin)[0], 303)

    def test_rate_limit_and_invalid_names(self):
        for _ in range(10):
            self.assertEqual(self.request("POST", "/api/login", {"username": "admin", "password": "bad"})[0], 401)
        self.assertEqual(self.request("POST", "/api/login", {"username": "admin", "password": "bad"})[0], 429)
        with self.assertRaises(ValueError):
            server.add_user("guest", "valid-password", "user")

    def test_account_files_are_isolated_and_revision_checked(self):
        admin = self.login({"username": "admin", "password": "test-password"})
        csrf = self.csrf(admin)
        server.add_user("alice", "alice-password", "user")
        alice = self.login({"username": "alice", "password": "alice-password"})
        guest = self.login({"guest": True})
        tree = [
            ["/", {"type": "directory"}],
            ["/Users", {"type": "directory"}],
            ["/Users/admin", {"type": "directory"}],
            ["/Users/admin/hello.txt", {"type": "file", "content": "hello"}],
        ]
        self.assertEqual(self.request("GET", "/api/files")[0], 401)
        self.assertEqual(self.request("GET", "/api/files", cookie=guest)[0], 403)
        self.assertEqual(self.request("POST", "/api/files", {"revision": 0, "tree": tree}, cookie=guest, csrf=self.csrf(guest))[0], 403)
        self.assertEqual(self.request("POST", "/api/files", {"revision": 0, "tree": tree}, cookie=admin)[0], 403)
        status, _, data = self.request("POST", "/api/files", {"revision": 0, "tree": tree}, cookie=admin, csrf=csrf)
        self.assertEqual((status, json.loads(data)["revision"]), (200, 1))
        self.assertEqual(self.request("POST", "/api/files", {"revision": 0, "tree": tree}, cookie=admin, csrf=csrf)[0], 409)
        status, _, data = self.request("GET", "/api/files", cookie=admin)
        self.assertEqual((status, json.loads(data)), (200, {"revision": 1, "tree": tree}))
        self.assertEqual(json.loads(self.request("GET", "/api/files", cookie=alice)[2]), {"revision": 0, "tree": None})
        self.assertEqual(self.request("POST", "/api/files", {"revision": 0, "tree": tree}, cookie=alice, csrf=self.csrf(alice))[0], 400)
        malformed = tree + [["/Users/admin/no/child", {"type": "file", "content": ""}]]
        self.assertEqual(self.request("POST", "/api/files", {"revision": 1, "tree": malformed}, cookie=admin, csrf=csrf)[0], 400)
        self.assertEqual(json.loads(self.request("GET", "/api/files", cookie=admin)[2])["revision"], 1)

    @mock.patch.dict("os.environ", {"DISCORD_CLIENT_ID": "client", "DISCORD_CLIENT_SECRET": "secret"})
    def test_discord_state_replay_and_account_isolation(self):
        guest = self.login({"guest": True})
        status, headers, _ = self.request("GET", "/auth/discord/start", cookie=guest)
        self.assertEqual(status, 303)
        self.assertTrue(headers["Location"].startswith("https://discord.com/oauth2/authorize?"))
        query = parse_qs(urlsplit(headers["Location"]).query)
        self.assertEqual(query["redirect_uri"], [server.ORIGIN + "/auth/discord/callback"])
        state_cookie = headers["Set-Cookie"].split(";", 1)[0]
        self.assertIn("HttpOnly", headers["Set-Cookie"])
        state = query["state"][0]
        callback = "/auth/discord/callback?" + urlencode({"state": state, "code": "test-code"})
        with mock.patch.object(server, "discord_request", return_value=("123456789", "alice")) as provider:
            self.assertEqual(self.request("GET", callback, cookie=guest)[1]["Location"], "/?discord=failed")
            provider.assert_not_called()
            status, response_headers, _ = self.request("GET", callback, cookie=guest + "; " + state_cookie)
            self.assertEqual(status, 303)
            self.assertEqual(response_headers["Location"], "/")
            account = response_headers["Set-Cookie"].split(";", 1)[0]
            self.assertEqual(self.request("GET", callback, cookie=guest + "; " + state_cookie)[1]["Location"], "/login?manual=1&discord=failed")
            provider.assert_called_once_with("test-code")
        self.assertEqual(self.request("GET", "/api/users", cookie=account)[0], 403)
        self.assertEqual(self.request("GET", "/auth/discord/start", cookie=account)[0], 409)
        with closing(sqlite3.connect(server.DB)) as db:
            self.assertEqual(db.execute("SELECT username, role FROM users JOIN discord_accounts ON users.id = user_id").fetchone(),
                             ("discord-123456789", "user"))

    @mock.patch.dict("os.environ", {"DISCORD_CLIENT_ID": "client", "DISCORD_CLIENT_SECRET": "secret"})
    def test_discord_name_collision_never_adopts_admin(self):
        server.add_user("discord-123456789", "other-password", "admin")
        status, headers, _ = self.request("GET", "/auth/discord/start")
        self.assertEqual(status, 303)
        state = parse_qs(urlsplit(headers["Location"]).query)["state"][0]
        cookie = headers["Set-Cookie"].split(";", 1)[0]
        with mock.patch.object(server, "discord_request", return_value=("123456789", "alice")):
            status, headers, _ = self.request("GET", "/auth/discord/callback?" + urlencode({"state": state, "code": "code"}), cookie=cookie)
        self.assertEqual(status, 303)
        account = headers["Set-Cookie"].split(";", 1)[0]
        self.assertEqual(self.request("GET", "/api/users", cookie=account)[0], 403)
        with closing(sqlite3.connect(server.DB)) as db:
            username, role = db.execute(
                "SELECT username, role FROM users JOIN discord_accounts ON users.id = user_id"
            ).fetchone()
        self.assertNotEqual(username, "discord-123456789")
        self.assertEqual(role, "user")

    @mock.patch.dict("os.environ", {"DISCORD_CLIENT_ID": "client", "DISCORD_CLIENT_SECRET": "secret"})
    def test_discord_requests_use_application_user_agent(self):
        responses = [io.BytesIO(b'{"access_token":"access"}'), io.BytesIO(b'{"id":"123","username":"alice"}')]
        with mock.patch.object(server.urllib.request, "urlopen", side_effect=responses) as open_url:
            self.assertEqual(server.discord_request("code"), ("123", "alice"))
        for call in open_url.call_args_list:
            self.assertEqual(call.args[0].get_header("User-agent"), "NeXTWorkspace/1.0 (+https://krumpy.xyz)")

    @mock.patch.dict("os.environ", {"DISCORD_CLIENT_ID": "client", "DISCORD_CLIENT_SECRET": "secret"})
    def test_discord_username_rejects_terminal_controls(self):
        responses = [io.BytesIO(b'{"access_token":"access"}'), io.BytesIO(b'{"id":"123","username":"bad\\u001b[31m"}')]
        with mock.patch.object(server.urllib.request, "urlopen", side_effect=responses):
            with self.assertRaises(ValueError):
                server.discord_request("code")

    def test_discord_username_refresh_preserves_identity_and_files(self):
        user_id = server.discord_user("123456", "old_name")
        original = server.session(server.create_session(user_id, ""))
        tree = [
            ["/", {"type": "directory"}], ["/Users", {"type": "directory"}],
            [f"/Users/{original['username']}", {"type": "directory"}],
            [f"/Users/{original['username']}/note.txt", {"type": "file", "content": "keep"}],
        ]
        server.validate_tree(tree, original["username"])
        self.assertEqual(server.write_user_files(user_id, 0, tree), 1)
        self.assertEqual(server.discord_user("123456", "new_name"), user_id)
        refreshed = server.session(server.create_session(user_id, ""))
        self.assertEqual(refreshed["display_name"], "new_name")
        self.assertEqual(refreshed["username"], original["username"])
        self.assertEqual(server.read_user_files(user_id)["tree"], tree)
        other_id = server.discord_user("999", "new_name")
        self.assertNotEqual(other_id, user_id)
        admin = self.login({"username": "admin", "password": "test-password"})
        users = json.loads(self.request("GET", "/api/users", cookie=admin)[2])["users"]
        self.assertEqual(next(user for user in users if user["id"] == user_id)["display_name"], "new_name")

    def test_existing_discord_accounts_migrate_without_changing_user_id(self):
        server.add_user("old", "password123", "user")
        with server.connect() as db:
            user_id = db.execute("SELECT id FROM users WHERE username = 'old'").fetchone()[0]
            db.execute("DROP TABLE discord_accounts")
            db.execute("CREATE TABLE discord_accounts (discord_id TEXT PRIMARY KEY, user_id INTEGER NOT NULL UNIQUE REFERENCES users(id))")
            db.execute("INSERT INTO discord_accounts VALUES (?, ?)", ("321", user_id))
        server.initialize()
        token = server.create_session(user_id, "")
        self.assertEqual(server.session(token)["display_name"], "Discord user")
        self.assertEqual(server.discord_user("321", "alice"), user_id)
        self.assertEqual(server.session(token)["display_name"], "alice")

    @mock.patch.dict("os.environ", {"DISCORD_CLIENT_ID": "client", "DISCORD_CLIENT_SECRET": "secret"})
    def test_discord_state_bound_to_session_and_expiry(self):
        guest = self.login({"guest": True})
        _, headers, _ = self.request("GET", "/auth/discord/start", cookie=guest)
        state = parse_qs(urlsplit(headers["Location"]).query)["state"][0]
        oauth_cookie = headers["Set-Cookie"].split(";", 1)[0]
        callback = "/auth/discord/callback?" + urlencode({"state": state, "code": "code"})
        other_guest = self.login({"guest": True})
        with mock.patch.object(server, "discord_request") as provider:
            self.assertEqual(self.request("GET", callback, cookie=other_guest + "; " + oauth_cookie)[1]["Location"], "/?discord=failed")
            provider.assert_not_called()
        _, headers, _ = self.request("GET", "/auth/discord/start", cookie=guest)
        state = parse_qs(urlsplit(headers["Location"]).query)["state"][0]
        oauth_cookie = headers["Set-Cookie"].split(";", 1)[0]
        with closing(sqlite3.connect(server.DB)) as db:
            db.execute("UPDATE discord_states SET expires = 0 WHERE state_hash = ?", (server.token_hash(state),))
            db.commit()
        callback = "/auth/discord/callback?" + urlencode({"state": state, "code": "code"})
        with mock.patch.object(server, "discord_request") as provider:
            self.assertEqual(self.request("GET", callback, cookie=guest + "; " + oauth_cookie)[1]["Location"], "/?discord=failed")
            provider.assert_not_called()

    def test_account_settings_conflicts_and_admin_deletion(self):
        user_id = server.discord_user("987654321", "alice")
        account = server.create_session(user_id, "")
        account = f"{server.COOKIE}={account}"
        csrf = self.csrf(account)
        name = "nextstep-note"
        body = {"name": name, "revision": 0, "value": "first draft"}
        self.assertEqual(self.request("POST", "/api/settings", body, cookie=account, csrf=csrf)[0], 200)
        self.assertEqual(self.request("POST", "/api/settings", body, cookie=account, csrf=csrf)[0], 409)
        self.assertEqual(json.loads(self.request("GET", "/api/settings", cookie=account)[2])["settings"][name]["value"], "first draft")
        self.assertEqual(self.request("GET", f"/api/user-data?id={user_id}", cookie=account)[0], 403)
        self.assertEqual(self.request("POST", "/api/user-delete", {"id": user_id}, cookie=account, csrf=csrf)[0], 403)
        admin = self.login({"username": "admin", "password": "test-password"})
        admin_csrf = self.csrf(admin)
        data = json.loads(self.request("GET", f"/api/user-data?id={user_id}", cookie=admin)[2])
        self.assertEqual(data["settings"][name]["value"], "first draft")
        self.assertNotIn("password_hash", json.dumps(data))
        self.assertEqual(self.request("POST", "/api/user-delete", {"id": 1}, cookie=admin, csrf=admin_csrf)[0], 403)
        self.assertEqual(self.request("POST", "/api/user-delete", {"id": user_id}, cookie=admin)[0], 403)
        self.assertEqual(self.request("POST", "/api/user-delete", {"id": user_id}, cookie=admin, csrf=admin_csrf)[0], 200)
        self.assertEqual(self.request("GET", "/api/settings", cookie=account)[0], 403)
        replacement = server.discord_user("987654321", "alice")
        self.assertGreater(replacement, user_id)
        self.assertEqual(server.read_settings(replacement), {})

    def test_spotify_encrypted_rotation_disconnect_and_admin_isolation(self):
        user_id = server.discord_user("111", "alice")
        account = f"{server.COOKIE}={server.create_session(user_id, '')}"
        csrf = self.csrf(account)
        admin = self.login({"username": "admin", "password": "test-password"})
        with mock.patch.dict("os.environ", {"NEXTSTEP_SPOTIFY_KEY": Fernet.generate_key().decode()}):
            self.assertEqual(self.request("POST", "/api/spotify/connect", {"refresh_token": "private-token"}, cookie=account, csrf=csrf)[0], 200)
            with closing(sqlite3.connect(server.DB)) as db:
                ciphertext = db.execute("SELECT ciphertext FROM spotify_tokens WHERE user_id = ?", (user_id,)).fetchone()[0]
            self.assertNotIn(b"private-token", ciphertext)
            self.assertNotIn("private-token", self.request("GET", f"/api/user-data?id={user_id}", cookie=admin)[2].decode())
            with mock.patch.object(server, "spotify_refresh", return_value={"access_token": "access", "expires_in": 3600, "refresh_token": "rotated-token"}) as refresh:
                status, _, data = self.request("POST", "/api/spotify/refresh", {}, cookie=account, csrf=csrf)
                self.assertEqual((status, json.loads(data)), (200, {"access_token": "access", "expires_in": 3600}))
                refresh.assert_called_once_with("private-token")
            with mock.patch.object(server, "spotify_refresh", side_effect=OSError("network")):
                self.assertEqual(self.request("POST", "/api/spotify/refresh", {}, cookie=account, csrf=csrf)[0], 503)
            with mock.patch.object(server, "spotify_refresh", return_value={"access_token": "access", "expires_in": 3600}) as refresh:
                self.assertEqual(self.request("POST", "/api/spotify/refresh", {}, cookie=account, csrf=csrf)[0], 200)
                refresh.assert_called_once_with("rotated-token")
            self.assertEqual(self.request("POST", "/api/spotify/disconnect", {}, cookie=account, csrf=csrf)[0], 200)
            self.assertEqual(self.request("POST", "/api/spotify/refresh", {}, cookie=account, csrf=csrf)[0], 404)
            self.assertEqual(self.request("POST", "/api/spotify/connect", {"refresh_token": "again"}, cookie=account, csrf=csrf)[0], 200)
            with mock.patch.object(server, "spotify_refresh", side_effect=PermissionError()):
                self.assertEqual(self.request("POST", "/api/spotify/refresh", {}, cookie=account, csrf=csrf)[0], 401)
            self.assertEqual(self.request("POST", "/api/spotify/refresh", {}, cookie=account, csrf=csrf)[0], 404)

    def test_only_compiler_assets_are_public(self):
        directory = server.ROOT / "node_modules" / "browsercc" / "dist"
        directory.mkdir(parents=True)
        (directory / "clang.wasm").write_bytes(b"wasm")
        (directory / "private.txt").write_text("private", encoding="utf-8")
        status, headers, body = self.request("GET", "/node_modules/browsercc/dist/clang.wasm")
        self.assertEqual((status, headers["Content-Type"], body), (200, "application/wasm", b"wasm"))
        self.assertEqual(self.request("GET", "/node_modules/browsercc/dist/private.txt")[0], 404)

    def test_only_listed_temple_assets_are_public(self):
        directory = server.ROOT / "temple"
        directory.mkdir()
        (directory / "libv86.mjs").write_text("export {}", encoding="utf-8")
        (directory / "TempleOS-5.03.iso").write_bytes(b"iso")
        (directory / "disk.img").write_bytes(b"private")
        status, headers, body = self.request("GET", "/temple/libv86.mjs")
        self.assertEqual((status, headers["Content-Type"], body), (200, "application/javascript; charset=utf-8", b"export {}"))
        self.assertEqual(self.request("GET", "/temple/TempleOS-5.03.iso")[2], b"iso")
        self.assertEqual(self.request("GET", "/temple/disk.img")[0], 404)


if __name__ == "__main__":
    unittest.main()
