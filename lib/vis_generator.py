"""
Visualization Generator — Reads vis template HTMLs, bakes in CSV fallback data,
and writes per-calendar visualization files.

CRITICAL PATTERN: Every visualization uses dual-source data loading:
1. Primary: fetch('../../meetings.csv') — live CSV is source of truth
2. Fallback: const FALLBACK_CSV = `...` — full CSV baked into HTML
"""

import os
import re


TEMPLATE_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "templates")


def generate_visualizations(output_dir: str, meetings_csv_path: str,
                            org_research: dict = None):
    """
    Generate all visualization HTML files for a calendar analysis.

    Args:
        output_dir: Base directory for this calendar's analysis
        meetings_csv_path: Path to the generated meetings.csv
        org_research: Optional dict of org research data to embed in vis 1
    """
    vis_dir = os.path.join(output_dir, "vis")

    # Read the meetings CSV content for baking in
    with open(meetings_csv_path, "r", encoding="utf-8") as f:
        csv_content = f.read()

    # Process each template
    templates = [
        ("1-escalation-timeline", "1-escalation-timeline.html"),
        ("2-category-timeline", "2-category-timeline.html"),
        ("3-deal-timeline", "3-deal-timeline.html"),
        ("4-category-breakdown", "4-category-breakdown.html"),
    ]

    generated = []
    for vis_name, template_file in templates:
        template_path = os.path.join(TEMPLATE_DIR, template_file)
        if not os.path.exists(template_path):
            print(f"  Warning: template {template_file} not found, skipping")
            continue

        output_vis_dir = os.path.join(vis_dir, vis_name)
        os.makedirs(output_vis_dir, exist_ok=True)
        output_path = os.path.join(output_vis_dir, "index.html")

        with open(template_path, "r", encoding="utf-8") as f:
            html = f.read()

        # Replace the FALLBACK_CSV content
        html = _replace_fallback_csv(html, csv_content)

        # If this is vis 1 and we have org research, embed it
        if vis_name == "1-escalation-timeline" and org_research:
            html = _embed_org_research(html, org_research)

        with open(output_path, "w", encoding="utf-8") as f:
            f.write(html)

        generated.append(vis_name)
        print(f"  Generated: {vis_name}/index.html")

    return generated


def _replace_fallback_csv(html: str, csv_content: str) -> str:
    """
    Find the FALLBACK_CSV template string in the HTML and replace its content
    with the new CSV data.

    Looks for patterns like:
        const FALLBACK_CSV = `timestamp,...\n...data...`;
    and replaces the content between backticks.
    """
    # Pattern: const FALLBACK_CSV = `...`;
    pattern = r"(const\s+FALLBACK_CSV\s*=\s*`)([^`]*?)(`)"
    match = re.search(pattern, html, re.DOTALL)

    if match:
        html = html[:match.start(2)] + csv_content.strip() + html[match.end(2):]
        return html

    # Also try: const csvData = `...`; (older naming)
    pattern2 = r"(const\s+csvData\s*=\s*`)([^`]*?)(`)"
    match2 = re.search(pattern2, html, re.DOTALL)

    if match2:
        html = html[:match2.start(2)] + csv_content.strip() + html[match2.end(2):]
        return html

    # Also try: const csvText = `...`; (even older naming)
    pattern3 = r"(const\s+csvText\s*=\s*`)([^`]*?)(`)"
    match3 = re.search(pattern3, html, re.DOTALL)

    if match3:
        html = html[:match3.start(2)] + csv_content.strip() + html[match3.end(2):]
        return html

    print("  Warning: Could not find FALLBACK_CSV pattern in template")
    return html


def _embed_org_research(html: str, org_research: dict) -> str:
    """
    Replace the orgResearch object in vis 1 with updated data.

    Looks for: const orgResearch = {...};
    """
    import json

    # Build JS object string
    js_entries = []
    for org_name, data in org_research.items():
        entry = json.dumps(data)
        js_entries.append(f'            "{org_name}": {entry}')

    js_object = "{\n" + ",\n".join(js_entries) + "\n        }"

    # Replace existing orgResearch object
    pattern = r"(const\s+orgResearch\s*=\s*)\{[^;]*?\}(\s*;)"
    match = re.search(pattern, html, re.DOTALL)

    if match:
        html = html[:match.start(1)] + "const orgResearch = " + js_object + ";" + html[match.end(2):]

    return html


def copy_templates_from_existing(source_vis_dir: str, template_dir: str = None):
    """
    Copy existing visualization HTML files into the templates directory.
    Call this once to bootstrap templates from the current vis/ folder.
    """
    if template_dir is None:
        template_dir = TEMPLATE_DIR

    os.makedirs(template_dir, exist_ok=True)

    mapping = {
        "1-escalation-timeline": "1-escalation-timeline.html",
        "2-category-timeline": "2-category-timeline.html",
        "3-deal-timeline": "3-deal-timeline.html",
        "4-category-breakdown": "4-category-breakdown.html",
    }

    for vis_name, template_name in mapping.items():
        source = os.path.join(source_vis_dir, vis_name, "index.html")
        dest = os.path.join(template_dir, template_name)
        if os.path.exists(source):
            with open(source, "r", encoding="utf-8") as f:
                content = f.read()
            with open(dest, "w", encoding="utf-8") as f:
                f.write(content)
            print(f"  Copied template: {template_name}")
        else:
            print(f"  Source not found: {source}")
