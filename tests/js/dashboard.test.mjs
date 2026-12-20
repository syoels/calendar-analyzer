// web/dashboard.js — the dashboard's pure logic (filters, summaries, markdown), loaded the way a
// browser loads it (a classic script that sets window.CalendarDashboard).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { WEB, sampleConfig, sampleEvents } from "./helpers.mjs";
import { runAnalysis, dashboardData } from "../../web/engine/pipeline.js";

const ctx = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(WEB, "dashboard.js"), "utf8"), ctx);
const D = ctx.window.CalendarDashboard._internals;
const data = dashboardData(await runAnalysis(sampleEvents(), sampleConfig()));
const all = D.parseMeetings(data.meetings, data.config);
const anchor = D.anchorDate(all, new Date(2026, 11, 20));
const base = { period: "all", hiddenCats: new Set(), includeInternal: true, includeSolo: false, focusOnly: false, q: "" };
const filt = (over = {}) => D.applyFilters(all, { ...base, ...over }, data.config, anchor);

test("parsing", () => {
  assert.equal(all.length, data.meetings.length);
  assert.ok(all.every(m => Object.prototype.toString.call(m.date) === "[object Date]"));
  assert.ok(all.some(m => m.prep) && all.some(m => m.internal));
  assert.ok(all.filter(m => m.organization === "Quillworks").every(m => m.highlighted));
  assert.deepEqual(D.parseTs("2026-03-02 10:05").getHours(), 10);
  assert.equal(D.parseTs("garbage"), null);
  for (let i = 1; i < all.length; i++) assert.ok(all[i - 1].date <= all[i].date);
});

describe("filters", () => {
  test("anchor is the last meeting when the data ends before today", () => {
    assert.equal(anchor.getTime(), new Date(2026, 11, 14).getTime());
    assert.equal(D.anchorDate(all, new Date(2026, 8, 1)).getTime(), new Date(2026, 8, 1).getTime());
  });
  test("periods", () => {
    const [from, to] = D.periodRange("30", anchor);
    assert.equal((to - from) / 864e5, 30);
    assert.equal(D.periodRange("all", anchor), null);
    assert.equal(D.periodRange("ytd", anchor)[0].getTime(), new Date(2026, 0, 1).getTime());
    const last30 = filt({ period: "30" });
    assert.ok(last30.length > 0 && last30.length < filt().length);
    assert.ok(last30.every(m => m.date >= from && m.date < to));
  });
  test("solo blocks hidden by default; internal optional", () => {
    assert.ok(!filt().some(m => m.category === "Solo"));
    assert.ok(filt({ includeSolo: true }).some(m => m.category === "Solo"));
    assert.ok(!filt({ includeInternal: false }).some(m => m.internal || m.category === "Internal"));
  });
  test("categories can be hidden", () => {
    const out = filt({ hiddenCats: new Set(["Clients"]) });
    assert.ok(out.length && !out.some(m => m.category === "Clients"));
  });
  test("focus keeps the configured categories/organizations", () => {
    const out = filt({ focusOnly: true });
    assert.ok(out.length && out.every(m => ["Clients", "Partners"].includes(m.category)));
  });
  test("search covers organization, title, people and purpose", () => {
    assert.ok(filt({ q: "northwind" }).every(m => m.organization === "Northwind" || m.title.toLowerCase().includes("northwind")));
    assert.ok(filt({ q: "dana fox" }).length > 0);
    assert.equal(filt({ q: "zzzz-nothing" }).length, 0);
  });
});

