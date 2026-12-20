"""
Rule-based meeting analysis — works with no AI connected.

Everything here is generic: it reads email domains, attendee lists, titles and
your config.yaml/config.json (aliases, internal domains, category rules). It has
no built-in knowledge about any company, person or field of work.

Input: events as returned by CalendarClient.get_events().
Output: one analysis dict per kept event.
"""

import re
from collections import Counter
from difflib import SequenceMatcher
from typing import List

VIDEO_MARKERS = (
    "zoom.us", "meet.google.com", "teams.microsoft.com", "teams.live.com",
    "webex.com", "whereby.com", "gotomeeting.com", "chime.aws", "jitsi",
)

# Second-level labels used under country TLDs (example.co.uk → "example").
_SECOND_LEVEL = {"co", "com", "org", "net", "ac", "gov", "edu", "ltd", "plc", "gv", "or", "ne"}
_DOMAIN_PREFIXES = {"www", "mail", "email", "corp", "en", "us", "eu", "uk"}
_LEGAL_SUFFIXES = {"inc", "ltd", "llc", "llp", "lp", "gmbh", "corp", "co", "company",
                   "corporation", "limited", "plc", "sa", "ag", "bv", "srl", "pty", "the"}

UNKNOWN = "Unknown"


# ─── String helpers ──────────────────────────────────────────────
def norm(text: str) -> str:
    text = (text or "").lower()
    text = re.sub(r"[^\w\s]", " ", text)
    words = [w for w in text.split() if w not in _LEGAL_SUFFIXES]
    return " ".join(words)


def similarity(a: str, b: str) -> float:
    a, b = norm(a), norm(b)
    if not a or not b:
        return 0.0
    return SequenceMatcher(None, a, b).ratio()


def email_domain(email: str) -> str:
    return email.rsplit("@", 1)[-1].lower() if "@" in (email or "") else ""


def domain_to_name(domain: str, cfg: dict) -> str:
    """acme-labs.co.uk → 'Acme Labs' (or the name mapped in config.domain_names)."""
    domain = domain.lower()
    mapped = cfg["domain_names"].get(domain)
    if mapped:
        return mapped
    # also allow mapping of a parent domain (sub.example.com → example.com)
    parts = domain.split(".")
    for i in range(1, len(parts) - 1):
        parent = ".".join(parts[i:])
        if parent in cfg["domain_names"]:
            return cfg["domain_names"][parent]
    parts = [p for p in parts if p not in _DOMAIN_PREFIXES]
    if len(parts) >= 3 and parts[-2] in _SECOND_LEVEL:
        label = parts[-3]
    elif len(parts) >= 2:
        label = parts[-2]
    else:
        label = parts[0] if parts else domain
    return " ".join(w.capitalize() for w in re.split(r"[-_]", label) if w)


def person_label(att: dict) -> str:
    name = (att.get("name") or "").strip()
    if name:
        return name
    local = (att.get("email") or "").split("@")[0]
    local = re.sub(r"[._]+", " ", local).strip()
    return " ".join(w.capitalize() for w in local.split()) or att.get("email", "")


def meeting_mode(event: dict) -> str:
    blob = " ".join([event.get("hangout_link", ""), event.get("location", ""),
                     event.get("description", "")]).lower()
    if event.get("hangout_link") or any(m in blob for m in VIDEO_MARKERS):
        return "video"
    if (event.get("location") or "").strip():
        return "in-person"
    return ""


