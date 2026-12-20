// web/forms.js (settings form ⇄ settings) and cli.mjs (run as a real process).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ROOT, att, event } from "./helpers.mjs";
import { formToSettings, monthRange, presetMonths, settingsToForm } from "../../web/forms.js";
import { loadConfig } from "../../web/engine/config.js";
import { parseCSV } from "../../web/engine/util.js";

describe("settings form", () => {
  test("round trip", () => {
    const settings = {
      owner: { name: "Morgan", emails: ["me@mine.example"] }, organization: { name: "MyCo", domains: ["mine.example"] },
      team_members: ["Sam"], categories: [{ name: "Clients", keywords: ["renewal", "onboarding"] }, { name: "Hiring" }],
      default_category: "Other", highlighted: [{ name: "Acme", label: "key | account" }], aliases: { NW: "Northwind" },
      domain_names: { "nw.example": "Northwind" }, focus: { categories: ["Clients"], organizations: ["Acme"] },
      labels: { organization: "Account", focus: "Mine" }, vis: { min_meetings: 3 },
      research: { categories: ["Clients"], max_orgs: 5, fields: [{ field: "summary", description: "What: they do" }] },
      analysis: { context: "Track renewals" },
    };
    const form = settingsToForm(loadConfig(settings));
    const back = loadConfig(formToSettings(form, {}));
    const again = loadConfig(settings);
    for (const k of ["owner", "organization", "team_members", "default_category", "highlighted", "aliases", "domain_names", "focus", "labels"]) {
      assert.deepEqual(back[k], again[k], k);
    }
    assert.deepEqual(back.categories.map(c => [c.name, c.keywords]), [["Clients", ["renewal", "onboarding"]], ["Hiring", []]]);
    assert.deepEqual(back.research.fields, [{ field: "summary", description: "What: they do" }]);
    assert.deepEqual([back.research.max_orgs, back.vis.min_meetings, back.analysis.context], [5, 3, "Track renewals"]);
  });
  test("keeps what the form can't edit", () => {
    const prev = { categories: [{ name: "Clients", domains: ["c.example"], organizations: ["Acme"], color: "#123456" }], personal_email_domains: ["x.example"] };
    const out = formToSettings({ ...settingsToForm(loadConfig(prev)), sCategories: "Clients: new" }, prev);
    assert.deepEqual(out.categories, [{ name: "Clients", keywords: ["new"], domains: ["c.example"], organizations: ["Acme"], color: "#123456" }]);
    assert.deepEqual(out.personal_email_domains, ["x.example"]);
  });
  test("tolerates messy input", () => {
    const out = formToSettings({ sCategories: "\n  : nothing\nGood:a, ,b\n", sAliases: "no separator\n= x\nk = v", sResearchMax: "-3", sMinMeetings: "abc", sResearchFields: "nofield\nmy field: d" });
    assert.deepEqual(out.categories, [{ name: "Good", keywords: ["a", "b"] }]);
    assert.deepEqual(out.aliases, { k: "v" });
    assert.deepEqual([out.research.max_orgs, out.vis.min_meetings], [20, 2]);
    assert.deepEqual(out.research.fields, [{ field: "my_field", description: "d" }]);
  });
  test("month ranges", () => {
    assert.deepEqual(monthRange("2026-01", "2026-02"), { startDate: "2026-01-01", endDate: "2026-02-28", timeMin: "2026-01-01T00:00:00Z", timeMax: "2026-02-28T23:59:59Z" });
    assert.equal(monthRange("2024-02", "2024-02").endDate, "2024-02-29");
    assert.equal(monthRange("2026-03", "2026-01"), null);
    assert.equal(monthRange("", "2026-01"), null);
    assert.deepEqual(presetMonths(3, new Date(2026, 0, 15)), { from: "2025-11", to: "2026-01" });
  });
});

