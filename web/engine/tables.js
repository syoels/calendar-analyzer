// Meetings, people and organizations tables (and their CSV form).

import { Counter, toCSV } from "./util.js";

export const MEETING_FIELDS = ["timestamp", "duration_minutes", "organization", "persona", "title",
  "estimated_purpose", "category", "organization_meetings_count", "persona_meetings_count", "meeting_mode",
  "extra_details", "is_highlighted", "is_internal", "is_prep_block", "confidence", "event_id", "calendar"];
export const PERSONA_FIELDS = ["name", "organization", "first_met", "last_met", "meetings_count", "is_highlighted", "confidence"];
export const ORG_FIELDS = ["organization", "category", "num_people_met", "meetings_count", "first_met", "last_met",
  "estimated_relation", "is_highlighted", "confidence"];

export const CONF_ORDER = { confirmed: 0, high: 1, medium: 2, low: 3, unknown: 4 };
const NON_ORGS = new Set(["Unknown", "Individual", ""]);
const rank = c => CONF_ORDER[c] ?? 4;
const b = v => (v ? "true" : "false");
export const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
export const splitPeople = s => String(s || "").split(";").map(x => x.trim()).filter(Boolean);

/** Drop repeated event ids, and the same outside meeting listed twice (same day, org and title). */
export function deduplicate(rows) {
  const ids = new Set(), keys = new Set(), out = [];
  const sorted = rows.map((r, i) => [r, i]).sort((x, y) => (x[0].timestamp < y[0].timestamp ? -1 : x[0].timestamp > y[0].timestamp ? 1 : x[1] - y[1]));
  for (const [r] of sorted) {
    if (r.event_id && ids.has(r.event_id)) continue;
    let key = null;
    if (!r.is_internal && !NON_ORGS.has(r.organization)) {
      key = [r.timestamp.slice(0, 10), r.organization.toLowerCase(), r.title.toLowerCase().trim()].join("\u0000");
    }
    if (key && keys.has(key)) continue;
    ids.add(r.event_id);
    if (key) keys.add(key);
    out.push(r);
  }
  return out;
}

export function buildMeetings(rows) {
  rows = deduplicate(rows);
  const real = rows.filter(r => !r.is_prep_block);
  const orgCounts = new Counter(real.map(r => r.organization));
  const personCounts = new Counter(real.flatMap(r => splitPeople(r.personas)));
  return rows.map(r => {
    const people = splitPeople(r.personas);
    return {
      timestamp: r.timestamp,
      duration_minutes: r.duration_minutes ?? "",
      organization: r.organization,
      persona: people.join("; "),
      title: r.title,
      estimated_purpose: r.estimated_purpose || "",
      category: r.category || "",
      organization_meetings_count: orgCounts.get(r.organization),
      persona_meetings_count: people.length ? Math.max(...people.map(p => personCounts.get(p))) : 0,
      meeting_mode: r.meeting_mode || "",
      extra_details: r.extra_details || "",
      is_highlighted: b(r.is_highlighted),
      is_internal: b(r.is_internal),
      is_prep_block: b(r.is_prep_block),
      confidence: r.confidence || "unknown",
      event_id: r.event_id || "",
      calendar: r.calendar || "",
    };
  });
}

export function buildPersonas(meetings) {
  const people = new Map();
  for (const m of meetings) {
    if (m.is_prep_block === "true") continue;
    for (const name of splitPeople(m.persona)) {
      const key = name.toLowerCase();
      if (!people.has(key)) people.set(key, { name, orgs: new Counter(), first_met: m.timestamp.slice(0, 10),
        last_met: m.timestamp.slice(0, 10), meetings_count: 0, is_highlighted: "false", confidence: m.confidence });
      const p = people.get(key);
      p.orgs.add(m.organization);
      p.last_met = m.timestamp.slice(0, 10);
      p.meetings_count += 1;
      if (m.is_highlighted === "true") p.is_highlighted = "true";
      if (rank(m.confidence) < rank(p.confidence)) p.confidence = m.confidence;
    }
  }
  const out = [...people.values()].map(({ orgs, ...p }) => ({ ...p, organization: orgs.top() }));
  return out.sort((x, y) => y.meetings_count - x.meetings_count || cmp(x.name.toLowerCase(), y.name.toLowerCase()));
}

export function buildOrganizations(meetings) {
  const orgs = new Map();
  for (const m of meetings) {
    if (m.is_internal === "true" || NON_ORGS.has(m.organization) || m.is_prep_block === "true") continue;
    if (!orgs.has(m.organization)) orgs.set(m.organization, { people: new Set(), purposes: [], cats: new Counter(), confs: [], dates: [], hl: false });
    const o = orgs.get(m.organization);
    splitPeople(m.persona).forEach(p => o.people.add(p));
    if (m.estimated_purpose) o.purposes.push(m.estimated_purpose);
    o.cats.add(m.category);
    o.confs.push(m.confidence);
    o.dates.push(m.timestamp.slice(0, 10));
    o.hl = o.hl || m.is_highlighted === "true";
  }
  const out = [...orgs.entries()].map(([name, o]) => {
    const purposes = [...new Set(o.purposes)];
    const dates = [...o.dates].sort();
    return {
      organization: name,
      category: o.cats.top() ?? "",
      num_people_met: o.people.size,
      meetings_count: o.dates.length,
      first_met: dates[0],
      last_met: dates[dates.length - 1],
      estimated_relation: purposes.slice(-3).join("; ").slice(0, 300),
      is_highlighted: b(o.hl),
      confidence: o.confs.reduce((best, c) => (rank(c) < rank(best) ? c : best), o.confs[0]),
    };
  });
  return out.sort((x, y) => y.meetings_count - x.meetings_count || cmp(x.organization.toLowerCase(), y.organization.toLowerCase()));
}

export function buildTables(rows) {
  const meetings = buildMeetings(rows);
  return { meetings, personas: buildPersonas(meetings), organizations: buildOrganizations(meetings) };
}

export const meetingsCSV = meetings => toCSV(meetings, MEETING_FIELDS);
export const personasCSV = personas => toCSV(personas, PERSONA_FIELDS);
export const organizationsCSV = orgs => toCSV(orgs, ORG_FIELDS);
