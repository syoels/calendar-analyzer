#!/usr/bin/env python3
"""
Calendar Analyzer — Local Web Server
=====================================
A self-contained local web application for analyzing Google Calendar data.

USAGE:
    export ANTHROPIC_API_KEY="sk-ant-..."
    python3 app.py

Then open http://localhost:5050 in your browser.

REQUIREMENTS:
    - Python 3.8+ (no external packages needed)
    - gcal_token.json (from gcal_auth.py)
    - client_secret_*.json (from Google Cloud Console)
    - ANTHROPIC_API_KEY environment variable

GOOGLE CALENDAR ACCESS: READ-ONLY (calendar.readonly scope)
"""

import http.server
import json
import os
import sys
import urllib.parse
import traceback
import re
import threading
from datetime import datetime, timedelta
from pathlib import Path

# Add project root to path
PROJECT_ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, PROJECT_ROOT)

from lib.token_manager import TokenManager
from lib.calendar_client import CalendarClient
from lib.analysis_engine import AnalysisEngine
from lib.csv_builder import build_all_csvs
from lib.vis_generator import generate_visualizations

# ─── Configuration ───────────────────────────────────────────────
PORT = 5050
TOKEN_FILE = os.path.join(PROJECT_ROOT, "gcal_token.json")
OUTPUTS_DIR = os.path.join(PROJECT_ROOT, "analysis_outputs")
STATIC_DIR = os.path.join(PROJECT_ROOT, "static")

# ─── Global state ────────────────────────────────────────────────
token_manager = None
calendar_client = None
analysis_engine = None

# Progress tracking for the frontend
progress = {"status": "idle", "message": "", "percent": 0, "detail": ""}


def init_services():
    """Initialize all services."""
    global token_manager, calendar_client, analysis_engine

    # Token manager
    if not os.path.exists(TOKEN_FILE):
        print("ERROR: gcal_token.json not found. Run gcal_auth.py first.")
        sys.exit(1)
    token_manager = TokenManager(TOKEN_FILE)
    calendar_client = CalendarClient(token_manager)
    print(f"Google Calendar: connected (readonly)")

    # Analysis engine
    api_key = os.environ.get("ANTHROPIC_API_KEY", "")
    if not api_key:
        print("WARNING: ANTHROPIC_API_KEY not set. Analysis will fail.")
        print("  Set it with: export ANTHROPIC_API_KEY='sk-ant-...'")
    else:
        analysis_engine = AnalysisEngine(api_key)
        print(f"Claude API: connected")


def slugify(text: str) -> str:
    """Convert text to a filesystem-safe slug."""
    text = text.lower().strip()
    text = re.sub(r'[^\w\s-]', '', text)
    text = re.sub(r'[\s_]+', '-', text)
    text = re.sub(r'-+', '-', text)
    return text[:50]


# ─── API Handlers ────────────────────────────────────────────────
def handle_get_calendars() -> dict:
    """GET /api/calendars — List visible calendars."""
    calendars = calendar_client.list_calendars()
    return {"calendars": calendars}


