#!/usr/bin/env python3
"""Local-only HTTP server and account store for the NeXT-inspired desktop."""

import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import sqlite3
import sys
import threading
import time
import urllib.error
import urllib.request
from contextlib import contextmanager
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlencode, urlsplit

from cryptography.fernet import Fernet, InvalidToken


ROOT = Path(os.environ.get("NEXTSTEP_SITE_DIR", Path(__file__).parent)).resolve()
DATA = Path(os.environ.get("NEXTSTEP_DATA_DIR", Path.home() / ".local" / "share" / "nextstep"))
DB = DATA / "accounts.sqlite3"
ORIGIN = os.environ.get("NEXTSTEP_ORIGIN", "https://nextstep.krumpy.xyz").rstrip("/")
COOKIE = "__Host-nextstep" if ORIGIN.startswith("https://") else "nextstep-dev"
OAUTH_COOKIE = "__Host-nextstep-discord" if ORIGIN.startswith("https://") else "nextstep-discord-dev"
SESSION_SECONDS = 12 * 60 * 60
ITERATIONS = 600_000
USERNAME = re.compile(r"[A-Za-z0-9._-]{1,32}\Z")
MAX_FILES_REQUEST = 2 * 1024 * 1024
CHAT_RETENTION_SECONDS = 30 * 24 * 60 * 60
SETTING_KEYS = {
    "nextstep-window-motion", "nextstep-note", "nextstep-background", "nextstep-window-theme",
    "nextstep-office-document", "nextstep-office-sheet", "nextstep-office-slides",
    "nextstep-calendar", "nextstep-stickies", "nextstep-arcade-scores", "nextstep-studio",
}
PUBLIC_FILES = {
    "/login.css", "/login.js", "/style.css", "/desktop.js", "/terminal.js", "/btop.js",
    "/browser.js", "/account.js", "/office.js", "/file-viewer.js", "/window-menu.js", "/wallpaper.png", "/dancing-transparent.gif",
    "/music.js", "/spotify-config.js", "/spotify-callback.html", "/spotify-callback.js", "/code-editor.js", "/local-drive.js",
    "/apps.css", "/apps-setup.js", "/apps.js", "/projects.js", "/K-NOTICE.txt",
    "/retro/index.html", "/retro/diary.html", "/retro/radio.html", "/compiler-worker.js", "/k-worker.js", "/temple.js", "/windows-xp.js",
}
COMPILER_FILES = {
    "/k.wasm",
    *(f"/node_modules/browsercc/dist/{name}" for name in
      ("index.js", "clang.js", "lld.js", "clang.wasm", "lld.wasm", "sysroot.tar")),
    *(f"/node_modules/@bjorn3/browser_wasi_shim/dist/{name}" for name in
      ("index.js", "debug.js", "fd.js", "fs_mem.js", "fs_opfs.js", "strace.js", "wasi.js", "wasi_defs.js")),
    "/node_modules/browsercc/LICENSE", "/node_modules/@bjorn3/browser_wasi_shim/LICENSE-MIT",
    "/node_modules/@bjorn3/browser_wasi_shim/LICENSE-APACHE",
}
TEMPLE_FILES = {
    *(f"/temple/{name}" for name in
      ("libv86.mjs", "cpu-worker.js", "v86-bochs-vga.js", "v86.wasm", "seabios.bin", "vgabios.bin",
       "TempleOS-5.03.iso", "NOTICE.txt")),
    *(f"/temple/licenses/{name}" for name in
      ("v64-LICENSE.txt", "v64-floppy-LICENSE.MIT.txt", "SeaBIOS-COPYING.LESSER.txt", "SeaBIOS-COPYING.txt",
       "seabios.config", "fetch-and-build-seabios.sh", "seabios-rel-1.16.2.tar.gz")),
}
TYPES = {
    ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8", ".mjs": "application/javascript; charset=utf-8",
    ".png": "image/png", ".gif": "image/gif", ".wasm": "application/wasm",
    ".txt": "text/plain; charset=utf-8", ".config": "text/plain; charset=utf-8", ".sh": "text/plain; charset=utf-8",
    ".gz": "application/gzip",
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
    ".avif": "image/avif", ".bmp": "image/bmp", ".ico": "image/vnd.microsoft.icon",
}
WALLPAPER_EXTENSIONS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".ico"}
attempts = {}
attempt_lock = threading.Lock()
oauth_attempts = {}


def wallpaper_files():
    folder = ROOT / "wallpapers"
    if not folder.exists():
        return []
    if folder.is_symlink() or folder.resolve().parent != ROOT:
        raise OSError("Wallpaper folder must be inside the public site directory.")
    return sorted(
        (file for file in folder.iterdir()
         if file.suffix.lower() in WALLPAPER_EXTENSIONS and not file.is_symlink() and file.is_file()),
        key=lambda file: file.name.casefold(),
    )


