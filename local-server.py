#!/usr/bin/env python3
"""Local test server for the Punch Out Time Panel.

Serves the site from ./public and provides the same /api/employees endpoint
as the Cloudflare version, saving the employee list to local-data.json.
Phones on the same Wi-Fi can open it using the address printed at start-up.

    python local-server.py              (port 8080)
    python local-server.py --port 9000

The admin password is read from ADMIN_PASSWORD (environment variable) or from
the file .dev.vars next to this script. If neither exists, a random password is
created and saved to .dev.vars.
"""
import argparse
import hashlib
import hmac
import json
import os
import secrets
import socket
import threading
import time
import uuid
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT / "public"
DEV_VARS = ROOT / ".dev.vars"
MAX_BODY = 256 * 1024
MAX_EMPLOYEES = 1000
TITLES = {"Sh.", "Sm.", "Ms.", "Dr.", ""}
LOCK = threading.Lock()


def load_password():
    if os.environ.get("ADMIN_PASSWORD"):
        return os.environ["ADMIN_PASSWORD"]
    if DEV_VARS.exists():
        for line in DEV_VARS.read_text(encoding="utf-8").splitlines():
            key, sep, value = line.partition("=")
            if sep and key.strip() == "ADMIN_PASSWORD" and value.strip():
                return value.strip().strip('"').strip("'")
    password = secrets.token_hex(3)
    DEV_VARS.write_text(f"ADMIN_PASSWORD={password}\n", encoding="utf-8")
    return password


def clean_text(v, limit):
    if not isinstance(v, str):
        return ""
    v = "".join(" " if ord(c) < 32 or ord(c) == 127 else c for c in v)
    return " ".join(v.split())[:limit]


def validate(body):
    employees_in = body.get("employees")
    if not isinstance(employees_in, list):
        raise ApiError(400, "employees must be a list")
    if len(employees_in) > MAX_EMPLOYEES:
        raise ApiError(400, "Too many employees")
    ids, employees = set(), []
    for e in employees_in:
        e = e if isinstance(e, dict) else {}
        name = clean_text(e.get("name"), 80)
        if not name:
            raise ApiError(400, "Every employee needs a name")
        emp_id = clean_text(e.get("id"), 40)
        if not emp_id or emp_id in ids:
            emp_id = str(uuid.uuid4())
        ids.add(emp_id)
        out = {"id": emp_id, "title": e.get("title") if e.get("title") in TITLES else "Sh.", "name": name}
        match = clean_text(e.get("match"), 120)
        if match:
            out["match"] = match
        employees.append(out)
    ignored, seen = [], set()
    for s in body.get("ignored") or []:
        s = clean_text(s, 120)
        if s and s not in seen:
            seen.add(s)
            ignored.append(s)
    return employees, ignored[:MAX_EMPLOYEES]


def _int_in(lo, hi):
    return lambda v: isinstance(v, int) and not isinstance(v, bool) and lo <= v <= hi


def _colour(v):
    return isinstance(v, str) and len(v) == 7 and v[0] == "#" and all(c in "0123456789abcdefABCDEF" for c in v[1:])


# Image settings shared by every device (same rules as functions/api/employees.js).
SETTING_RULES = {
    "title": lambda v: isinstance(v, str) and v.strip() != "" and len(v) <= 60,
    "addHours": _int_in(0, 23),
    "addMinutes": _int_in(0, 59),
    "seconds": lambda v: v in ("ignore", "roundup"),
    "columns": _int_in(1, 4),
    "nameCase": lambda v: v in ("asis", "upper", "title"),
    "bg": _colour,
    "fg": _colour,
    "line": _colour,
    "showDate": lambda v: isinstance(v, bool),
    "hideAbsent": lambda v: isinstance(v, bool),
}