def _run_analysis(body: dict):
    """Background worker — runs the full analysis pipeline."""
    global progress

    calendar_id = body.get("calendarId", "")
    calendar_name = body.get("calendarName", "calendar")
    start_date = body.get("startDate", "")
    end_date = body.get("endDate", "")
    highlighted_orgs = body.get("highlightedOrgs", [])

    slug = slugify(calendar_name)
    output_dir = os.path.join(OUTPUTS_DIR, slug)
    os.makedirs(output_dir, exist_ok=True)

    try:
        # Step 1: Pull events
        progress = {"status": "running", "message": "Fetching calendar events...", "percent": 10, "detail": ""}
        time_min = f"{start_date}T00:00:00Z"
        time_max = f"{end_date}T23:59:59Z"
        raw_events = calendar_client.get_events(calendar_id, time_min, time_max)
        progress["message"] = f"Fetched {len(raw_events)} events"
        progress["percent"] = 20

        # Save raw events for audit
        raw_path = os.path.join(output_dir, "raw_events.json")
        with open(raw_path, "w", encoding="utf-8") as f:
            json.dump(raw_events, f, indent=2, default=str)

        if not raw_events:
            progress = {"status": "done", "message": "No events found in date range", "percent": 100, "detail": ""}
            return

        # Step 2: Analyze with Claude
        progress = {"status": "running", "message": f"Analyzing {len(raw_events)} meetings with Claude...", "percent": 30, "detail": "This takes 1-3 minutes"}

        owner_email = ""
        team_emails = []
        for event in raw_events[:10]:
            for a in event.get("attendees", []):
                if a.get("self"):
                    owner_email = a.get("email", "")
                    break
            if owner_email:
                break

        analyzed = analysis_engine.analyze_batch(
            raw_events,
            calendar_owner_email=owner_email,
            known_team_emails=team_emails,
        )
        progress["message"] = f"Analyzed {len(analyzed)} meetings"
        progress["percent"] = 60

        # Step 3: Build CSVs
        progress = {"status": "running", "message": "Building CSV files...", "percent": 70, "detail": ""}
        csv_result = build_all_csvs(analyzed, raw_events, output_dir, highlighted_orgs)
        progress["percent"] = 80

        # Step 4: Research organizations (driven by intelligence config)
        progress = {"status": "running", "message": "Researching organizations...", "percent": 82, "detail": ""}
        # TODO: Load trigger_categories from config.yaml → intelligence.trigger_categories
        # Default fallback categories (user should configure in config.yaml)
        research_categories = {"investor", "fund"}
        research_orgs = set()
        for a in analyzed:
            if a.get("category", "").lower() in research_categories:
                research_orgs.add(a.get("organization", ""))
        research_orgs.discard("")
        research_orgs.discard("Unknown")
        research_orgs.discard("Internal")

        org_research = {}
        for org in list(research_orgs)[:20]:
            progress["detail"] = f"Researching {org}..."
            research = analysis_engine.research_org(org)
            org_research[org] = research

        if org_research:
            import csv as csv_mod
            research_path = os.path.join(output_dir, "org_research.csv")
            fieldnames = ["name", "size", "focus_areas", "relevance", "relevant_examples",
                         "typical_engagement", "stage_focus", "notable_info"]
            with open(research_path, "w", newline="", encoding="utf-8") as f:
                writer = csv_mod.DictWriter(f, fieldnames=fieldnames, extrasaction="ignore")
                writer.writeheader()
                for data in org_research.values():
                    writer.writerow(data)
        progress["percent"] = 85

        # Step 5: Generate notes
        progress = {"status": "running", "message": "Generating analytical notes...", "percent": 87, "detail": ""}
        import csv as csv_mod
        with open(csv_result["meetings_path"], encoding="utf-8") as f:
            meetings_list = list(csv_mod.DictReader(f))
        with open(csv_result["organizations_path"], encoding="utf-8") as f:
            orgs_list = list(csv_mod.DictReader(f))

        notes = analysis_engine.generate_notes(meetings_list, orgs_list)
        notes_path = os.path.join(output_dir, "notes.md")
        with open(notes_path, "w", encoding="utf-8") as f:
            f.write(notes)
        progress["percent"] = 90

        # Step 6: Generate visualizations
        progress = {"status": "running", "message": "Generating visualizations...", "percent": 92, "detail": ""}
        generated_vis = generate_visualizations(
            output_dir, csv_result["meetings_path"], org_research
        )
        progress["percent"] = 98

        # Save metadata
        metadata = {
            "calendar_id": calendar_id,
            "calendar_name": calendar_name,
            "start_date": start_date,
            "end_date": end_date,
            "analyzed_at": datetime.now().isoformat(),
            "events_count": len(raw_events),
            "meetings_count": csv_result["meetings_count"],
            "personas_count": csv_result["personas_count"],
            "organizations_count": csv_result["organizations_count"],
            "visualizations": generated_vis,
        }
        with open(os.path.join(output_dir, "metadata.json"), "w") as f:
            json.dump(metadata, f, indent=2)

        progress = {
            "status": "done",
            "message": f"Analysis complete! {csv_result['meetings_count']} meetings, {csv_result['organizations_count']} orgs",
            "percent": 100,
            "detail": "",
            "output_dir": slug,
            "metadata": metadata,
        }

    except Exception as e:
        progress = {"status": "error", "message": str(e), "percent": 0, "detail": traceback.format_exc()}


def handle_analyze(body: dict) -> dict:
    """POST /api/analyze — Kick off analysis in a background thread."""
    global progress

    calendar_id = body.get("calendarId", "")
    start_date = body.get("startDate", "")
    end_date = body.get("endDate", "")

    if not calendar_id or not start_date or not end_date:
        return {"error": "Missing calendarId, startDate, or endDate"}

    if not analysis_engine:
        return {"error": "ANTHROPIC_API_KEY not set. Cannot analyze."}

    if progress.get("status") == "running":
        return {"error": "Analysis already in progress. Wait for it to finish."}

    progress = {"status": "running", "message": "Starting...", "percent": 0, "detail": ""}

    thread = threading.Thread(target=_run_analysis, args=(body,), daemon=True)
    thread.start()

    return {"started": True, "message": "Analysis started. Poll /api/progress for updates."}


