#!/usr/bin/env python3
"""
Calendar Analyzer — local web app and setup wizard.

    python app.py            (or: python3 app.py)

Opens http://localhost:5050 in your browser. The page walks you through
connecting Google Calendar, optionally connecting an AI agent, your settings,
and running an analysis. Only the Python standard library is needed.

Options:  --port N   --no-browser
"""

import argparse
import json
import os
import re
import secrets
import shutil
import sys
import threading
import traceback
import urllib.parse
import webbrowser
import http.server
from datetime import datetime

PROJECT_ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, PROJECT_ROOT)

for _s in (sys.stdout, sys.stderr):  # never crash on consoles that can't print "→" or "…"
    try:
        _s.reconfigure(errors="replace")
    except (AttributeError, ValueError):
        pass

from lib.env import load_dotenv
load_dotenv(os.path.join(PROJECT_ROOT, ".env"))

from lib import google_auth, pipeline
from lib.ai_client import AIClient, AIError, PROVIDERS
from lib.calendar_client import CalendarClient
from lib.config import DEFAULTS, find_config, load_config
from lib.token_manager import TokenManager
from lib.vis_generator import VISUALIZATIONS

TOKEN_FILE = os.path.join(PROJECT_ROOT, "gcal_token.json")
OUTPUTS_DIR = os.path.join(PROJECT_ROOT, "analysis_outputs")
STATIC_DIR = os.path.join(PROJECT_ROOT, "static")
SAMPLE_FILE = os.path.join(PROJECT_ROOT, "samples", "sample_events.json")
SAMPLE_CONFIG = os.path.join(PROJECT_ROOT, "samples", "sample_config.json")
CONFIG_JSON = os.path.join(PROJECT_ROOT, "config.json")
ENV_FILE = os.path.join(PROJECT_ROOT, ".env")

PORT = int(os.environ.get("PORT", "5050"))

# ─── State ───────────────────────────────────────────────────────
state = {
    "ai": None,            # AIClient or None
    "ai_source": "",       # "env" | "ui"
    "ai_error": "",
    "oauth": {},           # state -> PKCE verifier
    "progress": {"status": "idle", "message": "", "percent": 0, "detail": ""},
}
lock = threading.Lock()

try:
    state["ai"] = AIClient.from_env()
    state["ai_source"] = "env" if state["ai"] else ""
except AIError as e:
    state["ai_error"] = f"AI settings in .env/environment are incomplete: {e}"


def redirect_uri() -> str:
    return f"http://localhost:{PORT}/"


def slugify(text: str) -> str:
    text = re.sub(r"[^\w\s-]", "", text.lower().strip())
    return re.sub(r"[\s_-]+", "-", text)[:50].strip("-") or "calendar"


def calendar_client() -> CalendarClient:
    return CalendarClient(TokenManager(TOKEN_FILE))


# ─── Status / settings ───────────────────────────────────────────
def handle_status() -> dict:
    ai = state["ai"]
    return {
        "google": {
            "client_secret": bool(google_auth.find_client_secret(PROJECT_ROOT)),
            "signed_in": os.path.exists(TOKEN_FILE),
            "redirect_uri": redirect_uri(),
        },
        "ai": {
            "connected": bool(ai),
            "source": state["ai_source"],
            "error": state["ai_error"],
            **(ai.describe() if ai else {}),
            "providers": list(PROVIDERS),
        },
        "config_file": os.path.basename(find_config(PROJECT_ROOT) or "") or None,
        "sample_available": os.path.exists(SAMPLE_FILE),
    }


EDITABLE_KEYS = ("owner", "organization", "team_members", "labels", "highlighted", "aliases",
                 "domain_names", "categories", "default_category", "research", "focus", "vis", "analysis")


def handle_get_settings() -> dict:
    cfg = load_config(PROJECT_ROOT)
    return {"settings": {k: cfg[k] for k in EDITABLE_KEYS}, "defaults": {k: DEFAULTS[k] for k in EDITABLE_KEYS}}


