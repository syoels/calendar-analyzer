// Rule-based meeting analysis — works with no AI connected.
//
// Everything here is generic: it reads email domains, attendee lists, titles and the
// user's settings (aliases, internal domains, category rules). It has no built-in
// knowledge about any company, person or field of work.

import { Counter, capitalize, hasWord, sequenceRatio, stripPunct, words } from "./util.js";

export const VIDEO_MARKERS = ["zoom.us", "meet.google.com", "teams.microsoft.com", "teams.live.com",
  "webex.com", "whereby.com", "gotomeeting.com", "chime.aws", "jitsi"];
const SECOND_LEVEL = new Set(["co", "com", "org", "net", "ac", "gov", "edu", "ltd", "plc", "gv", "or", "ne"]);
const DOMAIN_PREFIXES = new Set(["www", "mail", "email", "corp", "en", "us", "eu", "uk"]);
const LEGAL_SUFFIXES = new Set(["inc", "ltd", "llc", "llp", "lp", "gmbh", "corp", "co", "company",
  "corporation", "limited", "plc", "sa", "ag", "bv", "srl", "pty", "the"]);

export const UNKNOWN = "Unknown";
export const INDIVIDUAL = "Individual";

// ─── String helpers ──────────────────────────────────────────────
export function norm(text) {
  return words(stripPunct(String(text || "").toLowerCase())).filter(w => !LEGAL_SUFFIXES.has(w)).join(" ");
}

export function similarity(a, b) {
  a = norm(a); b = norm(b);
  if (!a || !b) return 0;
  return sequenceRatio(a, b);
}

export function emailDomain(email) {
  email = String(email || "");
  return email.includes("@") ? email.slice(email.lastIndexOf("@") + 1).toLowerCase() : "";
}

/** acme-labs.co.uk → "Acme Labs" (or the name mapped in settings.domain_names). */
export function domainToName(domain, cfg) {
  domain = domain.toLowerCase();
  if (cfg.domain_names[domain]) return cfg.domain_names[domain];
  let parts = domain.split(".");
  for (let i = 1; i < parts.length - 1; i++) {
    const parent = parts.slice(i).join(".");
    if (cfg.domain_names[parent]) return cfg.domain_names[parent];
  }
  parts = parts.filter(p => !DOMAIN_PREFIXES.has(p));
  let label;
  if (parts.length >= 3 && SECOND_LEVEL.has(parts[parts.length - 2])) label = parts[parts.length - 3];
  else if (parts.length >= 2) label = parts[parts.length - 2];
  else label = parts[0] || domain;
  return label.split(/[-_]/).filter(Boolean).map(capitalize).join(" ");
}

export function personLabel(att) {
  const name = String(att.name || "").trim();
  if (name) return name;
  const local = String(att.email || "").split("@")[0].replace(/[._]+/g, " ").trim();
  return words(local).map(capitalize).join(" ") || att.email || "";
}

export function meetingMode(ev) {
  const blob = [ev.hangout_link || "", ev.location || "", ev.description || ""].join(" ").toLowerCase();
  if (ev.hangout_link || VIDEO_MARKERS.some(m => blob.includes(m))) return "video";
  if (String(ev.location || "").trim()) return "in-person";
  return "";
}

export function durationMinutes(ev) {
  const s = ev.start || "", e = ev.end || "";
  if (!s.includes("T") || !e.includes("T")) return "";
  const ds = Date.parse(s), de = Date.parse(e);
  if (Number.isNaN(ds) || Number.isNaN(de)) return "";
  return Math.floor((de - ds) / 60000);
}

/** ISO start → 'YYYY-MM-DD HH:MM' in the event's own local time. */
export function toTimestamp(start) {
  start = start || "";
  return start.includes("T") ? start.slice(0, 16).replace("T", " ") : start.slice(0, 10) + " 00:00";
}

// ─── Matching against known organizations ───────────────────────
export class OrgMatcher {
  constructor(cfg) {
    this.aliases = new Map(Object.entries(cfg.aliases || {}).map(([k, v]) => [k.toLowerCase().trim(), v]));
    this.known = new Set(this.aliases.values());
    for (const h of cfg.highlighted) this.known.add(h.name);
    for (const o of cfg.focus.organizations || []) this.known.add(o);
  }

