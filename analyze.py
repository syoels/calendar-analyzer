#!/usr/bin/env python3
"""
Command-line runner (the web app — `python app.py` — is the easier way in).

Examples:
  python analyze.py --sample                         # fictional demo data
  python analyze.py --list-calendars                 # needs Google sign-in (done once in the web app)
  python analyze.py --calendar primary --from 2026-01 --to 2026-06
  python analyze.py --events my_events.json          # events exported earlier (raw_events.json)
  python analyze.py --rebuild-vis analysis_outputs/my-calendar   # redraw charts after editing CSVs
  Add --no-ai to skip the AI step even if one is configured in .env.
"""

import argparse
import calendar
import json
import os
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, ROOT)

for _s in (sys.stdout, sys.stderr):  # never crash on consoles that can't print "→" or "…"
    try:
        _s.reconfigure(errors="replace")
    except (AttributeError, ValueError):
        pass

from lib.env import load_dotenv
load_dotenv(os.path.join(ROOT, ".env"))

from lib import pipeline
from lib.ai_client import AIClient
from lib.config import load_config

TOKEN_FILE = os.path.join(ROOT, "gcal_token.json")


def client():
    from lib.calendar_client import CalendarClient
    from lib.token_manager import TokenManager
    if not os.path.exists(TOKEN_FILE):
        sys.exit("Not signed in to Google. Run `python app.py` once and connect Google Calendar.")
    return CalendarClient(TokenManager(TOKEN_FILE))


def progress(message="", percent=0, **_):
    print(f"  [{percent:3d}%] {message}")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--sample", action="store_true", help="analyze the fictional sample calendar")
    src.add_argument("--events", help="JSON file of events (a list, or {'events': [...]})")
    src.add_argument("--calendar", help="calendar id to pull from Google ('primary' for your main calendar)")
    src.add_argument("--list-calendars", action="store_true")
    src.add_argument("--rebuild-vis", metavar="DIR", help="regenerate charts from the CSVs in DIR")
    ap.add_argument("--from", dest="start", help="YYYY-MM (with --calendar)")
    ap.add_argument("--to", dest="end", help="YYYY-MM (with --calendar)")
    ap.add_argument("--out", help="output folder (default analysis_outputs/<name>)")
    ap.add_argument("--no-ai", action="store_true", help="rules only, even if an AI is configured")
    ap.add_argument("--config", help="path to a config file (default config.json / config.yaml)")
    a = ap.parse_args()

    sample_cfg = os.path.join(ROOT, "samples", "sample_config.json")
    cfg = load_config(ROOT, a.config or (sample_cfg if a.sample else None))

    if a.list_calendars:
        for c in client().list_calendars():
            print(f"{c['id']}\t{c['summary']}{'  (primary)' if c['primary'] else ''}")
        return
    if a.rebuild_vis:
        print("Rebuilt:", ", ".join(pipeline.rebuild_visualizations(a.rebuild_vis, cfg)))
        return

    if a.sample or a.events:
        path = os.path.join(ROOT, "samples", "sample_events.json") if a.sample else a.events
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        events = data["events"] if isinstance(data, dict) else data
        name = (data.get("calendar_name") if isinstance(data, dict) else None) or os.path.splitext(os.path.basename(path))[0]
        start, end = events[0]["start"][:10], events[-1]["start"][:10]
    else:
        if not (a.start and a.end):
            ap.error("--calendar needs --from YYYY-MM and --to YYYY-MM")
        y, m = map(int, a.end.split("-"))
        start, end = f"{a.start}-01", f"{a.end}-{calendar.monthrange(y, m)[1]:02d}"
        print(f"Fetching {a.calendar} {start} → {end} …")
        events = client().get_events(a.calendar, f"{start}T00:00:00Z", f"{end}T23:59:59Z")
        name = a.calendar

    ai = None if a.no_ai else AIClient.from_env()
    print(f"{len(events)} events · AI: {ai.provider + ' / ' + ai.model if ai else 'off'}")
    from app import slugify  # same folder naming as the web app
    out = a.out or os.path.join(ROOT, "analysis_outputs", slugify(name))
    meta = pipeline.run(events, cfg, out, ai=ai, progress=progress,
                        meta={"calendar_name": name, "start_date": start, "end_date": end})
    print(f"\nDone: {meta['meetings_count']} meetings, {meta['organizations_count']} organizations → {out}")
    print(f"Open {os.path.join(out, 'vis', '1-relationship-timeline', 'index.html')}")


if __name__ == "__main__":
    main()