def handle_save_settings(body: dict) -> dict:
    settings = body.get("settings") or {}
    clean = {k: settings[k] for k in EDITABLE_KEYS if k in settings}
    # keep per-category domains/organizations/colors that the simple form doesn't edit
    old = {c["name"]: c for c in load_config(PROJECT_ROOT)["categories"]}
    for c in clean.get("categories") or []:
        prev = old.get(c.get("name"), {})
        for key in ("domains", "organizations", "color"):
            if key not in c and prev.get(key):
                c[key] = prev[key]
    with open(CONFIG_JSON, "w", encoding="utf-8") as f:
        json.dump(clean, f, indent=2, ensure_ascii=False)
    load_config(PROJECT_ROOT)  # validate
    return {"saved": True, "file": "config.json"}


# ─── Google ──────────────────────────────────────────────────────
def handle_upload_client_secret(body: dict) -> dict:
    try:
        data = google_auth.validate_client_json(body.get("json", ""))
    except (ValueError, json.JSONDecodeError) as e:
        return {"error": str(e)}
    path = os.path.join(PROJECT_ROOT, "client_secret.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
    return {"saved": True}


def handle_auth_url() -> dict:
    path = google_auth.find_client_secret(PROJECT_ROOT)
    if not path:
        return {"error": "Add your Google OAuth client file first."}
    client = google_auth.load_client(path)
    verifier, challenge = google_auth.new_pkce()
    st = secrets.token_urlsafe(24)
    with lock:
        state["oauth"] = {st: verifier}
    return {"url": google_auth.build_auth_url(client, redirect_uri(), challenge, st)}


def finish_oauth(params: dict) -> str:
    """Handle Google's redirect back to http://localhost:PORT/?code=…&state=…"""
    if "error" in params:
        return f"Google sign-in was cancelled or failed: {params['error'][0]}"
    st, code = params.get("state", [""])[0], params.get("code", [""])[0]
    verifier = state["oauth"].pop(st, None)
    if not verifier:
        return "This sign-in link expired. Please click “Sign in with Google” again."
    client = google_auth.load_client(google_auth.find_client_secret(PROJECT_ROOT))
    try:
        tokens = google_auth.exchange_code(client, code, redirect_uri(), verifier)
    except Exception as e:
        return f"Sign-in failed: {e}"
    google_auth.save_tokens(TOKEN_FILE, tokens)
    return ""


def handle_signout() -> dict:
    if os.path.exists(TOKEN_FILE):
        os.remove(TOKEN_FILE)
    return {"signed_out": True}


def handle_calendars() -> dict:
    if not os.path.exists(TOKEN_FILE):
        return {"error": "Not signed in to Google."}
    return {"calendars": calendar_client().list_calendars()}


# ─── AI ──────────────────────────────────────────────────────────
def handle_ai_models(body: dict) -> dict:
    try:
        return {"models": AIClient.list_models(body.get("provider", ""), body.get("api_key", ""), body.get("base_url", ""))}
    except AIError as e:
        return {"error": str(e)}


def handle_ai_connect(body: dict) -> dict:
    try:
        client = AIClient(body.get("provider", ""), body.get("model", "").strip(),
                          body.get("api_key", "").strip(), body.get("base_url", "").strip())
        client.ping()
    except AIError as e:
        return {"error": str(e)}
    with lock:
        state["ai"], state["ai_source"], state["ai_error"] = client, "ui", ""
    if body.get("save"):
        write_env({"AI_PROVIDER": client.provider, "AI_MODEL": client.model,
                   "AI_API_KEY": client.api_key, "AI_BASE_URL": body.get("base_url", "").strip()})
    return {"connected": True, **client.describe()}


def handle_ai_disconnect(body: dict) -> dict:
    with lock:
        state["ai"], state["ai_source"] = None, ""
    if body.get("forget"):
        write_env({"AI_PROVIDER": None, "AI_MODEL": None, "AI_API_KEY": None, "AI_BASE_URL": None})
    for k in ("AI_PROVIDER", "AI_MODEL", "AI_API_KEY", "AI_BASE_URL"):
        os.environ.pop(k, None)
    return {"connected": False}


def write_env(values: dict):
    """Update (or remove, when value is None) KEY=VALUE lines in .env."""
    lines = []
    if os.path.exists(ENV_FILE):
        with open(ENV_FILE, encoding="utf-8") as f:
            lines = f.read().splitlines()
    keys = set(values)
    lines = [l for l in lines if l.split("=", 1)[0].strip().removeprefix("export ").strip() not in keys]
    lines += [f"{k}={v}" for k, v in values.items() if v]
    with open(ENV_FILE, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    try:
        os.chmod(ENV_FILE, 0o600)
    except OSError:
        pass


# ─── Analysis ────────────────────────────────────────────────────
def set_progress(**kw):
    with lock:
        state["progress"].update(kw)


def _run_analysis(body: dict):
    try:
        sample = body.get("source") == "sample"
        cfg = load_config(PROJECT_ROOT, SAMPLE_CONFIG if sample else None)
        extra = [s.strip() for s in body.get("highlightedOrgs", []) if s.strip()]
        known = {h["name"].lower() for h in cfg["highlighted"]}
        cfg["highlighted"] += [{"name": n, "label": ""} for n in extra if n.lower() not in known]

        if sample:
            with open(SAMPLE_FILE, encoding="utf-8") as f:
                sample = json.load(f)
            events, name = sample["events"], sample.get("calendar_name", "Sample calendar")
            start, end = events[0]["start"][:10], events[-1]["start"][:10]
        else:
            name, start, end = body.get("calendarName", "calendar"), body["startDate"], body["endDate"]
            set_progress(message="Fetching calendar events…", percent=5)
            events = calendar_client().get_events(body["calendarId"], f"{start}T00:00:00Z", f"{end}T23:59:59Z")
        if not events:
            set_progress(status="done", message="No events in that date range.", percent=100)
            return

        slug = slugify(name)
        out = os.path.join(OUTPUTS_DIR, slug)
        meta = pipeline.run(events, cfg, out, ai=state["ai"],
                            progress=lambda **kw: set_progress(**kw),
                            meta={"calendar_name": name, "start_date": start, "end_date": end})
        set_progress(status="done", percent=100, slug=slug,
                     message=f"Done: {meta['meetings_count']} meetings, {meta['organizations_count']} organizations.")
    except Exception as e:
        set_progress(status="error", message=str(e), detail=traceback.format_exc(), percent=0)


def handle_analyze(body: dict) -> dict:
    if state["progress"].get("status") == "running":
        return {"error": "An analysis is already running."}
    if body.get("source") != "sample":
        if not os.path.exists(TOKEN_FILE):
            return {"error": "Sign in to Google first (or use the sample data)."}
        if not (body.get("calendarId") and body.get("startDate") and body.get("endDate")):
            return {"error": "Choose a calendar and a date range."}
    with lock:
        state["progress"] = {"status": "running", "message": "Starting…", "percent": 1, "detail": ""}
    threading.Thread(target=_run_analysis, args=(body,), daemon=True).start()
    return {"started": True}


def handle_analyses() -> dict:
    items = []
    if os.path.isdir(OUTPUTS_DIR):
        for name in os.listdir(OUTPUTS_DIR):
            p = os.path.join(OUTPUTS_DIR, name, "metadata.json")
            if os.path.exists(p):
                with open(p, encoding="utf-8") as f:
                    items.append({"slug": name, **json.load(f)})
    items.sort(key=lambda a: a.get("analyzed_at", ""), reverse=True)
    return {"analyses": items, "visualizations": VISUALIZATIONS}


def handle_delete_analysis(slug: str) -> dict:
    target = os.path.realpath(os.path.join(OUTPUTS_DIR, slug))
    if os.path.dirname(target) != os.path.realpath(OUTPUTS_DIR) or not os.path.isdir(target):
        return {"error": "Not found"}
    shutil.rmtree(target)
    return {"deleted": True}


# ─── HTTP ────────────────────────────────────────────────────────
MIME = {".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "application/javascript",
        ".json": "application/json", ".csv": "text/csv; charset=utf-8", ".md": "text/markdown; charset=utf-8",
        ".png": "image/png", ".svg": "image/svg+xml"}


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path, params = parsed.path, urllib.parse.parse_qs(parsed.query)
        try:
            if path == "/" and ("code" in params or "error" in params):
                err = finish_oauth(params)
                return self._redirect("/?google=" + ("ok" if not err else "error&msg=" + urllib.parse.quote(err)))
            routes = {
                "/api/status": handle_status,
                "/api/settings": handle_get_settings,
                "/api/google/auth-url": handle_auth_url,
                "/api/calendars": handle_calendars,
                "/api/progress": lambda: state["progress"],
                "/api/analyses": handle_analyses,
            }
            if path in routes:
                return self._json(routes[path]())
            if path.startswith("/outputs/"):
                return self._file(os.path.join(OUTPUTS_DIR, urllib.parse.unquote(path[len("/outputs/"):])), OUTPUTS_DIR)
            if path in ("/", ""):
                path = "/index.html"
            return self._file(os.path.join(STATIC_DIR, path.lstrip("/")), STATIC_DIR)
        except Exception as e:
            return self._json({"error": str(e)}, 500)

    def do_POST(self):
        if not self._same_origin():
            return self._json({"error": "Forbidden"}, 403)
        path = urllib.parse.urlparse(self.path).path
        length = int(self.headers.get("Content-Length", 0) or 0)
        try:
            body = json.loads(self.rfile.read(length) or b"{}") if length else {}
        except json.JSONDecodeError:
            return self._json({"error": "Bad JSON"}, 400)
        routes = {
            "/api/settings": handle_save_settings,
            "/api/google/client-secret": handle_upload_client_secret,
            "/api/google/signout": lambda b: handle_signout(),
            "/api/ai/models": handle_ai_models,
            "/api/ai/connect": handle_ai_connect,
            "/api/ai/disconnect": handle_ai_disconnect,
            "/api/analyze": handle_analyze,
        }
        try:
            if path in routes:
                return self._json(routes[path](body))
            m = re.fullmatch(r"/api/analyses/([\w-]+)/delete", path)
            if m:
                return self._json(handle_delete_analysis(m.group(1)))
            return self._json({"error": "Not found"}, 404)
        except Exception as e:
            return self._json({"error": str(e)}, 500)

    def _same_origin(self) -> bool:
        """Block other websites from calling this local API (CSRF)."""
        origin = self.headers.get("Origin")
        if not origin:
            return True
        return origin in (f"http://localhost:{PORT}", f"http://127.0.0.1:{PORT}")

    def _json(self, data, code=200):
        body = json.dumps(data).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _redirect(self, loc):
        self.send_response(302)
        self.send_header("Location", loc)
        self.end_headers()

    def _file(self, file_path, root):
        file_path, root = os.path.realpath(file_path), os.path.realpath(root)
        if os.path.commonpath([file_path, root]) != root:
            return self.send_error(403)
        if not os.path.isfile(file_path):
            return self.send_error(404)
        with open(file_path, "rb") as f:
            content = f.read()
        self.send_response(200)
        self.send_header("Content-Type", MIME.get(os.path.splitext(file_path)[1].lower(), "application/octet-stream"))
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(content)

    def log_message(self, fmt, *args):
        if "/api/progress" not in str(args[0]):
            sys.stderr.write("  " + (fmt % args) + "\n")


def main():
    global PORT
    ap = argparse.ArgumentParser(description="Calendar Analyzer web app")
    ap.add_argument("--port", type=int, default=PORT)
    ap.add_argument("--no-browser", action="store_true")
    args = ap.parse_args()
    PORT = args.port

    os.makedirs(OUTPUTS_DIR, exist_ok=True)
    server = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    server.daemon_threads = True
    url = f"http://localhost:{PORT}"
    print(f"\n  Calendar Analyzer is running at {url}\n  Press Ctrl+C to stop.\n")
    if state["ai_error"]:
        print("  Note:", state["ai_error"])
    if not args.no_browser:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n  Stopped.")
        server.server_close()


if __name__ == "__main__":
    main()
