// web/engine/pipeline.js and web/engine/export.js
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { FakeAI, MockServer, WEB, att, cfg, day, event, sampleConfig, sampleEvents } from "./helpers.mjs";
import { analysisFiles, dashboardData, resultFromCSV, runAnalysis, slugify } from "../../web/engine/pipeline.js";
import { buildDashboardHtml, scriptSafeJSON } from "../../web/engine/export.js";
import { AIClient } from "../../web/engine/ai.js";
import { parseCSV } from "../../web/engine/util.js";

const sources = () => ({ d3: fs.readFileSync(path.join(WEB, "vendor/d3.v7.min.js"), "utf8"),
  dashboardJs: fs.readFileSync(path.join(WEB, "dashboard.js"), "utf8"), dashboardCss: fs.readFileSync(path.join(WEB, "dashboard.css"), "utf8") });

test("slugify", () => {
  assert.equal(slugify("My Calendar!"), "my-calendar");
  assert.equal(slugify("  a__b--c  "), "a-b-c");
  assert.equal(slugify("me@mine.example"), "memineexample");
  assert.equal(slugify("Línea Ü"), "línea-ü");
  assert.equal(slugify("!!!"), "calendar");
  assert.ok(slugify("x".repeat(200)).length <= 50);
  assert.ok(!slugify("../../etc").includes("/"));
});