describe("command line", () => {
  const cli = (args, env = {}) => spawnSync(process.execPath, [path.join(ROOT, "cli.mjs"), ...args],
    { cwd: ROOT, encoding: "utf8", env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("AI_"))), ...env } });
  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ca-cli-"));

  test("--sample writes every file and a dashboard", () => {
    const out = tmp();
    const r = cli(["--sample", "--out", out]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /AI: off/);
    for (const f of ["meetings.csv", "organizations.csv", "personas.csv", "notes.md", "metadata.json", "dashboard.html", "raw_events.json"]) assert.ok(fs.existsSync(path.join(out, f)), f);
    fs.rmSync(out, { recursive: true });
  });
  test("--events then --rebuild picks up hand edits", () => {
    const dir = tmp(), out = path.join(dir, "out");
    const file = path.join(dir, "my events.json");
    fs.writeFileSync(file, JSON.stringify([event("Kickoff", { guests: [att("a@acme.example", "Dana")] })]));
    let r = cli(["--events", file, "--out", out, "--no-ai"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, "metadata.json"))).calendar_name, "my events");
    const csv = path.join(out, "meetings.csv");
    fs.writeFileSync(csv, fs.readFileSync(csv, "utf8").replace("Kickoff", "Renamed by hand"));
    fs.writeFileSync(path.join(out, "org_research.csv"), "name,summary\nAcme,Hand-written research\n");
    r = cli(["--rebuild", out]);
    assert.equal(r.status, 0, r.stderr);
    const html = fs.readFileSync(path.join(out, "dashboard.html"), "utf8");
    assert.ok(html.includes("Renamed by hand") && html.includes("Hand-written research"));
    assert.equal(parseCSV(fs.readFileSync(csv, "utf8"))[0].title, "Renamed by hand");
    fs.rmSync(dir, { recursive: true });
  });
  test("several --events files are analysed together, one calendar each", () => {
    const dir = tmp(), out = path.join(dir, "out");
    const shared = event("Kickoff", { guests: [att("a@acme.example", "Dana")], ical_uid: "abc@google.com" });
    fs.writeFileSync(path.join(dir, "work.json"), JSON.stringify({ calendar_name: "Work", events: [shared] }));
    fs.writeFileSync(path.join(dir, "personal.json"), JSON.stringify([{ ...shared, event_id: "other-copy" },
      event("Lunch", { start: "2026-03-05T12:00:00+02:00", guests: [att("p@webmail.example", "Pat")] })]));
    const r = cli(["--events", path.join(dir, "work.json"), "--events", path.join(dir, "personal.json"), "--out", out]);
    assert.equal(r.status, 0, r.stderr);
    const meta = JSON.parse(fs.readFileSync(path.join(out, "metadata.json")));
    assert.deepEqual([meta.calendar_name, meta.calendars, meta.events_count], ["Work + personal", ["Work", "personal"], 2]);
    const rows = parseCSV(fs.readFileSync(path.join(out, "meetings.csv"), "utf8"));
    assert.deepEqual(rows.map(x => [x.title, x.calendar]), [["Kickoff", "Work; personal"], ["Lunch", "personal"]]);
    fs.rmSync(dir, { recursive: true });
  });
  test("uses an AI from the environment", async () => {
    const { MockServer, FakeAI } = await import("./helpers.mjs");
    const srv = await MockServer.start();
    new FakeAI().install(srv);
    const out = tmp();
    // spawnSync would block the mock server in this process, so run asynchronously
    const { spawn } = await import("node:child_process");
    const env = { ...process.env, AI_PROVIDER: "openai-compatible", AI_MODEL: "m", AI_BASE_URL: srv.url + "/v1" };
    const code = await new Promise(res => spawn(process.execPath, [path.join(ROOT, "cli.mjs"), "--sample", "--out", out], { cwd: ROOT, env, stdio: "ignore" }).on("exit", res));
    await srv.stop();
    assert.equal(code, 0);
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, "metadata.json"))).ai.provider, "openai-compatible");
    assert.ok(fs.existsSync(path.join(out, "org_research.csv")));
    fs.rmSync(out, { recursive: true });
  });
  test("usage errors", () => {
    assert.equal(cli([]).status, 2);
    assert.equal(cli(["--sample", "--events", "x"]).status, 2);
    assert.equal(cli(["--bogus"]).status, 2);
    assert.equal(cli(["--help"]).status, 0);
    assert.notEqual(cli(["--events", "/nonexistent.json"]).status, 0);
  });
});
