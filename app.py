#!/usr/bin/env python3
"""
Calendar Analyzer — run it on this computer.

    python app.py            (or: python3 app.py)

Serves the web app in web/ at http://localhost:5050 and opens it in your browser.
The app itself runs entirely in the browser (the same page works on phones when
hosted, e.g. on GitHub Pages); this script is only a tiny local web server.
Only the Python standard library is needed.

Options:  --port N   --no-browser
"""

import argparse
import functools
import http.server
import os
import sys
import threading
import webbrowser

ROOT = os.path.dirname(os.path.abspath(__file__))
WEB_DIR = os.path.join(ROOT, "web")
DEFAULT_PORT = int(os.environ.get("PORT", "5050"))

# Explicit types: some systems map .js to text/plain, which browsers refuse for modules.
TYPES = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".webmanifest": "application/manifest+json",
    ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".md": "text/markdown; charset=utf-8",
    ".txt": "text/plain; charset=utf-8", "": "application/octet-stream",
}


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = TYPES

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        super().end_headers()

    def list_directory(self, path):  # never show folder listings
        self.send_error(404)
        return None

    def do_POST(self):
        self.send_error(405)

    def log_message(self, fmt, *args):
        if os.environ.get("CA_QUIET"):
            return
        sys.stderr.write("  " + (fmt % args) + "\n")


def make_server(port: int = DEFAULT_PORT, host: str = "127.0.0.1"):
    handler = functools.partial(Handler, directory=WEB_DIR)
    server = http.server.ThreadingHTTPServer((host, port), handler)
    server.daemon_threads = True
    return server


def main():
    for s in (sys.stdout, sys.stderr):  # never crash on consoles that can't print some characters
        try:
            s.reconfigure(errors="replace")
        except (AttributeError, ValueError):
            pass
    ap = argparse.ArgumentParser(description="Serve Calendar Analyzer on this computer")
    ap.add_argument("--port", type=int, default=DEFAULT_PORT)
    ap.add_argument("--no-browser", action="store_true")
    args = ap.parse_args()

    server = make_server(args.port)
    url = f"http://localhost:{args.port}/"
    print(f"\n  Calendar Analyzer is running at {url}\n"
          f"  For Google sign-in, add {url.rstrip('/')} as an Authorized JavaScript origin\n"
          f"  and {url} as an Authorized redirect URI of your OAuth client.\n"
          f"  Press Ctrl+C to stop.\n")
    if not args.no_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n  Stopped.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
