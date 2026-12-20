"""
Visualization Generator — fills the HTML templates in templates/ with data.

Each generated page is one self-contained file (d3 is inlined, no internet needed) that:
  1. tries fetch('../../meetings.csv') (the live CSV next to it), and
  2. falls back to a copy of the CSV embedded in the page, so it also works
     when opened straight from disk or sent to someone.
"""

import csv
import json
import os

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TEMPLATE_DIR = os.path.join(PROJECT_ROOT, "templates")

VISUALIZATIONS = [
    {"id": "1-relationship-timeline", "name": "Relationship Timeline",
     "desc": "Every meeting per organization over time"},
    {"id": "2-category-timeline", "name": "Category Timeline",
     "desc": "Weekly meetings by category"},
    {"id": "3-engagement-span", "name": "Engagement Span",
     "desc": "First → last meeting per organization, with milestones"},
    {"id": "4-category-breakdown", "name": "Category Breakdown",
     "desc": "Category mix, how it changed, and key facts"},
]


def _js(value) -> str:
    """JSON that is safe to embed inside a <script> tag."""
    return json.dumps(value, ensure_ascii=False).replace("</", "<\\/").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")


def load_org_research(output_dir: str) -> dict:
    path = os.path.join(output_dir, "org_research.csv")
    if not os.path.exists(path):
        return {}
    with open(path, newline="", encoding="utf-8") as f:
        return {row["name"]: row for row in csv.DictReader(f) if row.get("name")}


def generate_visualizations(output_dir: str, public_config: dict, org_research: dict = None) -> list:
    meetings_csv = os.path.join(output_dir, "meetings.csv")
    with open(meetings_csv, encoding="utf-8") as f:
        csv_content = f.read()
    if org_research is None:
        org_research = load_org_research(output_dir)

    def read(name):
        with open(os.path.join(TEMPLATE_DIR, name), encoding="utf-8") as f:
            return f.read()

    common_js, common_css = read("_common.js"), read("_common.css")
    d3_js = read(os.path.join("vendor", "d3.v7.min.js"))
    data_js = (f"const FALLBACK_CSV = {_js(csv_content)};\n"
               f"const CONFIG = {_js(public_config)};\n"
               f"const orgResearch = {_js(org_research)};")

    generated = []
    for vis in VISUALIZATIONS:
        html = read(f"{vis['id']}.html")
        html = (html.replace("/*@@D3@@*/", d3_js)
                    .replace("/*@@STYLE@@*/", common_css)
                    .replace("/*@@DATA@@*/", data_js)
                    .replace("/*@@COMMON@@*/", common_js))
        out_dir = os.path.join(output_dir, "vis", vis["id"])
        os.makedirs(out_dir, exist_ok=True)
        with open(os.path.join(out_dir, "index.html"), "w", encoding="utf-8") as f:
            f.write(html)
        generated.append(vis["id"])
    return generated
