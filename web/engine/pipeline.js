// The full analysis, shared by the web app and the CLI.
//
//   events → rules → [AI enrichment] → tables → [AI research] → notes → dashboard data
// Steps in [brackets] run only when an AI is connected.

import { analyzeEvents } from "./heuristics.js";
import { buildTables, buildPersonas, buildOrganizations, meetingsCSV, personasCSV, organizationsCSV } from "./tables.js";
import { summarize } from "./stats.js";
import { AnalysisEngine } from "./analysis.js";
import { publicView } from "./config.js";
import { Counter, parseCSV, toCSV, todayYMD } from "./util.js";

export const VERSION = 2;

export function slugify(text) {
  const s = String(text || "").toLowerCase().trim().replace(/[^\p{L}\p{N}_\s-]/gu, "").replace(/[\s_-]+/g, "-");
  return s.slice(0, 50).replace(/^-+|-+$/g, "") || "calendar";
}

const startTime = ev => {
  const t = Date.parse(ev.start || "");
  return Number.isNaN(t) ? Infinity : t;
};

/**
 * Combine events from several calendars: [{ name, events }] → one list, sorted by time.
 * Each event gets `calendars` (the names it appears in). The same meeting in more than one
 * calendar (same iCal UID — or event id — and the same start) is kept once.
 * The inputs are not modified.
 */
/** How a meeting is recognised across calendars and runs: its iCal UID (or event id) plus its start. */
export const eventKey = ev => `${ev.ical_uid || ev.event_id || ""}\u0000${ev.start || ""}`;

export function mergeCalendars(sources) {
  const byKey = new Map();
  const out = [];
  for (const { name, events } of sources || []) {
    for (const ev of events || []) {
      const key = eventKey(ev);
      const seen = byKey.get(key);
      if (seen) {
        if (!seen.calendars.includes(name)) seen.calendars.push(name);
        continue;
      }
      const copy = { ...ev, calendars: [name] };
      byKey.set(key, copy);
      out.push(copy);
    }
  }
  return out.map((e, i) => [e, i]).sort((a, b) => startTime(a[0]) - startTime(b[0]) || a[1] - b[1]).map(([e]) => e);
}

/** Add calendars to an analysis's stored (already merged) events. The stored events are not changed. */
export function extendCalendars(events, sources) {
  const byName = new Map();
  for (const ev of events || []) {
    for (const name of ev.calendars && ev.calendars.length ? ev.calendars : ["Calendar"]) {
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name).push(ev);
    }
  }
  return mergeCalendars([...[...byName].map(([name, evs]) => ({ name, events: evs })), ...(sources || [])]);
}

/** Display names for calendars ({ summary, id, account }): the account is added only where names repeat. */
export function nameCalendars(cals, taken = []) {
  const base = c => c.summary || c.id || "Calendar";
  const count = new Counter([...cals.map(base), ...taken]);
  const used = new Set(taken);
  return cals.map(c => {
    let name = count.get(base(c)) > 1 && c.account ? `${base(c)} (${c.account})` : base(c);
    for (let i = 2; used.has(name); i++) name = `${base(c)} (${i})`;
    used.add(name);
    return name;
  });
}

/**
 * Run everything. Returns a plain, JSON-serializable result:
 * { meta, meetings, personas, organizations, research, researchFields, notes, summary, config, events }
 */