describe("summaries", () => {
  test("organizations", () => {
    const orgs = D.orgSummaries(filt());
    assert.equal(orgs.length, 7);
    const q = orgs.find(o => o.org === "Quillworks");
    assert.ok(q.highlighted && q.count === q.real.length && q.count > 0);
    assert.ok(q.meetings.length >= q.real.length, "prep blocks are kept alongside");
    assert.ok(!orgs.some(o => ["Unknown", "Individual", "YourCo", "Internal"].includes(o.org)));
  });
  test("people", () => {
    const ps = D.peopleSummaries(filt().filter(m => !m.internal));
    assert.ok(ps.length > 5);
    for (let i = 1; i < ps.length; i++) assert.ok(ps[i - 1].count >= ps[i].count);
  });
  test("weekly counts cover every week, Monday-based", () => {
    const w = D.weeklyCounts(filt());
    assert.ok(w.every(x => x.week.getDay() === 1));
    for (let i = 1; i < w.length; i++) assert.equal(Math.round((w[i].week - w[i - 1].week) / 864e5), 7);
    assert.equal(w.reduce((s, x) => s + Object.values(x.counts).reduce((a, b) => a + b, 0), 0), filt().length);
  });
  test("KPIs", () => {
    const k = D.kpis(filt(), anchor);
    assert.equal(k.organizations, 7);
    assert.ok(k.meetings > k.external && k.external > 0);
    assert.equal(k.topOrg.org, "Quillworks");
    assert.ok(k.busiestWeek.count > 0);
  });
  test("relationship signals", () => {
    const s = D.signals(D.orgSummaries(filt()), anchor);
    const quiet = s.quiet.map(o => o.org);
    assert.ok(quiet.includes("Northwind"));
    assert.ok(!s.growing.some(o => quiet.includes(o.org)), "never both growing and quiet");
  });
});

test("markdown rendering is safe", () => {
  const html = D.renderMarkdown("# Title\n\nSome **bold** and _it_ and `code`.\n\n- one\n- <script>x</script>\n\n---\ntext");
  assert.match(html, /<h3>Title<\/h3>/);
  assert.match(html, /<b>bold<\/b>/);
  assert.match(html, /<i>it<\/i>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /<ul>\n<li>one<\/li>\n<li>&lt;script&gt;x&lt;\/script&gt;<\/li>\n<\/ul>/);
  assert.match(html, /<hr>/);
  assert.ok(!html.includes("<script>"));
  assert.equal(D.renderMarkdown(""), "");
});

test("category colours: configured first, stable fallback", () => {
  assert.equal(D.colorFor(data.config, "Clients"), data.config.categoryColors.Clients);
  assert.equal(D.colorFor({}, "Zed"), D.colorFor({}, "Zed"));
});

test("CSV download in the standalone dashboard", () => {
  assert.equal(D.toCSV([{ a: 'x,"y"', b: 1 }], ["a", "b"]), 'a,b\r\n"x,""y""",1\r\n');
});

describe("calendar filter (several calendars analysed together)", () => {
  const rows = [
    { timestamp: "2026-03-02 10:00", organization: "Acme", title: "A", category: "External", calendar: "Work", persona: "Dana" },
    { timestamp: "2026-03-03 10:00", organization: "Acme", title: "B", category: "External", calendar: "Work; Personal", persona: "Dana" },
    { timestamp: "2026-03-04 10:00", organization: "Pat", title: "C", category: "External", calendar: "Personal", persona: "Pat" },
    { timestamp: "2026-03-05 10:00", organization: "Old", title: "D", category: "External", calendar: "", persona: "X" },
  ];
  const ms = D.parseMeetings(rows, {});
  const run = hidden => D.applyFilters(ms, { ...base, hiddenCals: new Set(hidden) }, {}, D.anchorDate(ms)).map(m => m.title);

  test("lists the calendars in order of size", () => {
    assert.deepEqual([...D.calendarsOf(ms)], ["Work", "Personal"]);   // copy: arrays from the vm sandbox have another prototype
    assert.deepEqual([...D.calendarsOf(all)], []);   // single-calendar data: no calendar filter
  });
  test("a meeting stays while any of its calendars is shown", () => {
    assert.deepEqual(run([]), ["A", "B", "C", "D"]);
    assert.deepEqual(run(["Personal"]), ["A", "B", "D"]);
    assert.deepEqual(run(["Work"]), ["B", "C", "D"]);
    assert.deepEqual(run(["Work", "Personal"]), ["D"]);   // meetings without a calendar are never hidden by it
  });
});

test("colours for categories the settings don't know avoid the built-in ones", () => {
  const { colorFor } = D;
  for (let i = 0; i < 40; i++) assert.ok(!["#3b82f6", "#64748b", "#475569"].includes(colorFor({}, `Cat ${i}`)));
  assert.equal(colorFor({ categoryColors: { X: "#3b82f6" } }, "X"), "#3b82f6");
});
