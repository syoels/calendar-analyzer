"""
CSV Builder — Converts analyzed events into meetings.csv, personas.csv, organizations.csv.
Follows the schema from SKILL.md.
"""

import csv
import os
from typing import List, Dict
from collections import Counter, defaultdict


# Highlighted organizations (loaded from config.yaml at runtime)
KNOWN_HIGHLIGHTED_ORGS = []


def build_all_csvs(analyzed_events: List[dict], raw_events: List[dict],
                   output_dir: str, highlighted_orgs: List[str] = None):
    """
    Build all 3 CSVs from analyzed event data.

    Args:
        analyzed_events: List of analysis dicts from AnalysisEngine
        raw_events: List of raw event dicts from CalendarClient
        output_dir: Directory to write CSVs into
        highlighted_orgs: List of org names to visually highlight (from config.yaml)
    """
    if highlighted_orgs is None:
        highlighted_orgs = KNOWN_HIGHLIGHTED_ORGS

    os.makedirs(output_dir, exist_ok=True)

    # Merge raw events with analysis
    meetings = []
    for raw, analysis in zip(raw_events, analyzed_events):
        meeting = _build_meeting_row(raw, analysis, highlighted_orgs)
        meetings.append(meeting)

    # Sort by timestamp
    meetings.sort(key=lambda m: m["timestamp"])

    # Deduplicate
    meetings = _deduplicate(meetings)

    # Count org and persona meetings
    org_counts = Counter(m["organization"] for m in meetings)
    persona_counts = Counter()
    for m in meetings:
        for p in m["persona"].split(";"):
            p = p.strip()
            if p:
                persona_counts[p] += 1

    for m in meetings:
        m["organization_meetings_count"] = str(org_counts.get(m["organization"], "n/a"))
        m["persona_meetings_count"] = "n/a"  # simplified

    # Write meetings.csv
    meetings_path = os.path.join(output_dir, "meetings.csv")
    _write_meetings_csv(meetings, meetings_path)

    # Build and write personas.csv
    personas = _build_personas(meetings, highlighted_orgs)
    personas_path = os.path.join(output_dir, "personas.csv")
    _write_personas_csv(personas, personas_path)

    # Build and write organizations.csv
    organizations = _build_organizations(meetings, highlighted_orgs)
    orgs_path = os.path.join(output_dir, "organizations.csv")
    _write_organizations_csv(organizations, orgs_path)

    return {
        "meetings_count": len(meetings),
        "personas_count": len(personas),
        "organizations_count": len(organizations),
        "meetings_path": meetings_path,
        "personas_path": personas_path,
        "organizations_path": orgs_path,
    }


def _build_meeting_row(raw: dict, analysis: dict, highlighted_orgs: List[str]) -> dict:
    """Build a single meeting row."""
    org = analysis.get("organization", "Unknown")
    is_prev = org.lower() in [pi.lower() for pi in highlighted_orgs]

    # Parse timestamp
    start = raw.get("start", "")
    # Convert ISO to our format: YYYY-MM-DD HH:MM
    timestamp = start[:16].replace("T", " ") if "T" in start else start[:10] + " 00:00"

    return {
        "timestamp": timestamp,
        "organization": org,
        "persona": analysis.get("personas", ""),
        "title": analysis.get("title_clean", raw.get("title", "")),
        "estimated_purpose": analysis.get("estimated_purpose", ""),
        "organization_meetings_count": "n/a",
        "persona_meetings_count": "n/a",
        "extra_details": analysis.get("extra_details", ""),
        "is_highlighted": str(is_prev).lower(),
        "confidence": analysis.get("confidence", "unknown"),
        "category": analysis.get("category", "Other"),
        "event_id": raw.get("event_id", ""),
    }


def _deduplicate(meetings: List[dict]) -> List[dict]:
    """Remove duplicate meetings based on date+org or date+title."""
    seen = set()
    deduped = []

    for m in meetings:
        date = m["timestamp"][:10]
        org = m["organization"].lower()
        title = m["title"].lower()

        # Allow multiple internal/personal meetings on same day
        if org in ("internal", "personal") or org == getattr(build_all_csvs, '_company_name', 'internal').lower():
            key = f"{date}|{org}|{m['timestamp']}"
        else:
            key = f"{date}|{org}"

        if key not in seen:
            seen.add(key)
            deduped.append(m)

    return deduped


def _write_meetings_csv(meetings: List[dict], path: str):
    """Write meetings.csv."""
    fieldnames = [
        "timestamp", "organization", "persona", "title", "estimated_purpose",
        "organization_meetings_count", "persona_meetings_count", "extra_details",
        "is_highlighted", "confidence"
    ]
    with open(path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(meetings)


def _build_personas(meetings: List[dict], highlighted_orgs: List[str]) -> List[dict]:
    """Extract unique personas from meetings."""
    persona_map = {}

    for m in meetings:
        org = m["organization"]
        is_prev = org.lower() in [pi.lower() for pi in highlighted_orgs]

        for name in m["persona"].split(";"):
            name = name.strip()
            if not name:
                continue

            key = name.lower()
            if key not in persona_map:
                persona_map[key] = {
                    "name": name,
                    "organization": org,
                    "estimated_role": "",
                    "notes": "",
                    "is_highlighted": str(is_prev).lower(),
                    "confidence": m.get("confidence", "unknown"),
                }

    return list(persona_map.values())


def _write_personas_csv(personas: List[dict], path: str):
    """Write personas.csv."""
    fieldnames = [
        "name", "organization", "estimated_role", "notes",
        "is_highlighted", "confidence"
    ]
    with open(path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(personas)


def _build_organizations(meetings: List[dict], highlighted_orgs: List[str]) -> List[dict]:
    """Extract unique organizations from meetings."""
    org_map = defaultdict(lambda: {
        "people": set(),
        "purposes": [],
        "categories": [],
        "confidences": [],
    })

    for m in meetings:
        org = m["organization"]
        if org.lower() in ("internal", "personal"):
            continue

        data = org_map[org]
        for p in m["persona"].split(";"):
            p = p.strip()
            if p:
                data["people"].add(p)
        data["purposes"].append(m.get("estimated_purpose", ""))
        data["categories"].append(m.get("category", "Other"))
        data["confidences"].append(m.get("confidence", "unknown"))

    organizations = []
    for org, data in org_map.items():
        is_prev = org.lower() in [pi.lower() for pi in highlighted_orgs]
        # Most common category
        cat_counts = Counter(data["categories"])
        industry = cat_counts.most_common(1)[0][0] if cat_counts else "Other"
        # Best confidence
        conf_order = {"confirmed": 0, "high": 1, "medium": 2, "low": 3, "unknown": 4}
        best_conf = min(data["confidences"], key=lambda c: conf_order.get(c, 4))
        # Relation summary
        relation = "; ".join(set(data["purposes"][:3]))

        organizations.append({
            "organization": org,
            "industry": industry,
            "num_people_met": str(len(data["people"])),
            "estimated_relation": relation[:200],
            "is_highlighted": str(is_prev).lower(),
            "confidence": best_conf,
        })

    return organizations


def _write_organizations_csv(organizations: List[dict], path: str):
    """Write organizations.csv."""
    fieldnames = [
        "organization", "industry", "num_people_met",
        "estimated_relation", "is_highlighted", "confidence"
    ]
    with open(path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(organizations)