describe("without AI", async () => {
  const progress = [];
  const result = await runAnalysis(sampleEvents(), sampleConfig(), { progress: p => progress.push(p), today: "2026-12-20", meta: { calendar_name: "Sample" } });

  test("metadata", () => {
    assert.equal(result.meta.ai, null);
    assert.equal(result.meta.calendar_name, "Sample");
    assert.equal(result.meta.events_count, sampleEvents().length);
    assert.equal(result.meta.organizations_count, 7);
    assert.equal(result.meta.research_count, 0);
  });
  test("progress only goes up and always says something", () => {
    const pct = progress.map(p => p.percent);
    assert.deepEqual(pct, [...pct].sort((a, b) => a - b));
    assert.ok(progress.every(p => p.message));
    assert.equal(pct.at(-1), 100);
  });
  test("notes are the statistical summary", () => assert.match(result.notes, /^# Meeting summary/));
  test("files", () => {
    const f = analysisFiles(result);
    assert.deepEqual(Object.keys(f).sort(), ["meetings.csv", "metadata.json", "notes.md", "organizations.csv", "personas.csv", "raw_events.json"]);
    assert.equal(parseCSV(f["meetings.csv"]).length, result.meetings.length);
  });
  test("the result is plain JSON (storable in IndexedDB)", () => {
    assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  });
  test("dashboard data carries no raw events or owner details", () => {
    const d = dashboardData(result);
    assert.deepEqual(Object.keys(d).sort(), ["config", "meetings", "meta", "notes", "research", "researchFields", "version"]);
    assert.ok(!JSON.stringify(d).includes("alex@yourco.example"));
  });
  test("rebuilding from the CSV gives the same tables", () => {
    const back = resultFromCSV(analysisFiles(result)["meetings.csv"], sampleConfig(), { today: "2026-12-20" });
    const strings = o => JSON.parse(JSON.stringify(o, (k, v) => (typeof v === "number" ? String(v) : v)));
    assert.deepEqual(strings(back.meetings), strings(result.meetings));
    assert.deepEqual(strings(back.organizations), strings(result.organizations));
    assert.deepEqual(strings(back.personas), strings(result.personas));
    assert.equal(back.notes, result.summary);
  });
});

describe("with AI", () => {
  test("full run: purposes, research of the most-met orgs, AI notes above the stats", async () => {
    const srv = await MockServer.start();
    new FakeAI().install(srv);
    try {
      const c = sampleConfig();
      c.research.max_orgs = 3;
      const r = await runAnalysis(sampleEvents(), c, { ai: new AIClient({ provider: "gemini", model: "g", apiKey: "k", baseUrl: srv.url, maxRetries: 0 }) });
      assert.deepEqual(r.meta.ai, { provider: "gemini", model: "g", base_url: srv.url });
      assert.equal(r.meta.research_count, 3);
      assert.deepEqual(Object.keys(r.research), r.organizations.slice(0, 3).map(o => o.organization));
      const csv = parseCSV(analysisFiles(r)["org_research.csv"]);
      assert.deepEqual(Object.keys(csv[0]), ["name", "summary", "size", "location", "website"]);
      assert.ok(r.meetings.every(m => m.estimated_purpose));
      assert.match(r.notes, /^## Notes[\s\S]*# Meeting summary/);
      assert.ok(!JSON.stringify(r).includes('"k"'), "the API key is never stored in a result");
    } finally { await srv.stop(); }
  });
  test("research only the wanted categories", async () => {
    const srv = await MockServer.start();
    new FakeAI().install(srv);
    try {
      const c = sampleConfig();
      c.research.categories = ["Suppliers"];
      const r = await runAnalysis(sampleEvents(), c, { ai: new AIClient({ provider: "anthropic", model: "m", apiKey: "k", baseUrl: srv.url }) });
      assert.deepEqual(new Set(Object.keys(r.research)), new Set(["Harborlight", "Copperleaf"]));
    } finally { await srv.stop(); }
  });
  test("if the AI notes fail, the stats remain with a note why", async () => {
    const srv = await MockServer.start();
    const fake = new FakeAI().install(srv);
    srv.on("POST", "/v1/messages", r => (r.body.includes("statistical summary") ? [500, {}]
      : [200, { content: [{ type: "text", text: fake.text(r.json.system, r.json.messages[0].content) }] }]));
    try {
      const r = await runAnalysis([event("A", { guests: [att("a@acme.example")] })], cfg({ research: { max_orgs: 0 } }),
        { ai: new AIClient({ provider: "anthropic", model: "m", apiKey: "k", baseUrl: srv.url, maxRetries: 0 }) });
      assert.match(r.notes, /# Meeting summary[\s\S]*AI notes failed/);
    } finally { await srv.stop(); }
  });
});

describe("single-file dashboard export", () => {
  test("script-safe JSON", () => {
    const s = scriptSafeJSON({ x: "</script><script>alert(1)</script> & \u2028" });
    assert.ok(!s.includes("<") && !s.includes(">") && !s.includes("\u2028") && !s.includes("&"));
    assert.deepEqual(JSON.parse(s), { x: "</script><script>alert(1)</script> & \u2028" });
  });
  test("hostile calendar text can't break out of the page", async () => {
    const evil = "</script><script>alert(1)</script><!-- ${x} `";
    const r = await runAnalysis([event(evil, { guests: [att("a@acme.example", evil)] })], cfg());
    const html = buildDashboardHtml(sources(), dashboardData(r), evil);
    assert.equal(html.split("</script>").length - 1, 3, "only the page's own three scripts close");
    assert.ok(!html.includes("<script>alert(1)"));
    assert.ok(html.includes("<title>&lt;/script&gt;"));
  });
  test("self-contained: no external resources", async () => {
    const r = await runAnalysis(sampleEvents(), sampleConfig());
    const html = buildDashboardHtml(sources(), dashboardData(r));
    assert.doesNotMatch(html, /<script[^>]+src=|<link[^>]+href=|@import/);
    assert.ok(html.includes("CalendarDashboard.mount"));
  });
  test("the inlined scripts parse", async () => {
    const r = await runAnalysis([event("A", { guests: [att("a@acme.example")] })], cfg());
    const html = buildDashboardHtml(sources(), dashboardData(r));
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
    assert.equal(scripts.length, 3);
    for (const s of scripts) new vm.Script(s);   // throws on a syntax error
  });
});
