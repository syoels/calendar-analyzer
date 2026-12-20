// web/engine/tables.js and web/engine/stats.js
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { att, cfg, day, event } from "./helpers.mjs";
import { analyzeEvents } from "../../web/engine/heuristics.js";
import * as t from "../../web/engine/tables.js";
import { summarize } from "../../web/engine/stats.js";
import { parseCSV } from "../../web/engine/util.js";

const rows = (events, s = {}) => analyzeEvents(events, cfg(s));
const acme = (n, { hour = 10, title, guests } = {}) => event(title || `Acme / Mine #${n}`, { start: day(n, hour), guests: guests || [att("dana@acme.example", "Dana Fox")] });

describe("deduplicate", () => {
  test("same event id dropped", () => { const e = acme(1); assert.equal(t.deduplicate(rows([e, { ...e }])).length, 1); });
  test("same day, org and title dropped (case/space-insensitive)", () => {
    assert.equal(t.deduplicate(rows([acme(1, { title: "Weekly" }), acme(1, { hour: 15, title: "weekly " })])).length, 1);
  });
  test("different title or day kept", () => {
    assert.equal(t.deduplicate(rows([acme(1, { title: "Weekly" }), acme(1, { hour: 15, title: "Demo" }), acme(2, { title: "Weekly" })])).length, 3);
  });
  test("internal and unknown are never merged", () => {
    const g = [att("s@mine.example")];
    assert.equal(t.deduplicate(rows([event("Sync", { start: day(1), guests: g }), event("Sync", { start: day(1, 15), guests: g }),
      event("Focus", { start: day(1, 8) }), event("Focus", { start: day(1, 9) })])).length, 4);
  });
  test("sorted by time, stable", () => {
    const out = t.deduplicate(rows([acme(3), acme(1), acme(2)]));
    assert.deepEqual(out.map(r => r.timestamp), [...out.map(r => r.timestamp)].sort());
  });
});

describe("tables", () => {
  const evs = () => [acme(1), acme(8, { guests: [att("dana@acme.example", "Dana Fox"), att("lee@acme.example", "Lee Park")] }),
    event("Acme", { start: day(8, 8) }), event("Hello", { start: day(3), guests: [att("o@other.example", "Omar")] }),
    event("Sync", { start: day(2), guests: [att("s@mine.example", "Sam")] })];
  const meetings = () => t.buildMeetings(rows(evs(), { highlighted: ["Acme"] }));
  const by = () => Object.fromEntries(meetings().map(m => [m.title, m]));

  test("meeting columns", () => assert.deepEqual(Object.keys(meetings()[0]), t.MEETING_FIELDS));
  test("counts exclude prep blocks", () => {
    assert.equal(by()["Acme / Mine #1"].organization_meetings_count, 2);
    assert.equal(by().Acme.is_prep_block, "true");
    assert.equal(by()["Acme / Mine #8"].persona_meetings_count, 2);
  });
  test("booleans are strings", () => {
    const m = by()["Acme / Mine #1"];
    assert.deepEqual([m.is_highlighted, m.is_internal, m.is_prep_block], ["true", "false", "false"]);
    assert.equal(by().Sync.is_internal, "true");
  });
  test("people", () => {
    const ps = t.buildPersonas(meetings());
    const p = Object.fromEntries(ps.map(x => [x.name, x]));
    assert.deepEqual(new Set(Object.keys(p)), new Set(["Dana Fox", "Lee Park", "Omar"]));
    assert.deepEqual([p["Dana Fox"].meetings_count, p["Dana Fox"].organization, p["Dana Fox"].first_met, p["Dana Fox"].last_met, p["Dana Fox"].is_highlighted],
      [2, "Acme", "2026-03-02", "2026-03-09", "true"]);
    assert.equal(ps[0].name, "Dana Fox");
    assert.deepEqual(new Set(Object.keys(ps[0])), new Set(t.PERSONA_FIELDS));
  });
  test("organizations (internal and prep excluded; most-met first)", () => {
    const os = t.buildOrganizations(meetings());
    assert.deepEqual(os.map(o => o.organization), ["Acme", "Other"]);
    const a = os[0];
    assert.deepEqual([a.meetings_count, a.num_people_met, a.first_met, a.last_met, a.is_highlighted], [2, 2, "2026-03-02", "2026-03-09", "true"]);
    assert.deepEqual(Object.keys(a), t.ORG_FIELDS);
  });
  test("strongest confidence wins", () => {
    const ms = meetings().map(m => (m.organization === "Acme" ? { ...m, confidence: "low" } : m));
    ms.find(m => m.organization === "Acme").confidence = "high";
    assert.equal(t.buildOrganizations(ms)[0].confidence, "high");
  });
  test("CSV output round-trips, including quotes and unicode", () => {
    const ms = t.buildMeetings(rows([acme(1, { title: 'Quote "this", please' }), acme(2, { title: "Línea, ünïcode — ✓" })]));
    assert.deepEqual(parseCSV(t.meetingsCSV(ms)).map(r => r.title), ['Quote "this", please', "Línea, ünïcode — ✓"]);
    assert.equal(t.meetingsCSV([]).trim(), t.MEETING_FIELDS.join(","));
  });
});

describe("summary", () => {
  const TODAY = "2026-03-31";
  const sum = (events, s) => { const m = t.buildMeetings(rows(events, s)); return summarize(m, t.buildOrganizations(m), cfg(s), TODAY); };
  test("empty", () => assert.match(summarize([], [], cfg(), TODAY), /No meetings/));
  test("new, growing and quiet relationships", () => {
    const g = dom => [att(`x@${dom}.example`, "X")];
    const text = sum([...[0, 5, 10].map(d => event("Old", { start: day(d - 60), guests: g("quiet") })),
      ...[0, 10, 16, 19].map(d => event("Up", { start: day(d), guests: g("growing") })),
      event("New", { start: day(25), guests: g("fresh") })]);
    const section = (a, b) => text.split(a)[1].split(b)[0];
    const fresh = section("## New in the last 30 days", "##"), more = section("## Meeting more often lately", "##"), quiet = section("## Gone quiet", "Busiest");
    assert.ok(fresh.includes("Fresh") && !fresh.includes("Quiet"));
    assert.ok(more.includes("Growing") && !more.includes("Quiet"));
    assert.ok(quiet.includes("Quiet") && !quiet.includes("Growing"));
    assert.match(text, /Busiest week for external meetings: 2026-W\d\d/);
  });
  test("counts line and configurable label", () => {
    const evs = [event("A", { start: day(1), guests: [att("a@acme.example")] }), event("S", { start: day(2), guests: [att("s@mine.example")] }), event("Focus", { start: day(3) })];
    const text = sum(evs);
    assert.ok(text.includes("Meetings with other people: 2 (1 external, 1 internal)"));
    assert.ok(text.includes("Distinct organizations met: 1"));
    assert.ok(sum(evs, { labels: { organization: "Account" } }).includes("Most-met accounts"));
  });
});