@contextmanager
def connect():
    db = sqlite3.connect(DB, timeout=10)
    db.execute("PRAGMA foreign_keys = ON")
    try:
        with db:
            yield db
    finally:
        db.close()


def initialize():
    os.umask(0o077)
    DATA.mkdir(parents=True, exist_ok=True, mode=0o700)
    with connect() as db:
        db.executescript("""
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY,
                username TEXT NOT NULL COLLATE NOCASE UNIQUE,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL CHECK (role IN ('admin', 'user'))
            );
            CREATE TABLE IF NOT EXISTS user_id_counter (id INTEGER PRIMARY KEY AUTOINCREMENT);
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY,
                user_id INTEGER REFERENCES users(id),
                csrf TEXT NOT NULL,
                expires INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS user_files (
                user_id INTEGER PRIMARY KEY REFERENCES users(id),
                revision INTEGER NOT NULL,
                tree TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS discord_accounts (
                discord_id TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL UNIQUE REFERENCES users(id),
                display_name TEXT
            );
            CREATE TABLE IF NOT EXISTS discord_states (
                state_hash TEXT PRIMARY KEY,
                session_hash TEXT NOT NULL,
                origin TEXT NOT NULL,
                expires INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS user_settings (
                user_id INTEGER NOT NULL REFERENCES users(id),
                name TEXT NOT NULL,
                revision INTEGER NOT NULL,
                value TEXT NOT NULL,
                PRIMARY KEY (user_id, name)
            );
            CREATE TABLE IF NOT EXISTS spotify_tokens (
                user_id INTEGER PRIMARY KEY REFERENCES users(id),
                ciphertext BLOB NOT NULL
            );
            CREATE TABLE IF NOT EXISTS chat_messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id),
                created INTEGER NOT NULL,
                message TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS chat_messages_created ON chat_messages(created);
        """)
        db.execute("BEGIN IMMEDIATE")
        columns = {row[1] for row in db.execute("PRAGMA table_info(discord_accounts)")}
        if "display_name" not in columns:
            db.execute("ALTER TABLE discord_accounts ADD COLUMN display_name TEXT")
        db.execute("INSERT OR IGNORE INTO user_id_counter (id) SELECT MAX(id) FROM users HAVING MAX(id) IS NOT NULL")
    os.chmod(DB, 0o600)


def password_hash(password):
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, ITERATIONS)
    return f"pbkdf2_sha256${ITERATIONS}${salt.hex()}${digest.hex()}"


def verify_password(password, encoded):
    algorithm, iterations, salt, digest = encoded.split("$")
    if algorithm != "pbkdf2_sha256":
        raise ValueError("Unsupported password hash")
    actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt), int(iterations))
    return hmac.compare_digest(actual, bytes.fromhex(digest))


def add_user(username, password, role):
    if not isinstance(username, str) or not USERNAME.fullmatch(username) or username.lower() == "guest":
        raise ValueError("Username must be 1–32 letters, numbers, dots, underscores or hyphens; guest is reserved.")
    if not isinstance(password, str) or len(password) < 8 or len(password) > 256:
        raise ValueError("Password must be 8–256 characters.")
    if role not in ("admin", "user"):
        raise ValueError("Invalid group.")
    encoded = password_hash(password)
    with connect() as db:
        user_id = db.execute("INSERT INTO user_id_counter DEFAULT VALUES").lastrowid
        db.execute("INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, ?, ?)", (user_id, username, encoded, role))


def session(token):
    if not token:
        return None
    hashed = hashlib.sha256(token.encode("ascii")).hexdigest()
    with connect() as db:
        row = db.execute(
            "SELECT sessions.user_id, sessions.csrf, users.username, users.role "
            ", discord_accounts.discord_id, discord_accounts.display_name FROM sessions LEFT JOIN users ON users.id = sessions.user_id "
            "LEFT JOIN discord_accounts ON discord_accounts.user_id = users.id "
            "WHERE token_hash = ? AND expires > ?", (hashed, int(time.time()))
        ).fetchone()
    if row is None:
        return None
    return {"id": row[0], "csrf": row[1], "username": row[2] or "guest", "role": row[3] or "guest",
            "provider": "discord" if row[4] else "local",
            "display_name": (row[5] or "Discord user") if row[4] else (row[2] or "guest")}


def create_session(user_id, previous):
    token = secrets.token_urlsafe(32)
    csrf = secrets.token_urlsafe(32)
    with connect() as db:
        db.execute("DELETE FROM sessions WHERE expires <= ?", (int(time.time()),))
        if previous:
            db.execute("DELETE FROM sessions WHERE token_hash = ?", (hashlib.sha256(previous.encode("ascii")).hexdigest(),))
        db.execute(
            "INSERT INTO sessions (token_hash, user_id, csrf, expires) VALUES (?, ?, ?, ?)",
            (hashlib.sha256(token.encode("ascii")).hexdigest(), user_id, csrf, int(time.time()) + SESSION_SECONDS)
        )
    return token