  add(name) { if (name && name !== UNKNOWN) this.known.add(name); }

  /** Map a discovered org name onto an already-known one if they're near-identical. */
  canonical(name) {
    if (!name) return name;
    const alias = this.aliases.get(name.toLowerCase().trim());
    if (alias) return alias;
    for (const k of this.known) if (norm(k) === norm(name) || similarity(k, name) >= 0.9) return k;
    return name;
  }

  /** [org, how] if a title refers to a known org, else [null, null]. */
  fromTitle(title) {
    const t = String(title || "").trim();
    if (!t) return [null, null];
    const tl = t.toLowerCase();
    if (this.aliases.has(tl)) return [this.aliases.get(tl), "alias"];
    const ws = tl.match(/[\p{L}\p{N}_&'-]+/gu) || [];
    for (const [alias, org] of this.aliases) if (hasWord(tl, alias)) return [org, "alias"];
    let best = null, bestScore = 0;
    const nt = norm(t);
    for (const org of this.known) {
      const no = norm(org);
      if (!no) continue;
      if (nt === no) return [org, "exact"];
      let score;
      if (nt.length >= 3 && (no.split(" ").includes(nt) || (ws.length <= 2 && no.includes(nt)))) score = 0.85;
      else if (no.length >= 3 && hasWord(nt, no)) score = 0.8;
      else {
        score = similarity(t, org);
        const first = no.split(" ")[0];
        if (ws.length && first && ws[0] === first && ws[0].length >= 3) score = Math.max(score, 0.75);
      }
      if (score > bestScore) { best = org; bestScore = score; }
    }
    return best && bestScore > 0.7 ? [best, "fuzzy"] : [null, null];
  }
}

// ─── Main analysis ───────────────────────────────────────────────
const isIgnored = (email, cfg) => (cfg.ignored_email_patterns || []).some(p => String(email || "").toLowerCase().includes(p));

export function categorize(org, title, domains, cfg) {
  const hay = ` ${String(title || "").toLowerCase()} ${String(org || "").toLowerCase()} `;
  for (const c of cfg.categories) {
    if (org && c.organizations.includes(org.toLowerCase())) return c.name;
    if (domains.some(d => c.domains.some(cd => d === cd || d.endsWith("." + cd)))) return c.name;
    if (c.keywords.some(k => hasWord(hay, k))) return c.name;
  }
  return "";
}

/**
 * events: as returned by CalendarClient.getEvents(). Returns one row per kept event.
 * Keys starting with "_" are working data, not output.
 */
export function analyzeEvents(events, cfg) {
  const ownerEmails = new Set(cfg.owner.emails);
  for (const ev of events) for (const a of ev.attendees || []) if (a.self && a.email) ownerEmails.add(a.email.toLowerCase());
  const internalDomains = new Set(cfg.organization.domains);
  for (const e of ownerEmails) {
    const d = emailDomain(e);
    if (d && !cfg.personal_email_domains.includes(d)) internalDomains.add(d);
  }
  const teamEmails = new Set(), teamNames = new Set();
  for (const t of cfg.team_members || []) {
    const v = String(t).trim().toLowerCase();
    (v.includes("@") ? teamEmails : teamNames).add(v);
  }
  const ownerName = String(cfg.owner.name || "").trim().toLowerCase();
  const company = cfg.organization.name || "Internal";
  const personal = new Set(cfg.personal_email_domains);
  const matcher = new OrgMatcher(cfg);
  const highlighted = new Set(cfg.highlighted.map(h => h.name.toLowerCase()));

  const isInternal = a => {
    const e = String(a.email || "").toLowerCase(), n = String(a.name || "").trim().toLowerCase();
    return Boolean(a.self || ownerEmails.has(e) || teamEmails.has(e) || teamNames.has(n)
      || (ownerName && n === ownerName) || internalDomains.has(emailDomain(e)));
  };

  // Pass 1 — per-event facts and org from email domains
  const rows = [];
  for (const ev of events) {
    if (ev.status === "cancelled") continue;
    const atts = (ev.attendees || []).filter(a => !isIgnored(a.email, cfg));
    if (atts.some(a => a.self && a.response === "declined")) continue;

    const external = atts.filter(a => !isInternal(a));
    const internalOthers = atts.filter(a => isInternal(a) && !a.self && !ownerEmails.has(String(a.email || "").toLowerCase()));
    const orgDomains = external.map(a => emailDomain(a.email)).filter(d => d && !personal.has(d));

    let org = "", how = "", conf = "unknown";
    if (orgDomains.length) {
      org = matcher.canonical(domainToName(new Counter(orgDomains).top(), cfg));
      how = "domain"; conf = "confirmed";
    } else if (external.length) {
      const [tOrg, tHow] = matcher.fromTitle(ev.title);
      if (tOrg) { org = tOrg; how = tHow; conf = tHow === "alias" || tHow === "exact" ? "high" : "medium"; }
      else { org = INDIVIDUAL; how = "personal-email"; conf = "medium"; }
    } else if (internalOthers.length) {
      org = company; how = "internal"; conf = "confirmed";
    }

    const mode = meetingMode(ev);
    const details = [];
    if (mode) details.push(mode);
    if (ev.location) details.push(`location: ${String(ev.location).slice(0, 120)}`);
    if (external.length) details.push("guests: " + external.slice(0, 8).map(a => a.email || "").join(", "));

    rows.push({
      _event: ev, _external: external, _internalOthers: internalOthers, _domains: orgDomains,
      event_id: ev.event_id || "",
      calendar: (ev.calendars || []).join("; "),
      timestamp: toTimestamp(ev.start),
      duration_minutes: durationMinutes(ev),
      title: String(ev.title || "").trim(),
      organization: org,
      org_source: how,
      personas: external.map(personLabel).join("; "),
      estimated_purpose: "",
      confidence: conf,
      meeting_mode: mode,
      extra_details: details.join(" | "),
      is_internal: internalOthers.length > 0 && external.length === 0,
      attendee_count: atts.length,
    });
    if (how === "domain") matcher.add(org);
  }

  // Pass 2 — events without guests: match the title against known orgs
  for (const r of rows) {
    if (r.organization) continue;
    const [tOrg, tHow] = matcher.fromTitle(r.title);
    if (tOrg) {
      r.organization = tOrg; r.org_source = `title-${tHow}`;
      r.confidence = tHow === "alias" || tHow === "exact" ? "high" : "medium";
    } else {
      r.organization = UNKNOWN; r.org_source = "none"; r.confidence = "unknown";
    }
  }

  // Category
  for (const r of rows) {
    let cat = categorize(r.organization, r.title, r._domains, cfg);
    r.category_source = cat ? "rule" : "default";
    if (!cat) {
      if (r.is_internal) { cat = "Internal"; r.category_source = "fact"; }
      else if (!r._external.length && !r._internalOthers.length) { cat = "Solo"; r.category_source = "fact"; }
      else cat = cfg.default_category || "External";
    }
    r.category = cat;
  }

  // Pass 3 — prep blocks: solo, short title naming a real counterpart
  const withPeople = r => r._external.length > 0 || r._internalOthers.length > 0;
  const realCounts = new Counter(rows.filter(withPeople).map(r => r.organization));
  for (const r of rows) {
    r.is_prep_block = !withPeople(r)
      && words(r.title).length <= 2
      && r.meeting_mode !== "video"
      && ![UNKNOWN, company, INDIVIDUAL, ""].includes(r.organization)
      && realCounts.get(r.organization) > 0;
  }

  // A prep block belongs to its organization: give it that organization's main category
  const orgCat = new Map();
  for (const r of rows.filter(withPeople)) {
    if (!orgCat.has(r.organization)) orgCat.set(r.organization, new Counter());
    orgCat.get(r.organization).add(r.category);
  }
  for (const r of rows) if (r.is_prep_block && orgCat.has(r.organization)) r.category = orgCat.get(r.organization).top();

  for (const r of rows) r.is_highlighted = highlighted.has(r.organization.toLowerCase());
  return rows;
}

export const publicRow = r => Object.fromEntries(Object.entries(r).filter(([k]) => !k.startsWith("_")));
