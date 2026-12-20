"""
Statistical summary of meetings — written to notes.md when no AI is connected,
and given to the AI as the basis for its notes when one is.
"""

from collections import Counter
from datetime import date, datetime, timedelta
from typing import List


def _d(ts: str) -> date:
    return datetime.strptime(ts[:10], "%Y-%m-%d").date()


def summarize(meetings: List[dict], organizations: List[dict], cfg: dict, today: date = None) -> str:
    today = today or date.today()
    label = cfg["labels"]["organization"].lower()
    real = [m for m in meetings if m["is_prep_block"] != "true" and m["category"] != "Solo"]
    external = [m for m in real if m["is_internal"] != "true"]
    if not meetings:
        return "# Notes\n\nNo meetings in this range.\n"

    first, last = _d(meetings[0]["timestamp"]), _d(meetings[-1]["timestamp"])
    lines = [
        "# Meeting summary",
        "",
        f"- Range: {first} → {last}",
        f"- Meetings with other people: {len(real)} ({len(external)} external, "
        f"{len(real) - len(external)} internal)",
        f"- Distinct {label}s met: {len(organizations)}",
        "",
        "## By category",
    ]
    for cat, n in Counter(m["category"] for m in real).most_common():
        lines.append(f"- {cat or '(none)'}: {n}")

    lines += ["", f"## Most-met {label}s"]
    for o in organizations[:10]:
        lines.append(f"- {o['organization']}: {o['meetings_count']} meetings, "
                     f"{o['num_people_met']} people, {o['first_met']} → {o['last_met']}")

    recent_cut = today - timedelta(days=30)
    new = [o for o in organizations if _d(o["first_met"]) >= recent_cut]
    quiet = [o for o in organizations if int(o["meetings_count"]) >= 3 and _d(o["last_met"]) < today - timedelta(days=45)]
    growing = []
    for o in organizations:
        dates = sorted(_d(m["timestamp"]) for m in external if m["organization"] == o["organization"])
        if len(dates) >= 3 and dates[-1] >= today - timedelta(days=45):
            gaps = [(b - a).days for a, b in zip(dates, dates[1:])]
            if gaps[-1] < sum(gaps[:-1]) / max(1, len(gaps) - 1):
                growing.append(o["organization"])

    lines += ["", f"## New in the last 30 days"] + ([f"- {o['organization']} (first met {o['first_met']})" for o in new] or ["- none"])
    lines += ["", "## Meeting more often lately"] + ([f"- {g}" for g in growing[:10]] or ["- none"])
    lines += ["", "## Gone quiet (3+ meetings, none in 45 days)"] + ([f"- {o['organization']} (last {o['last_met']})" for o in quiet[:10]] or ["- none"])

    weeks = Counter(_d(m["timestamp"]).isocalendar()[:2] for m in external)
    if weeks:
        (y, w), n = weeks.most_common(1)[0]
        lines += ["", f"Busiest week for external meetings: {y}-W{w:02d} ({n} meetings)."]
    return "\n".join(lines) + "\n"
