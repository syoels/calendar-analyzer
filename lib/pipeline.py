"""
The full analysis pipeline, shared by the web app (app.py) and the CLI (analyze.py).

    events → rule-based analysis → [AI enrichment] → CSVs → [AI org research]
           → notes.md → visualizations
Steps in [brackets] run only when an AI agent is connected.
"""

import csv
import json
import os
from collections import Counter
from datetime import datetime

from lib import csv_builder, heuristics, stats
from lib.analysis_engine import AnalysisEngine
from lib.config import public_view
from lib.vis_generator import generate_visualizations


def _noop(**_):
    pass


def run(events: list, cfg: dict, output_dir: str, ai=None, progress=_noop, meta: dict = None) -> dict:
    os.makedirs(output_dir, exist_ok=True)
    with open(os.path.join(output_dir, "raw_events.json"), "w", encoding="utf-8") as f:
        json.dump(events, f, indent=2, ensure_ascii=False)

    progress(message=f"Reading {len(events)} events with rules…", percent=15)
    rows = heuristics.analyze_events(events, cfg)

    engine = AnalysisEngine(ai, cfg) if ai else None
    if engine:
        def cb(done, total):
            progress(message=f"AI is reviewing meetings ({done}/{total})…",
                     percent=20 + int(45 * done / max(1, total)))
        engine.enrich(rows, cb)

    progress(message="Writing CSV files…", percent=68)
    result = csv_builder.build_all_csvs(rows, output_dir)

    research = {}
    if engine:
        rcfg = cfg["research"]
        wanted = set(rcfg.get("categories") or [])
        orgs = [o for o in result["organizations"] if not wanted or o["category"] in wanted]
        orgs = orgs[: int(rcfg.get("max_orgs") or 0)]
        for i, o in enumerate(orgs):
            progress(message=f"AI is researching {o['organization']}…",
                     percent=70 + int(15 * i / max(1, len(orgs))))
            examples = [m["title"] for m in result["meetings"] if m["organization"] == o["organization"]]
            research[o["organization"]] = engine.research_org(o["organization"], examples)
        if research:
            fields = ["name"] + [f["field"] for f in rcfg["fields"]]
            with open(os.path.join(output_dir, "org_research.csv"), "w", newline="", encoding="utf-8") as f:
                w = csv.DictWriter(f, fieldnames=fields, extrasaction="ignore")
                w.writeheader()
                w.writerows(research.values())

    progress(message="Writing notes…", percent=87)
    summary = stats.summarize(result["meetings"], result["organizations"], cfg)
    notes = summary
    if engine:
        try:
            notes = engine.notes(summary) + "\n\n---\n\n" + summary
        except Exception as e:
            notes = summary + f"\n\n_(AI notes failed: {str(e)[:200]})_\n"
    with open(os.path.join(output_dir, "notes.md"), "w", encoding="utf-8") as f:
        f.write(notes)

    progress(message="Drawing visualizations…", percent=93)
    vis = rebuild_visualizations(output_dir, cfg, research or None)

    metadata = {
        **(meta or {}),
        "analyzed_at": datetime.now().isoformat(timespec="seconds"),
        "events_count": len(events),
        "meetings_count": result["meetings_count"],
        "personas_count": result["personas_count"],
        "organizations_count": result["organizations_count"],
        "ai": ai.describe() if ai else None,
        "research_count": len(research),
        "visualizations": vis,
    }
    with open(os.path.join(output_dir, "metadata.json"), "w", encoding="utf-8") as f:
        json.dump(metadata, f, indent=2)
    return metadata


def rebuild_visualizations(output_dir: str, cfg: dict, research: dict = None) -> list:
    """Regenerate charts from the CSVs in output_dir (e.g. after editing meetings.csv by hand)."""
    meetings = csv_builder.read_csv(os.path.join(output_dir, "meetings.csv"))
    cats = [c for c, _ in Counter(m.get("category", "") for m in meetings).most_common()]
    return generate_visualizations(output_dir, public_view(cfg, cats), research)