def duration_minutes(event: dict):
    from datetime import datetime
    s, e = event.get("start", ""), event.get("end", "")
    if "T" not in s or "T" not in e:
        return ""
    try:
        ds = datetime.fromisoformat(s.replace("Z", "+00:00"))
        de = datetime.fromisoformat(e.replace("Z", "+00:00"))
        return int((de - ds).total_seconds() // 60)
    except ValueError:
        return ""


def to_timestamp(start: str) -> str:
    """ISO start → 'YYYY-MM-DD HH:MM' in the event's own local time."""
    if "T" in start:
        return start[:16].replace("T", " ")
    return start[:10] + " 00:00"


# ─── Matching against known organizations ───────────────────────
class OrgMatcher:
    def __init__(self, cfg: dict):
        self.cfg = cfg
        self.aliases = {k.lower().strip(): v for k, v in (cfg.get("aliases") or {}).items()}
        self.known = set(self.aliases.values())
        self.known.update(h["name"] for h in cfg["highlighted"])
        self.known.update(cfg["focus"].get("organizations") or [])

    def add(self, name: str):
        if name and name != UNKNOWN:
            self.known.add(name)

    def canonical(self, name: str) -> str:
        """Map a discovered org name onto an already-known one if they're near-identical."""
        if not name:
            return name
        alias = self.aliases.get(name.lower().strip())
        if alias:
            return alias
        for k in self.known:
            if norm(k) == norm(name) or similarity(k, name) >= 0.9:
                return k
        return name

    def from_title(self, title: str):
        """Return (org, how) if a title refers to a known org, else (None, None)."""
        t = (title or "").strip()
        if not t:
            return None, None
        tl = t.lower()
        if tl in self.aliases:
            return self.aliases[tl], "alias"
        words = re.findall(r"[\w&'-]+", tl)
        for alias, org in self.aliases.items():
            if re.search(r"(?<!\w)" + re.escape(alias) + r"(?!\w)", tl):
                return org, "alias"
        best, best_score = None, 0.0
        nt = norm(t)
        for org in self.known:
            no = norm(org)
            if not no:
                continue
            if nt == no:
                return org, "exact"
            if len(nt) >= 3 and (nt in no.split() or (len(words) <= 2 and nt in no)):
                score = 0.85
            elif len(no) >= 3 and re.search(r"(?<!\w)" + re.escape(no) + r"(?!\w)", nt):
                score = 0.8
            else:
                score = similarity(t, org)
                if words and no.split() and words[0] == no.split()[0] and len(words[0]) >= 3:
                    score = max(score, 0.75)
            if score > best_score:
                best, best_score = org, score
        if best and best_score > 0.7:
            return best, "fuzzy"
        return None, None


# ─── Main analysis ───────────────────────────────────────────────
def _is_ignored(email: str, cfg: dict) -> bool:
    e = (email or "").lower()
    return any(p in e for p in cfg.get("ignored_email_patterns") or [])


def _self_info(events: List[dict], cfg: dict):
    owner_emails = set(cfg["owner"]["emails"])
    for ev in events:
        for a in ev.get("attendees", []):
            if a.get("self") and a.get("email"):
                owner_emails.add(a["email"].lower())
    internal_domains = set(cfg["organization"]["domains"])
    for e in owner_emails:
        d = email_domain(e)
        if d and d not in cfg["personal_email_domains"]:
            internal_domains.add(d)
    return owner_emails, internal_domains


def _team_sets(cfg: dict):
    emails, names = set(), set()
    for t in cfg.get("team_members") or []:
        t = str(t).strip().lower()
        (emails if "@" in t else names).add(t)
    return emails, names


def categorize(org: str, title: str, domains: List[str], cfg: dict) -> str:
    hay = f" {(title or '').lower()} {(org or '').lower()} "
    for c in cfg["categories"]:
        if org and org.lower() in c["organizations"]:
            return c["name"]
        if any(d == cd or d.endswith("." + cd) for d in domains for cd in c["domains"]):
            return c["name"]
        if any(re.search(r"(?<!\w)" + re.escape(k) + r"(?!\w)", hay) for k in c["keywords"]):
            return c["name"]
    return ""


def analyze_events(events: List[dict], cfg: dict) -> List[dict]:
    owner_emails, internal_domains = _self_info(events, cfg)
    team_emails, team_names = _team_sets(cfg)
    owner_name = (cfg["owner"].get("name") or "").strip().lower()
    company = cfg["organization"].get("name") or "Internal"
    personal = set(cfg["personal_email_domains"])
    matcher = OrgMatcher(cfg)
    highlighted = {h["name"].lower() for h in cfg["highlighted"]}

    def is_internal(att):
        e = (att.get("email") or "").lower()
        n = (att.get("name") or "").strip().lower()
        return (att.get("self") or e in owner_emails or e in team_emails or n in team_names
                or (owner_name and n == owner_name) or email_domain(e) in internal_domains)

    # Pass 1 — per-event facts and org from email domains
    rows = []
    for ev in events:
        if ev.get("status") == "cancelled":
            continue
        atts = [a for a in ev.get("attendees", []) if not _is_ignored(a.get("email"), cfg)]
        if any(a.get("self") and a.get("response") == "declined" for a in atts):
            continue

        external = [a for a in atts if not is_internal(a)]
        internal_others = [a for a in atts if is_internal(a) and not a.get("self")
                           and (a.get("email") or "").lower() not in owner_emails]
        org_domains = [email_domain(a.get("email")) for a in external
                       if email_domain(a.get("email")) and email_domain(a.get("email")) not in personal]

        org, how, conf = "", "", "unknown"
        if org_domains:
            top = Counter(org_domains).most_common(1)[0][0]
            org = matcher.canonical(domain_to_name(top, cfg))
            how, conf = "domain", "confirmed"
        elif external:
            # Only personal-address guests: try the title, else they are individuals
            t_org, t_how = matcher.from_title(ev.get("title", ""))
            if t_org:
                org, how, conf = t_org, t_how, "high" if t_how in ("alias", "exact") else "medium"
            else:
                org, how, conf = "Individual", "personal-email", "medium"
        elif internal_others:
            org, how, conf = company, "internal", "confirmed"

        details = []
        mode = meeting_mode(ev)
        if mode:
            details.append(mode)
        if ev.get("location"):
            details.append(f"location: {ev['location'][:120]}")
        if external:
            details.append("guests: " + ", ".join(a.get("email", "") for a in external[:8]))

        rows.append({
            "_event": ev,
            "_external": external,
            "_internal_others": internal_others,
            "_domains": org_domains,
            "event_id": ev.get("event_id", ""),
            "timestamp": to_timestamp(ev.get("start", "")),
            "duration_minutes": duration_minutes(ev),
            "title": (ev.get("title") or "").strip(),
            "organization": org,
            "org_source": how,
            "personas": "; ".join(person_label(a) for a in external),
            "estimated_purpose": "",
            "confidence": conf,
            "meeting_mode": mode,
            "extra_details": " | ".join(details),
            "is_internal": bool(internal_others) and not external,
            "attendee_count": len(atts),
        })
        if how == "domain":
            matcher.add(org)

    # Pass 2 — events without guests: match title against known orgs
    for r in rows:
        if r["organization"]:
            continue
        t_org, t_how = matcher.from_title(r["title"])
        if t_org:
            r["organization"], r["org_source"] = t_org, f"title-{t_how}"
            r["confidence"] = {"alias": "high", "exact": "high"}.get(t_how, "medium")
        else:
            r["organization"], r["org_source"], r["confidence"] = UNKNOWN, "none", "unknown"

    # Category
    for r in rows:
        cat = categorize(r["organization"], r["title"], r["_domains"], cfg)
        r["category_source"] = "rule" if cat else "default"
        if not cat:
            if r["is_internal"]:
                cat = "Internal"
                r["category_source"] = "fact"
            elif not r["_external"] and not r["_internal_others"]:
                cat = "Solo"
                r["category_source"] = "fact"
            else:
                cat = cfg.get("default_category") or "External"
        r["category"] = cat

    # Pass 3 — prep blocks (solo, short title naming a real counterpart)
    real_counts = Counter(r["organization"] for r in rows if r["_external"] or r["_internal_others"])
    for r in rows:
        r["is_prep_block"] = (
            not r["_external"] and not r["_internal_others"]
            and len(r["title"].split()) <= 2
            and r["meeting_mode"] != "video"
            and r["organization"] not in (UNKNOWN, company, "Individual", "")
            and real_counts.get(r["organization"], 0) > 0
        )

    # A prep block belongs to its organization: give it that organization's main category
    org_cat = {}
    for r in rows:
        if r["_external"] or r["_internal_others"]:
            org_cat.setdefault(r["organization"], Counter())[r["category"]] += 1
    for r in rows:
        if r["is_prep_block"] and r["organization"] in org_cat:
            r["category"] = org_cat[r["organization"]].most_common(1)[0][0]

    for r in rows:
        r["is_highlighted"] = r["organization"].lower() in highlighted

    return rows


def public_row(r: dict) -> dict:
    return {k: v for k, v in r.items() if not k.startswith("_")}
