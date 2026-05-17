#!/usr/bin/env python3
"""
Google Calendar Read-Only Event Puller
=======================================
Pulls events from a chosen calendar. Outputs both CSV and JSON so that
Claude (in Cowork) can analyze the raw data directly.

READS ONLY — uses calendar.readonly scope.

USAGE:
  python3 gcal_pull.py                    # Interactive: lists calendars, asks which one
  python3 gcal_pull.py 3                  # Pull calendar #3 (from the list)
  python3 gcal_pull.py 3 2025-10 2026-04  # Pull calendar #3, Oct 2025 – Apr 2026
"""

import json
import urllib.request
import urllib.parse
import urllib.error
import csv
import os
import sys
from datetime import datetime

# ─── Configuration ───────────────────────────────────────────────
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
TOKEN_FILE = os.path.join(SCRIPT_DIR, "gcal_token.json")
OUTPUT_CSV = os.path.join(SCRIPT_DIR, "gcal_events.csv")
OUTPUT_JSON = os.path.join(SCRIPT_DIR, "gcal_events.json")

# Default date range
DEFAULT_TIME_MIN = "2025-10-01T00:00:00Z"
DEFAULT_TIME_MAX = "2026-12-31T23:59:59Z"

# ─── Token management ───────────────────────────────────────────
def load_tokens():
    with open(TOKEN_FILE) as f:
        return json.load(f)

def save_tokens(tokens):
    with open(TOKEN_FILE, "w") as f:
        json.dump(tokens, f, indent=2)

def refresh_access_token(tokens):
    data = urllib.parse.urlencode({
        "client_id": tokens["client_id"],
        "client_secret": tokens["client_secret"],
        "refresh_token": tokens["refresh_token"],
        "grant_type": "refresh_token",
    }).encode()
    req = urllib.request.Request(tokens["token_uri"], data=data, method="POST")
    req.add_header("Content-Type", "application/x-www-form-urlencoded")
    with urllib.request.urlopen(req) as resp:
        new_tokens = json.loads(resp.read())
    tokens["access_token"] = new_tokens["access_token"]
    scope = new_tokens.get("scope", tokens.get("scope", ""))
    if "calendar.readonly" not in scope:
        print("ERROR: Scope changed! Aborting.")
        sys.exit(1)
    save_tokens(tokens)
    return tokens

def api_get(url, tokens):
    req = urllib.request.Request(url)
    req.add_header("Authorization", f"Bearer {tokens['access_token']}")
    try:
        with urllib.request.urlopen(req) as resp:
            return json.loads(resp.read()), tokens
    except urllib.error.HTTPError as e:
        if e.code == 401:
            tokens = refresh_access_token(tokens)
            req = urllib.request.Request(url)
            req.add_header("Authorization", f"Bearer {tokens['access_token']}")
            with urllib.request.urlopen(req) as resp:
                return json.loads(resp.read()), tokens
        else:
            print(f"API error {e.code}: {e.read().decode()}")
            raise

# ─── List calendars ──────────────────────────────────────────────
def list_calendars(tokens):
    result, tokens = api_get(
        "https://www.googleapis.com/calendar/v3/users/me/calendarList",
        tokens
    )
    calendars = []
    print("\n" + "=" * 70)
    print("CALENDARS VISIBLE TO YOUR ACCOUNT")
    print("=" * 70)
    for i, cal in enumerate(result.get("items", [])):
        role = cal.get("accessRole", "?")
        summary = cal.get("summary", "?")
        cal_id = cal.get("id", "?")
        primary = cal.get("primary", False)
        marker = " *YOUR PRIMARY*" if primary else ""
        print(f"\n  [{i+1}] {summary}{marker}")
        print(f"      Role: {role}")
        print(f"      ID: {cal_id}")
        calendars.append({
            "id": cal_id,
            "summary": summary,
            "role": role,
            "primary": primary,
        })
    print("\n" + "=" * 70)
    return calendars, tokens

# ─── Pull events from a calendar ────────────────────────────────
def pull_events(cal_id, cal_name, tokens, time_min, time_max):
    events = []
    page_token = None

    while True:
        params = {
            "timeMin": time_min,
            "timeMax": time_max,
            "maxResults": 250,
            "singleEvents": "true",
            "orderBy": "startTime",
        }
        if page_token:
            params["pageToken"] = page_token

        url = (
            f"https://www.googleapis.com/calendar/v3/calendars/"
            f"{urllib.parse.quote(cal_id, safe='')}/events?"
            f"{urllib.parse.urlencode(params)}"
        )

        result, tokens = api_get(url, tokens)

        for event in result.get("items", []):
            start = event.get("start", {})
            start_dt = start.get("dateTime", start.get("date", ""))

            end = event.get("end", {})
            end_dt = end.get("dateTime", end.get("date", ""))

            attendees = event.get("attendees", [])
            attendee_list = []
            for a in attendees:
                email = a.get("email", "")
                name = a.get("displayName", "")
                status = a.get("responseStatus", "")
                organizer_flag = a.get("organizer", False)
                is_self = a.get("self", False)
                entry = f"{name} <{email}>" if name else email
                if organizer_flag:
                    entry += " [organizer]"
                if is_self:
                    entry += " [self]"
                if status:
                    entry += f" ({status})"
                attendee_list.append(entry)

            creator = event.get("creator", {})
            creator_str = creator.get("displayName", creator.get("email", ""))

            organizer = event.get("organizer", {})
            organizer_str = organizer.get("displayName", organizer.get("email", ""))

            events.append({
                "calendar": cal_name,
                "start": start_dt,
                "end": end_dt,
                "title": event.get("summary", ""),
                "description": (event.get("description", "") or "")[:500],
                "location": event.get("location", ""),
                "creator": creator_str,
                "organizer": organizer_str,
                "attendees": "; ".join(attendee_list),
                "attendee_count": len(attendees),
                "status": event.get("status", ""),
                "hangout_link": event.get("hangoutLink", ""),
                "html_link": event.get("htmlLink", ""),
                "event_id": event.get("id", ""),
            })

        page_token = result.get("nextPageToken")
        if not page_token:
            break

    return events, tokens