export async function runAnalysis(events, cfg, { ai = null, progress = () => {}, today = todayYMD(), meta = {}, reuse = null } = {}) {
  progress({ message: `Reading ${events.length} events with rules…`, percent: 15 });
  const rows = analyzeEvents(events, cfg);

  // earlier AI answers (from the analysis being extended) are applied again instead of asked again
  const earlier = (reuse && reuse.aiAnswers) || {};
  const aiAnswers = {};
  const engine = ai ? new AnalysisEngine(ai, cfg) : null;
  const known = rows.filter(r => earlier[eventKey(r._event)]);
  if (engine || known.length) {
    const fresh = engine ? rows.filter(r => !earlier[eventKey(r._event)]) : [];
    await (engine || new AnalysisEngine(null, cfg)).enrich(rows, (done, total) => progress({
      message: `AI is reviewing meetings (${done}/${total})…`, percent: 20 + Math.floor((45 * done) / Math.max(1, total)) }),
      { known: r => earlier[eventKey(r._event)], only: fresh });
    for (const r of rows) if (r._aiAnswer) aiAnswers[eventKey(r._event)] = r._aiAnswer;
  }

  progress({ message: "Building tables…", percent: 68 });
  const { meetings, personas, organizations } = buildTables(rows);

  const research = {};
  const earlierResearch = (reuse && reuse.research) || {};
  const wanted = new Set(cfg.research.categories || []);
  const chosen = organizations.filter(o => !wanted.size || wanted.has(o.category)).slice(0, Math.max(0, Number(cfg.research.max_orgs) || 0));
  for (const o of organizations) if (earlierResearch[o.organization]) research[o.organization] = earlierResearch[o.organization];
  if (engine) {
    const orgs = chosen.filter(o => !research[o.organization]);
    for (let i = 0; i < orgs.length; i += 10) {   // 10 organizations per request
      const chunk = orgs.slice(i, i + 10);
      progress({ message: `AI is researching organizations (${Math.min(i + 10, orgs.length)}/${orgs.length})…`,
        percent: 70 + Math.floor((15 * i) / Math.max(1, orgs.length)) });
      Object.assign(research, await engine.researchOrgs(chunk.map(o => ({ name: o.organization,
        examples: meetings.filter(m => m.organization === o.organization).map(m => m.title) }))));
    }
  }

  progress({ message: "Writing notes…", percent: 88 });
  const summary = summarize(meetings, organizations, cfg, today);
  let notes = summary;
  if (engine) {
    try { notes = (await engine.notes(summary)) + "\n\n---\n\n" + summary; }
    catch (e) { notes = summary + `\n\n_(AI notes failed: ${String(e.message || e).slice(0, 200)})_\n`; }
  }

  progress({ message: "Done.", percent: 100 });
  return {
    version: VERSION,
    meta: {
      ...meta,
      analyzed_at: new Date().toISOString().slice(0, 19),
      events_count: events.length,
      meetings_count: meetings.length,
      personas_count: personas.length,
      organizations_count: organizations.length,
      ai: ai ? ai.describe() : (Object.keys(aiAnswers).length && meta.ai) || null,
      research_count: Object.keys(research).length,
    },
    meetings, personas, organizations, research,
    researchFields: cfg.research.fields.map(f => f.field),
    notes, summary,
    config: publicView(cfg, categoriesOf(meetings)),
    events,
    aiAnswers,
  };
}

const categoriesOf = meetings => new Counter(meetings.map(m => m.category)).mostCommon().map(([c]) => c);

/** Rebuild a result from an edited meetings.csv (plus optional research CSV and notes). */
export function resultFromCSV(meetingsText, cfg, { researchText = "", notes = "", meta = {}, today } = {}) {
  const meetings = parseCSV(meetingsText);
  const organizations = buildOrganizations(meetings);
  const research = {};
  for (const r of parseCSV(researchText)) if (r.name) research[r.name] = r;
  const summary = summarize(meetings, organizations, cfg, today);
  return {
    version: VERSION,
    meta: { ...meta, meetings_count: meetings.length, organizations_count: organizations.length },
    meetings, personas: buildPersonas(meetings), organizations, research,
    researchFields: cfg.research.fields.map(f => f.field), notes: notes || summary, summary,
    config: publicView(cfg, categoriesOf(meetings)), events: [],
  };
}

/** What the dashboard needs (no raw events, no settings beyond the public view). */
export function dashboardData(result) {
  const { meta, meetings, research, researchFields, notes, config } = result;
  return { version: VERSION, meta, meetings, research, researchFields, notes, config };
}

/** The downloadable files of an analysis: name → text. */
export function analysisFiles(result) {
  const files = {
    "meetings.csv": meetingsCSV(result.meetings),
    "personas.csv": personasCSV(result.personas),
    "organizations.csv": organizationsCSV(result.organizations),
    "notes.md": result.notes,
    "metadata.json": JSON.stringify(result.meta, null, 2) + "\n",
  };
  const names = Object.keys(result.research || {});
  if (names.length) files["org_research.csv"] = toCSV(Object.values(result.research), ["name", ...result.researchFields]);
  if (result.events?.length) files["raw_events.json"] = JSON.stringify(result.events, null, 1) + "\n";
  return files;
}