def handle_get_progress() -> dict:
    """GET /api/progress — Return current analysis progress."""
    return progress


def handle_list_analyses() -> dict:
    """GET /api/analyses — List completed analyses."""
    analyses = []
    if os.path.exists(OUTPUTS_DIR):
        for name in sorted(os.listdir(OUTPUTS_DIR)):
            meta_path = os.path.join(OUTPUTS_DIR, name, "metadata.json")
            if os.path.exists(meta_path):
                with open(meta_path) as f:
                    meta = json.load(f)
                analyses.append({"slug": name, **meta})
    return {"analyses": analyses}


# ─── HTTP Server ─────────────────────────────────────────────────
class RequestHandler(http.server.BaseHTTPRequestHandler):

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        # API routes
        if path == "/api/calendars":
            self._json_response(handle_get_calendars())
            return
        if path == "/api/progress":
            self._json_response(handle_get_progress())
            return
        if path == "/api/analyses":
            self._json_response(handle_list_analyses())
            return

        # Serve analysis output files (CSVs, vis HTMLs, etc.)
        if path.startswith("/outputs/"):
            file_path = os.path.join(OUTPUTS_DIR, path[9:])
            self._serve_file(file_path)
            return

        # Serve static files
        if path == "/" or path == "":
            path = "/index.html"

        file_path = os.path.join(STATIC_DIR, path.lstrip("/"))
        self._serve_file(file_path)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        # Read body
        content_length = int(self.headers.get("Content-Length", 0))
        body = json.loads(self.rfile.read(content_length)) if content_length > 0 else {}

        if path == "/api/analyze":
            result = handle_analyze(body)
            self._json_response(result)
            return

        self._json_response({"error": "Not found"}, 404)

    def _json_response(self, data: dict, code: int = 200):
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(json.dumps(data).encode())

    def _serve_file(self, file_path: str):
        """Serve a static file with proper MIME type."""
        file_path = os.path.realpath(file_path)

        # Security: prevent directory traversal
        allowed_dirs = [
            os.path.realpath(STATIC_DIR),
            os.path.realpath(OUTPUTS_DIR),
        ]
        if not any(file_path.startswith(d) for d in allowed_dirs):
            self.send_error(403, "Forbidden")
            return

        if not os.path.isfile(file_path):
            self.send_error(404, "File not found")
            return

        # MIME types
        ext = os.path.splitext(file_path)[1].lower()
        mime_types = {
            ".html": "text/html",
            ".css": "text/css",
            ".js": "application/javascript",
            ".json": "application/json",
            ".csv": "text/csv",
            ".md": "text/markdown",
            ".png": "image/png",
            ".svg": "image/svg+xml",
        }
        content_type = mime_types.get(ext, "application/octet-stream")

        with open(file_path, "rb") as f:
            content = f.read()

        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(content)

    def log_message(self, format, *args):
        # Cleaner logging
        if "/api/progress" not in args[0]:  # Don't log progress polls
            print(f"  {args[0]}")


# ─── Main ────────────────────────────────────────────────────────
def main():
    print("=" * 60)
    print("  Calendar Analyzer — Local Web Server")
    print("=" * 60)
    print()

    # Check prerequisites
    if not os.path.exists(TOKEN_FILE):
        print("ERROR: gcal_token.json not found.")
        print("Run: python3 gcal_auth.py")
        sys.exit(1)

    if not os.environ.get("ANTHROPIC_API_KEY"):
        print("WARNING: ANTHROPIC_API_KEY not set.")
        print("Analysis will fail without it.")
        print("Set it: export ANTHROPIC_API_KEY='sk-ant-...'")
        print()

    # Initialize
    init_services()
    os.makedirs(OUTPUTS_DIR, exist_ok=True)

    # Start server (threaded so progress polling works during analysis)
    class ThreadedServer(http.server.ThreadingHTTPServer):
        daemon_threads = True
    server = ThreadedServer(("localhost", PORT), RequestHandler)
    print()
    print(f"  Server running at: http://localhost:{PORT}")
    print(f"  Press Ctrl+C to stop")
    print()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down...")
        server.server_close()


if __name__ == "__main__":
    main()