def token_hash(token):
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def discord_request(code):
    credentials = {
        "client_id": os.environ["DISCORD_CLIENT_ID"],
        "client_secret": os.environ["DISCORD_CLIENT_SECRET"],
        "grant_type": "authorization_code",
        "code": code,
        "redirect_uri": ORIGIN + "/auth/discord/callback",
    }
    request = urllib.request.Request(
        "https://discord.com/api/oauth2/token", data=urlencode(credentials).encode(),
        headers={"Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json",
                 "User-Agent": "NeXTWorkspace/1.0 (+https://krumpy.xyz)"},
    )
    with urllib.request.urlopen(request, timeout=10) as response:
        token = json.load(response)["access_token"]
    if not isinstance(token, str) or not token or len(token) > 4096:
        raise ValueError("Invalid Discord token response")
    request = urllib.request.Request(
        "https://discord.com/api/users/@me",
        headers={"Authorization": "Bearer " + token, "Accept": "application/json",
                 "User-Agent": "NeXTWorkspace/1.0 (+https://krumpy.xyz)"},
    )
    with urllib.request.urlopen(request, timeout=10) as response:
        profile = json.load(response)
    if not isinstance(profile, dict):
        raise ValueError("Invalid Discord identity")
    discord_id, username = profile.get("id"), profile.get("username")
    if not isinstance(discord_id, str) or not re.fullmatch(r"[0-9]{1,24}", discord_id):
        raise ValueError("Invalid Discord identity")
    if (not isinstance(username, str) or not 1 <= len(username) <= 32 or not username.strip()
            or re.search(r"[\x00-\x1f\x7f-\x9f]", username)):
        raise ValueError("Invalid Discord username")
    return discord_id, username


def discord_user(discord_id, display_name):
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT user_id, role FROM discord_accounts JOIN users ON users.id = user_id "
                         "WHERE discord_id = ?", (discord_id,)).fetchone()
        if row:
            if row[1] != "user":
                raise ValueError("Discord accounts must be standard users")
            db.execute("UPDATE discord_accounts SET display_name = ? WHERE discord_id = ?", (display_name, discord_id))
            return row[0]
        username = "discord-" + discord_id
        while db.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone():
            username = "d-" + secrets.token_hex(12)
        user_id = db.execute("INSERT INTO user_id_counter DEFAULT VALUES").lastrowid
        db.execute(
            "INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, ?, 'user')",
            (user_id, username, password_hash(secrets.token_urlsafe(32))),
        )
        db.execute("INSERT INTO discord_accounts (discord_id, user_id, display_name) VALUES (?, ?, ?)",
                   (discord_id, user_id, display_name))
        return user_id


def validate_tree(tree, username):
    if not isinstance(tree, list) or len(tree) > 10000:
        raise ValueError("Invalid filesystem.")
    entries = {}
    for pair in tree:
        if not isinstance(pair, list) or len(pair) != 2:
            raise ValueError("Invalid filesystem entry.")
        path, entry = pair
        if (not isinstance(path, str) or not re.fullmatch(r"/(?:[^/]+(?:/[^/]+)*)?", path)
                or any(part in (".", "..") for part in path.split("/"))
                or path in entries or not isinstance(entry, dict)):
            raise ValueError("Invalid filesystem path.")
        if entry.get("type") == "directory":
            if set(entry) != {"type"}:
                raise ValueError("Invalid directory.")
        elif entry.get("type") == "file":
            if set(entry) != {"type", "content"} or not isinstance(entry["content"], str):
                raise ValueError("Invalid file.")
        else:
            raise ValueError("Invalid filesystem entry.")
        entries[path] = entry
    for path in entries:
        if path != "/" and entries.get(path.rsplit("/", 1)[0] or "/", {}).get("type") != "directory":
            raise ValueError("Missing parent directory.")
    if (entries.get("/", {}).get("type") != "directory"
            or entries.get(f"/Users/{username}", {}).get("type") != "directory"):
        raise ValueError("Missing home directory.")


def read_user_files(user_id):
    with connect() as db:
        row = db.execute("SELECT revision, tree FROM user_files WHERE user_id = ?", (user_id,)).fetchone()
    return {"revision": row[0], "tree": json.loads(row[1])} if row else {"revision": 0, "tree": None}


def read_settings(user_id):
    with connect() as db:
        rows = db.execute("SELECT name, revision, value FROM user_settings WHERE user_id = ?", (user_id,)).fetchall()
    return {name: {"revision": revision, "value": value} for name, revision, value in rows}


def prune_chat():
    with connect() as db:
        db.execute("DELETE FROM chat_messages WHERE created <= ?", (int(time.time()) - CHAT_RETENTION_SECONDS,))


