#!/usr/bin/env python3
"""Local test server for the Punch Out Time Panel.

Serves the site in ./docs so it can be tried on this PC and on a phone on the
same Wi-Fi, before it goes live on GitHub Pages.

    python local-server.py              (port 8080)
    python local-server.py --port 9000
"""
import argparse
import socket
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

SITE = Path(__file__).resolve().parent / "docs"


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".css": "text/css",
        ".html": "text/html",
        ".woff2": "font/woff2",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(SITE), **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")  # always show the latest files
        super().end_headers()

    def log_message(self, fmt, *args):
        print(f"  {self.client_address[0]}  {fmt % args}")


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
    args = parser.parse_args()

    server = ThreadingHTTPServer(("0.0.0.0", args.port), Handler)
    print("\n  Punch Out Time Panel - local test server\n")
    print(f"  On this PC:     http://localhost:{args.port}")
    for ip in lan_addresses():
        print(f"  On your phone:  http://{ip}:{args.port}   (phone on the same Wi-Fi)")
    print("\n  Keep this window open while testing. Close it (or press Ctrl+C) to stop.\n")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n  Stopped.")


if __name__ == "__main__":
    main()
