"""
CSV Builder — writes meetings.csv, personas.csv and organizations.csv.
"""

import csv
import os
from collections import Counter, defaultdict
from typing import List

MEETING_FIELDS = [
    "timestamp", "duration_minutes", "organization", "persona", "title",
    "estimated_purpose", "category", "organization_meetings_count",
    "persona_meetings_count", "meeting_mode", "extra_details",
    "is_highlighted", "is_internal", "is_prep_block", "confidence", "event_id",
]
PERSONA_FIELDS = ["name", "organization", "first_met", "last_met", "meetings_count",
                  "is_highlighted", "confidence"]
ORG_FIELDS = ["organization", "category", "num_people_met", "meetings_count",
              "first_met", "last_met", "estimated_relation", "is_highlighted", "confidence"]

CONF_ORDER = {"confirmed": 0, "high": 1, "medium": 2, "low": 3, "unknown": 4}
NON_ORGS = ("Unknown", "Individual", "")


def _b(v) -> str:
    return "true" if v else "false"


def _split(personas: str) -> List[str]:
    return [p.strip() for p in (personas or "").split(";") if p.strip()]


def deduplicate(rows: List[dict]) -> List[dict]:
    """Drop repeated event ids, and the same outside meeting listed twice (same day, org and title)."""
    seen_ids, seen_keys, out = set(), set(), []
    for r in sorted(rows, key=lambda r: r["timestamp"]):
        if r.get("event_id") and r["event_id"] in seen_ids:
            continue
        key = None
        if not r.get("is_internal") and r["organization"] not in NON_ORGS:
            key = (r["timestamp"][:10], r["organization"].lower(), r["title"].lower().strip())
        if key and key in seen_keys:
            continue
        seen_ids.add(r.get("event_id"))
        if key:
            seen_keys.add(key)
        out.append(r)
    return out


def build_meetings(rows: List[dict]) -> List[dict]:
    rows = deduplicate(rows)
    real = [r for r in rows if not r.get("is_prep_block")]
    org_counts = Counter(r["organization"] for r in real)
    persona_counts = Counter(p for r in real for p in _split(r["personas"]))
    out = []
    for r in rows:
        people = _split(r["personas"])
        out.append({
            "timestamp": r["timestamp"],
            "duration_minutes": r.get("duration_minutes", ""),
            "organization": r["organization"],
            "persona": "; ".join(people),
            "title": r["title"],
            "estimated_purpose": r.get("estimated_purpose", ""),
            "category": r.get("category", ""),
            "organization_meetings_count": org_counts.get(r["organization"], 0),
            "persona_meetings_count": max((persona_counts[p] for p in people), default=0),
            "meeting_mode": r.get("meeting_mode", ""),
            "extra_details": r.get("extra_details", ""),
            "is_highlighted": _b(r.get("is_highlighted")),
            "is_internal": _b(r.get("is_internal")),
            "is_prep_block": _b(r.get("is_prep_block")),
            "confidence": r.get("confidence", "unknown"),
            "event_id": r.get("event_id", ""),
        })
    return out


def build_personas(meetings: List[dict]) -> List[dict]:
    people = {}
    for m in meetings:
        if m["is_prep_block"] == "true":
            continue
        for name in _split(m["persona"]):
            p = people.setdefault(name.lower(), {
                "name": name, "orgs": Counter(), "first_met": m["timestamp"][:10],
                "last_met": m["timestamp"][:10], "meetings_count": 0,
                "is_highlighted": "false", "confidence": m["confidence"],
            })
            p["orgs"][m["organization"]] += 1
            p["last_met"] = m["timestamp"][:10]
            p["meetings_count"] += 1
            if m["is_highlighted"] == "true":
                p["is_highlighted"] = "true"
            if CONF_ORDER.get(m["confidence"], 4) < CONF_ORDER.get(p["confidence"], 4):
                p["confidence"] = m["confidence"]
    out = []
    for p in people.values():
        p["organization"] = p.pop("orgs").most_common(1)[0][0]
        out.append(p)
    return sorted(out, key=lambda p: (-p["meetings_count"], p["name"].lower()))


def build_organizations(meetings: List[dict]) -> List[dict]:
    orgs = defaultdict(lambda: {"people": set(), "purposes": [], "cats": Counter(),
                                "confs": [], "dates": [], "hl": False})
    for m in meetings:
        if m["is_internal"] == "true" or m["organization"] in NON_ORGS or m["is_prep_block"] == "true":
            continue
        o = orgs[m["organization"]]
        o["people"].update(_split(m["persona"]))
        if m["estimated_purpose"]:
            o["purposes"].append(m["estimated_purpose"])
        o["cats"][m["category"]] += 1
        o["confs"].append(m["confidence"])
        o["dates"].append(m["timestamp"][:10])
        o["hl"] = o["hl"] or m["is_highlighted"] == "true"
    out = []
    for name, o in orgs.items():
        purposes = list(dict.fromkeys(o["purposes"]))
        out.append({
            "organization": name,
            "category": o["cats"].most_common(1)[0][0] if o["cats"] else "",
            "num_people_met": len(o["people"]),
            "meetings_count": len(o["dates"]),
            "first_met": min(o["dates"]),
            "last_met": max(o["dates"]),
            "estimated_relation": "; ".join(purposes[-3:])[:300],
            "is_highlighted": _b(o["hl"]),
            "confidence": min(o["confs"], key=lambda c: CONF_ORDER.get(c, 4)),
        })
    return sorted(out, key=lambda o: (-o["meetings_count"], o["organization"].lower()))


def write_csv(path: str, rows: List[dict], fields: List[str]):
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=fields, extrasaction="ignore")
        w.writeheader()
        w.writerows(rows)


def read_csv(path: str) -> List[dict]:
    with open(path, newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def build_all_csvs(rows: List[dict], output_dir: str) -> dict:
    os.makedirs(output_dir, exist_ok=True)
    meetings = build_meetings(rows)
    personas = build_personas(meetings)
    organizations = build_organizations(meetings)
    paths = {
        "meetings_path": os.path.join(output_dir, "meetings.csv"),
        "personas_path": os.path.join(output_dir, "personas.csv"),
        "organizations_path": os.path.join(output_dir, "organizations.csv"),
    }
    write_csv(paths["meetings_path"], meetings, MEETING_FIELDS)
    write_csv(paths["personas_path"], personas, PERSONA_FIELDS)
    write_csv(paths["organizations_path"], organizations, ORG_FIELDS)
    return {**paths, "meetings": meetings, "personas": personas, "organizations": organizations,
            "meetings_count": len(meetings), "personas_count": len(personas),
            "organizations_count": len(organizations)}