def chat_cleanup(stop):
    while not stop.wait(3600):
        try:
            prune_chat()
        except sqlite3.Error as error:
            print(f"Chat retention cleanup failed: {error}", file=sys.stderr, flush=True)


def write_setting(user_id, name, revision, value):
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT revision FROM user_settings WHERE user_id = ? AND name = ?", (user_id, name)).fetchone()
        if (row[0] if row else 0) != revision:
            return None
        db.execute(
            "INSERT INTO user_settings (user_id, name, revision, value) VALUES (?, ?, ?, ?) "
            "ON CONFLICT(user_id, name) DO UPDATE SET revision = excluded.revision, value = excluded.value",
            (user_id, name, revision + 1, value),
        )
    return revision + 1


def spotify_cipher():
    key = os.environ.get("NEXTSTEP_SPOTIFY_KEY", "")
    if not key:
        raise ValueError("Spotify secure storage is not configured.")
    return Fernet(key.encode("ascii"))


def spotify_refresh(refresh_token):
    client_id = os.environ.get("SPOTIFY_CLIENT_ID", "")
    if not client_id:
        raise ValueError("Spotify client ID is not configured.")
    request = urllib.request.Request(
        "https://accounts.spotify.com/api/token",
        data=urlencode({"grant_type": "refresh_token", "refresh_token": refresh_token, "client_id": client_id}).encode(),
        headers={"Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            data = json.load(response)
    except urllib.error.HTTPError as error:
        if error.code == 400:
            try:
                details = json.load(error)
            except (ValueError, OSError):
                details = {}
            if details.get("error") == "invalid_grant":
                raise PermissionError("Spotify authorization expired. Connect again.") from None
        raise
    if (not isinstance(data, dict) or not isinstance(data.get("access_token"), str)
            or not data["access_token"] or type(data.get("expires_in")) is not int or data["expires_in"] <= 0
            or ("refresh_token" in data and (not isinstance(data["refresh_token"], str) or not data["refresh_token"]))):
        raise ValueError("Invalid Spotify token response.")
    return data


def write_user_files(user_id, revision, tree):
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT revision FROM user_files WHERE user_id = ?", (user_id,)).fetchone()
        if (row[0] if row else 0) != revision:
            return None
        new_revision = revision + 1
        db.execute(
            "INSERT INTO user_files (user_id, revision, tree) VALUES (?, ?, ?) "
            "ON CONFLICT(user_id) DO UPDATE SET revision = excluded.revision, tree = excluded.tree",
            (user_id, new_revision, json.dumps(tree, ensure_ascii=True)),
        )
    return new_revision


class Handler(BaseHTTPRequestHandler):
    server_version = "NeXTWorkspace"
    sys_version = ""

    def token(self):
        return self.cookie_value(COOKIE)

    def cookie_value(self, name):
        jar = cookies.SimpleCookie()
        try:
            jar.load(self.headers.get("Cookie", ""))
        except cookies.CookieError:
            return ""
        value = jar.get(name)
        token = value.value if value else ""
        return token if re.fullmatch(r"[A-Za-z0-9_-]{1,128}", token) else ""

    def send_data(self, status, content, content_type, extra=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        if extra:
            for key, value in extra.items():
                self.send_header(key, value)
        self.end_headers()
        self.wfile.write(content)

    def json(self, status, value, extra=None):
        self.send_data(status, json.dumps(value).encode(), "application/json; charset=utf-8", extra)

    def redirect(self, path):
        self.send_data(303, b"", "text/plain", {"Location": path})

    def file(self, path):
        target = ROOT / path.lstrip("/")
        if not target.is_file() or ROOT not in target.resolve().parents:
            self.send_data(404, b"Not found", "text/plain; charset=utf-8")
            return
        if path in COMPILER_FILES or path in TEMPLE_FILES:
            with target.open("rb") as source:
                self.send_response(200)
                self.send_header("Content-Type", TYPES.get(target.suffix, "application/octet-stream"))
                self.send_header("Content-Length", str(target.stat().st_size))
                self.send_header("Cache-Control", "public, max-age=3600")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.end_headers()
                shutil.copyfileobj(source, self.wfile, length=65536)
            return
        self.send_data(200, target.read_bytes(), TYPES.get(target.suffix.lower(), "application/octet-stream"))

    def do_GET(self):
        path = urlsplit(self.path).path
        current = session(self.token())
        if path == "/api/wallpapers" or path.startswith("/wallpapers/"):
            try:
                files = wallpaper_files()
                if path == "/api/wallpapers":
                    self.json(200, {"wallpapers": [
                        {"name": file.stem, "url": "/wallpapers/" + quote(file.name, safe="")}
                        for file in files
                    ]})
                else:
                    filename = unquote(path.removeprefix("/wallpapers/"))
                    if any(file.name == filename for file in files):
                        self.file("/wallpapers/" + filename)
                    else:
                        self.send_data(404, b"Not found", "text/plain; charset=utf-8")
            except OSError as error:
                self.log_error("Unable to read wallpapers: %s", error)
                self.json(500, {"error": "Unable to read the wallpaper folder."})
        elif path == "/auth/discord/start":
            self.discord_start(current)
        elif path == "/auth/discord/callback":
            self.discord_callback(current)
        elif path in ("/", "/index.html"):
            if not current:
                self.redirect("/login")
            else:
                self.file("/index.html")
        elif path == "/login":
            if current:
                self.redirect("/")
            else:
                self.file("/login.html")
        elif path == "/session.js":
            if not current:
                self.json(401, {"error": "Sign in required."})
            else:
                if current["provider"] == "discord":
                    current["settings"] = read_settings(current["id"])
                payload = "window.nextstepSession = " + json.dumps(current).replace("<", "\\u003c") + ";"
                self.send_data(200, payload.encode(), "application/javascript; charset=utf-8")
        elif path == "/api/users":
            if not current or current["role"] != "admin":
                self.json(403, {"error": "Administrator access required."})
            else:
                with connect() as db:
                    rows = db.execute(
                        "SELECT users.id, users.username, users.role, discord_accounts.discord_id, discord_accounts.display_name "
                        "FROM users LEFT JOIN discord_accounts ON discord_accounts.user_id = users.id ORDER BY users.username"
                    ).fetchall()
                self.json(200, {"users": [{"id": row[0], "username": row[1], "role": row[2],
                                           "display_name": (row[4] or "Discord user") if row[3] else row[1]}
                                          for row in rows]})
        elif path == "/api/user-data":
            if not current or current["role"] != "admin":
                self.json(403, {"error": "Administrator access required."})
                return
            ids = parse_qs(urlsplit(self.path).query).get("id", [])
            if len(ids) != 1 or not re.fullmatch(r"[1-9][0-9]{0,17}", ids[0]):
                self.json(400, {"error": "Invalid account."})
                return
            user_id = int(ids[0])
            with connect() as db:
                row = db.execute(
                    "SELECT users.username, users.role, discord_accounts.discord_id, discord_accounts.display_name "
                    "FROM users LEFT JOIN discord_accounts ON discord_accounts.user_id = users.id WHERE users.id = ?", (user_id,)
                ).fetchone()
            if not row:
                self.json(404, {"error": "Account not found."})
            else:
                self.json(200, {"username": (row[3] or "Discord user") if row[2] else row[0], "role": row[1],
                                "files": read_user_files(user_id), "settings": read_settings(user_id)})
        elif path == "/api/chat":
            if not current:
                self.json(401, {"error": "Sign in or enter as a guest to read chat."})
                return
            with connect() as db:
                rows = db.execute(
                    "SELECT chat_messages.id, chat_messages.created, chat_messages.message, users.username, "
                    "discord_accounts.discord_id, discord_accounts.display_name "
                    "FROM chat_messages JOIN users ON users.id = chat_messages.user_id "
                    "LEFT JOIN discord_accounts ON discord_accounts.user_id = users.id "
                    "WHERE chat_messages.created > ? ORDER BY chat_messages.id DESC LIMIT 100",
                    (int(time.time()) - CHAT_RETENTION_SECONDS,),
                ).fetchall()
            self.json(200, {"messages": [
                {"id": row[0], "created": row[1], "message": row[2],
                 "author": (row[5] or "Discord user") if row[4] else row[3]} for row in reversed(rows)
            ]})
        elif path == "/api/settings":
            if not current or current["provider"] != "discord":
                self.json(403, {"error": "Discord account required."})
            else:
                self.json(200, {"settings": read_settings(current["id"])})
        elif path == "/api/files":
            if not current:
                self.json(401, {"error": "Sign in required."})
            elif current["role"] == "guest":
                self.json(403, {"error": "Guest files stay in this browser."})
            else:
                self.json(200, read_user_files(current["id"]))
        elif path in PUBLIC_FILES or path in COMPILER_FILES or path in TEMPLE_FILES:
            self.file(path)
        else:
            self.send_data(404, b"Not found", "text/plain; charset=utf-8")

    def do_POST(self):
        if self.headers.get("Origin") != ORIGIN:
            self.json(403, {"error": "Invalid request origin."})
            return
        if self.headers.get_content_type() != "application/json":
            self.json(415, {"error": "JSON required."})
            return
        path = urlsplit(self.path).path
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0 or length > (MAX_FILES_REQUEST if path in ("/api/files", "/api/settings") else 16384):
                raise ValueError("Invalid request size")
            body = json.loads(self.rfile.read(length))
            if not isinstance(body, dict):
                raise ValueError("Invalid request body")
        except (ValueError, json.JSONDecodeError):
            self.json(400, {"error": "Invalid request."})
            return
        current = session(self.token())
        if path == "/api/login":
            self.login(body)
            return
        if not current:
            self.json(401, {"error": "Sign in required."})
            return
        supplied = self.headers.get("X-CSRF-Token", "")
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", supplied) or not hmac.compare_digest(supplied, current["csrf"]):
            self.json(403, {"error": "Invalid security token."})
            return
        if path == "/api/logout":
            with connect() as db:
                db.execute("DELETE FROM sessions WHERE token_hash = ?", (hashlib.sha256(self.token().encode("ascii")).hexdigest(),))
            self.json(200, {"ok": True}, {"Set-Cookie": self.cookie("", 0)})
        elif path == "/api/users":
            if current["role"] != "admin":
                self.json(403, {"error": "Administrator access required."})
                return
            try:
                add_user(body.get("username"), body.get("password"), body.get("role"))
            except ValueError as error:
                self.json(400, {"error": str(error)})
                return
            except sqlite3.IntegrityError:
                self.json(409, {"error": "Username already exists."})
                return
            self.json(201, {"ok": True})
        elif path == "/api/user-delete":
            if current["role"] != "admin":
                self.json(403, {"error": "Administrator access required."})
                return
            user_id = body.get("id")
            if type(user_id) is not int or user_id < 1 or user_id > 2**63 - 1:
                self.json(400, {"error": "Invalid account."})
                return
            with connect() as db:
                db.execute("BEGIN IMMEDIATE")
                row = db.execute("SELECT role FROM users WHERE id = ?", (user_id,)).fetchone()
                if row and row[0] == "user":
                    db.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
                    db.execute("DELETE FROM user_files WHERE user_id = ?", (user_id,))
                    db.execute("DELETE FROM user_settings WHERE user_id = ?", (user_id,))
                    db.execute("DELETE FROM spotify_tokens WHERE user_id = ?", (user_id,))
                    db.execute("DELETE FROM discord_accounts WHERE user_id = ?", (user_id,))
                    db.execute("DELETE FROM chat_messages WHERE user_id = ?", (user_id,))
                    db.execute("DELETE FROM users WHERE id = ?", (user_id,))
            if not row:
                self.json(404, {"error": "Account not found."})
            elif row[0] != "user":
                self.json(403, {"error": "Administrator accounts cannot be deleted here."})
            else:
                self.json(200, {"ok": True})
        elif path == "/api/chat":
            if current["role"] == "guest":
                self.json(403, {"error": "An account is required to post."})
                return
            message = body.get("message")
            if (not isinstance(message, str) or not 1 <= len(message.strip()) <= 500
                    or any(ord(char) < 32 and char not in "\n\t" for char in message)):
                self.json(400, {"error": "Message must be 1–500 characters."})
                return
            now = int(time.time())
            with connect() as db:
                db.execute("BEGIN IMMEDIATE")
                recent = db.execute(
                    "SELECT COUNT(*), MAX(created) FROM chat_messages WHERE user_id = ? AND created > ?",
                    (current["id"], now - 60),
                ).fetchone()
                if recent[0] >= 20 or (recent[1] is not None and now - recent[1] < 2):
                    limited = True
                else:
                    limited = False
                    db.execute("INSERT INTO chat_messages (user_id, created, message) VALUES (?, ?, ?)",
                               (current["id"], now, message.strip()))
            if limited:
                self.json(429, {"error": "Please slow down before posting again."})
            else:
                self.json(201, {"ok": True})
        elif path == "/api/chat-delete":
            if current["role"] != "admin":
                self.json(403, {"error": "Administrator access required."})
                return
            message_id = body.get("id")
            if type(message_id) is not int or not 1 <= message_id < 2**63:
                self.json(400, {"error": "Invalid message."})
                return
            with connect() as db:
                deleted = db.execute("DELETE FROM chat_messages WHERE id = ?", (message_id,)).rowcount
            self.json(200 if deleted else 404, {"ok": True} if deleted else {"error": "Message not found."})
        elif path == "/api/settings":
            if current["provider"] != "discord":
                self.json(403, {"error": "Discord account required."})
                return
            name, revision, value = body.get("name"), body.get("revision"), body.get("value")
            if (not isinstance(name, str) or name not in SETTING_KEYS or type(revision) is not int
                    or revision < 0 or revision >= 2**63 - 1 or not isinstance(value, str)):
                self.json(400, {"error": "Invalid setting."})
                return
            new_revision = write_setting(current["id"], name, revision, value)
            if new_revision is None:
                self.json(409, {"error": "This setting changed on another device."})
            else:
                self.json(200, {"revision": new_revision})
        elif path in ("/api/spotify/connect", "/api/spotify/refresh", "/api/spotify/disconnect"):
            if current["provider"] != "discord":
                self.json(403, {"error": "Discord account required."})
                return
            if path == "/api/spotify/disconnect":
                with connect() as db:
                    db.execute("DELETE FROM spotify_tokens WHERE user_id = ?", (current["id"],))
                self.json(200, {"ok": True})
                return
            try:
                cipher = spotify_cipher()
            except (ValueError, UnicodeEncodeError):
                self.json(503, {"error": "Spotify secure storage is not configured correctly."})
                return
            if path == "/api/spotify/connect":
                refresh_token = body.get("refresh_token")
                if not isinstance(refresh_token, str) or not 1 <= len(refresh_token) <= 4096:
                    self.json(400, {"error": "Invalid Spotify authorization."})
                    return
                with connect() as db:
                    db.execute(
                        "INSERT INTO spotify_tokens (user_id, ciphertext) VALUES (?, ?) "
                        "ON CONFLICT(user_id) DO UPDATE SET ciphertext = excluded.ciphertext",
                        (current["id"], cipher.encrypt(refresh_token.encode("utf-8"))),
                    )
                self.json(200, {"ok": True})
                return
            expired = False
            try:
                with connect() as db:
                    db.execute("BEGIN IMMEDIATE")
                    row = db.execute("SELECT ciphertext FROM spotify_tokens WHERE user_id = ?", (current["id"],)).fetchone()
                    if row:
                        refresh_token = cipher.decrypt(row[0]).decode("utf-8")
                        try:
                            result = spotify_refresh(refresh_token)
                        except PermissionError:
                            db.execute("DELETE FROM spotify_tokens WHERE user_id = ?", (current["id"],))
                            expired = True
                        else:
                            if result.get("refresh_token"):
                                db.execute("UPDATE spotify_tokens SET ciphertext = ? WHERE user_id = ?",
                                           (cipher.encrypt(result["refresh_token"].encode("utf-8")), current["id"]))
            except (ValueError, UnicodeError, InvalidToken, OSError, urllib.error.URLError, sqlite3.Error):
                self.json(503, {"error": "Spotify connection could not be refreshed. Try again later."})
                return
            if not row:
                self.json(404, {"error": "Spotify is not connected."})
            elif expired:
                self.json(401, {"error": "Spotify authorization expired. Connect again."})
            else:
                self.json(200, {"access_token": result["access_token"], "expires_in": result["expires_in"]})
        elif path == "/api/files":
            if current["role"] == "guest":
                self.json(403, {"error": "Guest files stay in this browser."})
                return
            revision, tree = body.get("revision"), body.get("tree")
            try:
                if type(revision) is not int or revision < 0:
                    raise ValueError("Invalid filesystem revision.")
                validate_tree(tree, current["username"])
            except ValueError as error:
                self.json(400, {"error": str(error)})
                return
            new_revision = write_user_files(current["id"], revision, tree)
            if new_revision is None:
                self.json(409, {"error": "Files changed on another device."})
            else:
                self.json(200, {"revision": new_revision})
        else:
            self.json(404, {"error": "Not found."})

    def cookie(self, token, age):
        secure = "; Secure" if ORIGIN.startswith("https://") else ""
        return f"{COOKIE}={token}; Path=/; Max-Age={age}; HttpOnly; SameSite=Lax{secure}"

    def discord_start(self, current):
        client_id = os.environ.get("DISCORD_CLIENT_ID", "")
        client_secret = os.environ.get("DISCORD_CLIENT_SECRET", "")
        if not client_id or not client_secret:
            self.send_data(503, b"Discord sign-in is not configured.", "text/plain; charset=utf-8")
            return
        if current and current["role"] != "guest":
            self.send_data(409, b"Sign out before switching accounts.", "text/plain; charset=utf-8")
            return
        address = self.headers.get("CF-Connecting-IP", self.client_address[0])
        now = time.monotonic()
        with attempt_lock:
            for key in list(oauth_attempts):
                oauth_attempts[key] = [item for item in oauth_attempts[key] if now - item < 300]
                if not oauth_attempts[key]:
                    del oauth_attempts[key]
            if len(oauth_attempts.get(address, [])) >= 20:
                self.send_data(429, b"Too many Discord sign-in attempts. Try again later.", "text/plain; charset=utf-8")
                return
            oauth_attempts.setdefault(address, []).append(now)
        state = secrets.token_urlsafe(32)
        with connect() as db:
            db.execute("DELETE FROM discord_states WHERE expires <= ?", (int(time.time()),))
            db.execute(
                "INSERT INTO discord_states (state_hash, session_hash, origin, expires) VALUES (?, ?, ?, ?)",
                (token_hash(state), token_hash(self.token()), ORIGIN, int(time.time()) + 600),
            )
        query = urlencode({
            "client_id": client_id, "redirect_uri": ORIGIN + "/auth/discord/callback",
            "response_type": "code", "scope": "identify", "state": state,
        })
        secure = "; Secure" if ORIGIN.startswith("https://") else ""
        state_cookie = f"{OAUTH_COOKIE}={state}; Path=/; Max-Age=600; HttpOnly; SameSite=Lax{secure}"
        self.send_data(303, b"", "text/plain", {
            "Location": "https://discord.com/oauth2/authorize?" + query,
            "Set-Cookie": state_cookie,
        })

    def discord_callback(self, current):
        params = parse_qs(urlsplit(self.path).query, keep_blank_values=True)
        states = params.get("state", [])
        state_cookie = self.cookie_value(OAUTH_COOKIE)
        valid = (len(states) == 1 and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", states[0])
                 and state_cookie and hmac.compare_digest(states[0], state_cookie))
        if valid:
            with connect() as db:
                db.execute("BEGIN IMMEDIATE")
                row = db.execute(
                    "SELECT session_hash, origin, expires FROM discord_states WHERE state_hash = ?",
                    (token_hash(states[0]),),
                ).fetchone()
                if row:
                    db.execute("DELETE FROM discord_states WHERE state_hash = ?", (token_hash(states[0]),))
            valid = bool(row and row[1] == ORIGIN and row[2] > int(time.time())
                         and hmac.compare_digest(row[0], token_hash(self.token()))
                         and (not current or current["role"] == "guest"))
        codes = params.get("code", [])
        issuer = params.get("iss", [])
        valid = (valid and len(codes) == 1 and re.fullmatch(r"[\x21-\x7e]{1,2048}", codes[0])
                 and (not issuer or issuer == ["https://discord.com"]))
        if not valid:
            print("Discord callback rejected: invalid, expired or missing state or authorization code.", file=sys.stderr)
            self.redirect("/?discord=failed" if current else "/login?manual=1&discord=failed")
            return
        try:
            user_id = discord_user(*discord_request(codes[0]))
        except urllib.error.HTTPError as error:
            print(f"Discord authentication failed: provider returned HTTP {error.code}.", file=sys.stderr)
            self.redirect("/?discord=failed" if current else "/login?manual=1&discord=failed")
            return
        except (KeyError, ValueError, OSError, urllib.error.URLError) as error:
            print(f"Discord authentication failed: {type(error).__name__}.", file=sys.stderr)
            self.redirect("/?discord=failed" if current else "/login?manual=1&discord=failed")
            return
        token = create_session(user_id, self.token())
        self.send_data(303, b"", "text/plain", {"Location": "/", "Set-Cookie": self.cookie(token, SESSION_SECONDS)})

    def login(self, body):
        if body.get("guest") is True:
            token = create_session(None, self.token())
            self.json(200, {"ok": True}, {"Set-Cookie": self.cookie(token, SESSION_SECONDS)})
            return
        username, password = body.get("username"), body.get("password")
        if not isinstance(username, str) or not USERNAME.fullmatch(username) or not isinstance(password, str) or len(password) > 256:
            self.json(400, {"error": "Invalid username or password."})
            return
        address = self.headers.get("CF-Connecting-IP", self.client_address[0])
        now = time.monotonic()
        with attempt_lock:
            for key in list(attempts):
                attempts[key] = [item for item in attempts[key] if now - item < 300]
                if not attempts[key]:
                    del attempts[key]
            if len(attempts.get(address, [])) >= 10:
                self.json(429, {"error": "Too many attempts. Try again later."})
                return
            attempts.setdefault(address, []).append(now)
        with connect() as db:
            row = db.execute("SELECT id, password_hash FROM users WHERE username = ?", (username,)).fetchone()
        if row is None:
            hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), b"\0" * 16, ITERATIONS)
            valid = False
        else:
            valid = verify_password(password, row[1])
        if not valid:
            self.json(401, {"error": "Invalid username or password."})
            return
        with attempt_lock:
            attempts.pop(address, None)
        token = create_session(row[0], self.token())
        self.json(200, {"ok": True}, {"Set-Cookie": self.cookie(token, SESSION_SECONDS)})

    def log_message(self, format_string, *args):
        sys.stderr.write(f"{self.address_string()} {self.command} {urlsplit(self.path).path}\n")


def main():
    initialize()
    if sys.argv[1:] == ["--init-admin"]:
        password = sys.stdin.readline().rstrip("\r\n")
        try:
            add_user("admin", password, "admin")
        except (ValueError, sqlite3.IntegrityError) as error:
            print(f"Admin initialization failed: {error}", file=sys.stderr)
            return 1
        print("Admin account initialized.")
        return 0
    if sys.argv[1:]:
        print("Usage: server.py [--init-admin]", file=sys.stderr)
        return 2
    prune_chat()
    stop_cleanup = threading.Event()
    cleanup_thread = threading.Thread(target=chat_cleanup, args=(stop_cleanup,), daemon=True)
    cleanup_thread.start()
    server = ThreadingHTTPServer(("127.0.0.1", int(os.environ.get("NEXTSTEP_PORT", "18765"))), Handler)
    print(f"Serving workspace on {server.server_address[0]}:{server.server_address[1]}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        stop_cleanup.set()
        cleanup_thread.join()
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