# ─── Main ────────────────────────────────────────────────────────
def main():
    if not os.path.exists(TOKEN_FILE):
        print("ERROR: No token file found. Run gcal_auth.py first.")
        sys.exit(1)

    tokens = load_tokens()

    # Verify readonly scope
    scope = tokens.get("scope", "")
    if "calendar.readonly" not in scope:
        print(f"ERROR: Token scope is '{scope}' — expected calendar.readonly")
        sys.exit(1)
    print(f"Token scope: {scope} (READ-ONLY)")

    # List calendars
    calendars, tokens = list_calendars(tokens)

    if not calendars:
        print("No calendars found!")
        sys.exit(1)

    # Pick calendar — from CLI arg or interactive
    cal_index = None
    if len(sys.argv) >= 2:
        try:
            cal_index = int(sys.argv[1]) - 1
        except ValueError:
            pass

    if cal_index is None:
        print("\nWhich calendar to pull? Enter number:")
        choice = input("> ").strip()
        cal_index = int(choice) - 1

    if cal_index < 0 or cal_index >= len(calendars):
        print("Invalid calendar number.")
        sys.exit(1)

    selected = calendars[cal_index]

    # Date range — from CLI args or defaults
    time_min = DEFAULT_TIME_MIN
    time_max = DEFAULT_TIME_MAX

    if len(sys.argv) >= 4:
        # Parse YYYY-MM format
        start_month = sys.argv[2]  # e.g. 2025-10
        end_month = sys.argv[3]    # e.g. 2026-04
        time_min = f"{start_month}-01T00:00:00Z"
        # End of the end month: go to next month's 1st
        parts = end_month.split("-")
        y, m = int(parts[0]), int(parts[1])
        if m == 12:
            y += 1
            m = 1
        else:
            m += 1
        time_max = f"{y:04d}-{m:02d}-01T00:00:00Z"
    elif cal_index is not None and len(sys.argv) < 4:
        # Interactive date range
        print(f"\nDate range (default: {DEFAULT_TIME_MIN[:10]} to {DEFAULT_TIME_MAX[:10]})")
        print("Enter start month (YYYY-MM) or press Enter for default:")
        start_input = input("> ").strip()
        if start_input:
            time_min = f"{start_input}-01T00:00:00Z"
            print("Enter end month (YYYY-MM):")
            end_input = input("> ").strip()
            parts = end_input.split("-")
            y, m = int(parts[0]), int(parts[1])
            if m == 12:
                y += 1
                m = 1
            else:
                m += 1
            time_max = f"{y:04d}-{m:02d}-01T00:00:00Z"

    print(f"\nPulling: {selected['summary']}")
    print(f"Range:   {time_min[:10]} → {time_max[:10]}")

    events, tokens = pull_events(selected["id"], selected["summary"], tokens, time_min, time_max)

    # Sort by start time
    events.sort(key=lambda e: e["start"])

    if events:
        # Write CSV
        fieldnames = [
            "calendar", "start", "end", "title", "description", "location",
            "creator", "organizer", "attendees", "attendee_count",
            "status", "hangout_link", "html_link", "event_id"
        ]
        with open(OUTPUT_CSV, "w", newline="", encoding="utf-8") as f:
            writer = csv.DictWriter(f, fieldnames=fieldnames)
            writer.writeheader()
            writer.writerows(events)

        # Write JSON (for Claude to analyze)
        with open(OUTPUT_JSON, "w", encoding="utf-8") as f:
            json.dump({
                "calendar_name": selected["summary"],
                "calendar_id": selected["id"],
                "date_range": {"start": time_min[:10], "end": time_max[:10]},
                "pulled_at": datetime.now().isoformat(),
                "event_count": len(events),
                "events": events,
            }, f, indent=2, default=str)

        print(f"\n{'=' * 70}")
        print(f"DONE: {len(events)} events saved")
        print(f"  CSV:  {OUTPUT_CSV}")
        print(f"  JSON: {OUTPUT_JSON}")
        print(f"{'=' * 70}")
        print(f"\nNext: go to Cowork and say 'Analyze gcal_events.json'")
    else:
        print("\nNo events found in the selected date range.")


if __name__ == "__main__":
    main()