def clean_settings(raw):
    if not isinstance(raw, dict):
        return {}
    return {k: raw[k] for k, ok in SETTING_RULES.items() if k in raw and ok(raw[k])}


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".css": "text/css",
        ".html": "text/html",
        ".svg": "image/svg+xml",
        ".json": "application/json",
        ".woff2": "font/woff2",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(PUBLIC), **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        print(f"  {self.client_address[0]}  {fmt % args}")

    # --- API -----------------------------------------------------------
    def is_api(self):
        return self.path.split("?", 1)[0] == "/api/employees"

    def send_json(self, status, data):
        raw = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def read_body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_BODY:
            raise ApiError(413, "Request too large")
        try:
            return json.loads(self.rfile.read(length) or b"{}")
        except ValueError:
            raise ApiError(400, "Invalid JSON")

    def require_admin(self, body):
        given = body.get("password") if isinstance(body.get("password"), str) else ""
        a = hashlib.sha256(given.encode()).digest()
        b = hashlib.sha256(self.server.password.encode()).digest()
        if not given or not hmac.compare_digest(a, b):
            time.sleep(1)
            raise ApiError(401, "Wrong password")

    def read_state(self):
        try:
            return json.loads(self.server.data_file.read_text(encoding="utf-8"))
        except (FileNotFoundError, ValueError):
            return {"employees": None, "ignored": [], "settings": {}, "updatedAt": None}

    def write_state(self, data):
        tmp = self.server.data_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, self.server.data_file)

    def api(self, method):
        try:
            if method == "GET":
                with LOCK:
                    return self.send_json(200, self.read_state())
            body = self.read_body()
            if not isinstance(body, dict):
                raise ApiError(400, "Invalid request")
            self.require_admin(body)
            if method == "POST":
                return self.send_json(200, {"ok": True})
            employees, ignored = validate(body)
            with LOCK:
                current = self.read_state()
                if body.get("base") != current.get("updatedAt"):
                    return self.send_json(409, {"error": "conflict", "current": current})
                nxt = {
                    "employees": employees,
                    "ignored": ignored,
                    "settings": clean_settings(body["settings"] if "settings" in body else current.get("settings")),
                    "updatedAt": max(int(time.time() * 1000), (current.get("updatedAt") or 0) + 1),
                }
                self.write_state(nxt)
            return self.send_json(200, nxt)
        except ApiError as err:
            return self.send_json(err.status, {"error": str(err)})

    def do_GET(self):
        if self.is_api():
            return self.api("GET")
        return super().do_GET()

    def do_HEAD(self):
        if self.is_api():
            return self.send_json(405, {"error": "Method not allowed"})
        return super().do_HEAD()

    def do_POST(self):
        if self.is_api():
            return self.api("POST")
        self.send_json(405, {"error": "Method not allowed"})

    def do_PUT(self):
        if self.is_api():
            return self.api("PUT")
        self.send_json(405, {"error": "Method not allowed"})


def lan_addresses():
    """The PC's address on the Wi-Fi/LAN. Virtual adapters (WSL, Hyper-V, VPN)
    also have addresses, but a phone cannot reach those, so the address of the
    network route is used when it can be found."""
    usable = lambda ip: not ip.startswith(("127.", "169.254."))
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))  # picks the outgoing interface; no packet is sent
            ip = s.getsockname()[0]
            if usable(ip):
                return [ip]
    except OSError:
        pass
    try:
        return sorted({info[4][0] for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET) if usable(info[4][0])})
    except OSError:
        return []


def main():
    parser = argparse.ArgumentParser(description="Local test server for the Punch Out Time Panel")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--data", default=str(ROOT / "local-data.json"), help="where to save the employee list")
    args = parser.parse_args()

    server = ThreadingHTTPServer(("0.0.0.0", args.port), Handler)
    server.password = load_password()
    server.data_file = Path(args.data)

    print("\n  Punch Out Time Panel - local test server\n")
    print(f"  On this PC:      http://localhost:{args.port}")
    for ip in lan_addresses():
        print(f"  On your phone:   http://{ip}:{args.port}   (same Wi-Fi)")
    print(f"\n  Admin password:  {server.password}   (change it in {DEV_VARS.name})")
    print(f"  Employee list:   {server.data_file}")
    print("\n  Press Ctrl+C to stop.\n")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n  Stopped.")


if __name__ == "__main__":
    main()
