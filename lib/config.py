"""
Configuration loading.

Everything that is specific to a user, a company or a field of work lives in
config.yaml (see config.example.yaml). The code itself carries no such
knowledge: without a config file the tool still runs, using neutral defaults.
"""

import json
import os
from copy import deepcopy

# Neutral defaults. Every key here can be overridden in config.yaml.
DEFAULTS = {
    "owner": {
        "name": "",
        "emails": [],
    },
    "organization": {
        "name": "",
        "domains": [],
    },
    "team_members": [],
    "labels": {
        "organization": "Organization",
        "person": "Person",
        "focus": "Focus",
    },
    "highlighted": [],
    "aliases": {},
    "domain_names": {},
    # Personal webmail domains: attendees from these are individuals, not organizations.
    "personal_email_domains": [
        "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com",
        "msn.com", "yahoo.com", "icloud.com", "me.com", "mac.com", "aol.com",
        "proton.me", "protonmail.com", "gmx.com", "gmx.net", "mail.com",
        "yandex.com", "zoho.com", "fastmail.com", "hey.com",
    ],
    # Calendar-system addresses that are not people.
    "ignored_email_patterns": [
        "resource.calendar.google.com",
        "group.calendar.google.com",
        "noreply", "no-reply", "calendar-notification",
    ],
    "categories": [],
    "default_category": "External",
    "research": {
        "categories": [],
        "max_orgs": 20,
        "fields": [
            {"field": "summary", "description": "One-sentence description of what the organization does"},
            {"field": "size", "description": "Approximate size, if known"},
            {"field": "location", "description": "Headquarters or main location, if known"},
            {"field": "website", "description": "Main website, if known"},
        ],
    },
    "focus": {
        "categories": [],
        "organizations": [],
    },
    "vis": {
        "min_meetings": 2,
        "last_meeting_days": 0,
    },
    "analysis": {
        "context": "",
        "batch_size": 10,
    },
}

BUILTIN_CATEGORY_COLORS = {
    "Internal": "#64748b",
    "Solo": "#475569",
    "External": "#3b82f6",
}

PALETTE = [
    "#3b82f6", "#22c55e", "#a855f7", "#f97316", "#ec4899",
    "#14b8a6", "#eab308", "#ef4444", "#8b5cf6", "#06b6d4",
]


def _merge(base: dict, override: dict) -> dict:
    out = deepcopy(base)
    for k, v in (override or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _merge(out[k], v)
        elif v is not None:
            out[k] = v
    return out


def _read_file(path: str) -> dict:
    with open(path, encoding="utf-8") as f:
        text = f.read()
    if path.endswith(".json"):
        return json.loads(text) or {}
    try:
        import yaml  # PyYAML
    except ImportError:
        raise RuntimeError(
            "Reading config.yaml needs PyYAML: pip install pyyaml "
            "(or provide config.json instead)."
        )
    return yaml.safe_load(text) or {}


def find_config(project_root: str):
    for name in ("config.json", "config.yaml", "config.yml"):
        p = os.path.join(project_root, name)
        if os.path.isfile(p):
            return p
    return None


def load_config(project_root: str, path: str = None) -> dict:
    """Load config.yaml (or config.json) merged over neutral defaults."""
    path = path or find_config(project_root)
    user = _read_file(path) if path else {}
    cfg = _merge(DEFAULTS, user)
    cfg["_path"] = path
    return normalize(cfg)


def normalize(cfg: dict) -> dict:
    """Lower-case lookups and fill derived fields."""
    cfg["owner"]["emails"] = [e.lower().strip() for e in cfg["owner"].get("emails") or []]
    cfg["organization"]["domains"] = [d.lower().lstrip("@").strip() for d in cfg["organization"].get("domains") or []]
    cfg["personal_email_domains"] = [d.lower() for d in cfg.get("personal_email_domains") or []]

    # highlighted may be a list of strings or of {name, label}
    hl = []
    for h in cfg.get("highlighted") or []:
        if isinstance(h, str):
            hl.append({"name": h, "label": ""})
        elif isinstance(h, dict) and h.get("name"):
            hl.append({"name": h["name"], "label": h.get("label", "")})
    cfg["highlighted"] = hl

    # categories: list of {name, keywords, domains, color}
    cats = []
    for i, c in enumerate(cfg.get("categories") or []):
        if isinstance(c, str):
            c = {"name": c}
        cats.append({
            "name": c["name"],
            "keywords": [k.lower() for k in c.get("keywords") or []],
            "domains": [d.lower().lstrip("@") for d in c.get("domains") or []],
            "organizations": [o.lower() for o in c.get("organizations") or []],
            "color": c.get("color") or PALETTE[i % len(PALETTE)],
        })
    cfg["categories"] = cats
    cfg["domain_names"] = {k.lower(): v for k, v in (cfg.get("domain_names") or {}).items()}
    return cfg


def category_colors(cfg: dict, extra_names=()) -> dict:
    colors = dict(BUILTIN_CATEGORY_COLORS)
    for c in cfg["categories"]:
        colors[c["name"]] = c["color"]
    i = len(cfg["categories"])
    for name in extra_names:
        if name and name not in colors:
            colors[name] = PALETTE[i % len(PALETTE)]
            i += 1
    return colors


def public_view(cfg: dict, category_names=()) -> dict:
    """The subset of config that is embedded into generated charts."""
    return {
        "labels": cfg["labels"],
        "highlighted": cfg["highlighted"],
        "focus": cfg["focus"],
        "vis": cfg["vis"],
        "categoryColors": category_colors(cfg, category_names),
        "ownerOrganization": cfg["organization"]["name"],
    }
