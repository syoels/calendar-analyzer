"""
Google Calendar Client — READ ONLY.
Uses calendar.readonly scope exclusively. No write methods exist.
"""

import json
import urllib.request
import urllib.parse
import urllib.error
from typing import List, Optional


API_BASE = "https://www.googleapis.com/calendar/v3"


class CalendarClient:
    def __init__(self, token_manager):
        self.tm = token_manager

    def _get(self, url: str) -> dict:
        """Make authenticated GET request with auto-refresh on 401."""
        req = urllib.request.Request(url)
        for k, v in self.tm.get_headers().items():
            req.add_header(k, v)
        try:
            with urllib.request.urlopen(req) as resp:
                return json.loads(resp.read())
        except urllib.error.HTTPError as e:
            if e.code == 401:
                self.tm._do_refresh()
                req = urllib.request.Request(url)
                for k, v in self.tm.get_headers().items():
                    req.add_header(k, v)
                with urllib.request.urlopen(req) as resp:
                    return json.loads(resp.read())
            raise

    def list_calendars(self) -> List[dict]:
        """List all visible calendars."""
        result = self._get(f"{API_BASE}/users/me/calendarList")
        calendars = []
        for cal in result.get("items", []):
            calendars.append({
                "id": cal.get("id", ""),
                "summary": cal.get("summary", ""),
                "description": cal.get("description", ""),
                "accessRole": cal.get("accessRole", ""),
                "primary": cal.get("primary", False),
                "backgroundColor": cal.get("backgroundColor", ""),
            })
        return calendars

    def get_events(self, calendar_id: str, time_min: str, time_max: str) -> List[dict]:
        """
        Fetch all events from a calendar within a date range.

        Args:
            calendar_id: Calendar ID (email or 'primary')
            time_min: ISO 8601 datetime (e.g., '2025-10-01T00:00:00Z')
            time_max: ISO 8601 datetime (e.g., '2026-04-30T23:59:59Z')

        Returns:
            List of event dicts with structured attendee data.
        """
        events = []
        page_token = None

        while True:
            params = {
                "timeMin": time_min,
                "timeMax": time_max,
                "maxResults": "250",
                "singleEvents": "true",
                "orderBy": "startTime",
            }
            if page_token:
                params["pageToken"] = page_token

            encoded_cal_id = urllib.parse.quote(calendar_id, safe="")
            url = f"{API_BASE}/calendars/{encoded_cal_id}/events?{urllib.parse.urlencode(params)}"

            result = self._get(url)

            for event in result.get("items", []):
                events.append(self._parse_event(event))

            page_token = result.get("nextPageToken")
            if not page_token:
                break

        return events

    def _parse_event(self, event: dict) -> dict:
        """Parse a raw Google Calendar event into a clean structure."""
        start = event.get("start", {})
        end = event.get("end", {})

        attendees = []
        for a in event.get("attendees", []):
            attendees.append({
                "email": a.get("email", ""),
                "name": a.get("displayName", ""),
                "response": a.get("responseStatus", ""),
                "organizer": a.get("organizer", False),
                "self": a.get("self", False),
            })

        creator = event.get("creator", {})
        organizer = event.get("organizer", {})

        return {
            "event_id": event.get("id", ""),
            "title": event.get("summary", ""),
            "start": start.get("dateTime", start.get("date", "")),
            "end": end.get("dateTime", end.get("date", "")),
            "location": event.get("location", ""),
            "description": (event.get("description", "") or "")[:1000],
            "creator_email": creator.get("email", ""),
            "creator_name": creator.get("displayName", ""),
            "organizer_email": organizer.get("email", ""),
            "organizer_name": organizer.get("displayName", ""),
            "attendees": attendees,
            "attendee_count": len(attendees),
            "status": event.get("status", ""),
            "hangout_link": event.get("hangoutLink", ""),
            "html_link": event.get("htmlLink", ""),
            "recurring_event_id": event.get("recurringEventId", ""),
        }
