// web/engine/config.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULTS, categoryColors, loadConfig, merge, pickEditable, publicView } from "../../web/engine/config.js";

test("no settings gives neutral defaults", () => {
  const c = loadConfig();
  assert.deepEqual(c.categories, []);
  assert.equal(c.default_category, "External");
  assert.ok(c.personal_email_domains.includes("gmail.com"), "common webmail domains are built in");
  assert.equal(c.labels.organization, "Organization");
});

test("settings merge over defaults, keeping nested defaults", () => {
  const c = loadConfig({ organization: { name: "Acme" }, research: { max_orgs: 3 } });
  assert.equal(c.organization.name, "Acme");
  assert.deepEqual(c.organization.domains, []);
  assert.equal(c.research.max_orgs, 3);
  assert.ok(c.research.fields.length > 0);
});

test("unknown keys are dropped", () => {
  assert.deepEqual(Object.keys(pickEditable({ owner: {}, evil: 1, _path: "x" })), ["owner"]);
  assert.equal(loadConfig({ evil: 1 }).evil, undefined);
});

test("defaults are never mutated", () => {
  const before = JSON.stringify(DEFAULTS);
  const c = loadConfig({ research: { fields: [] }, categories: [{ name: "X" }] });
  c.owner.emails.push("x@y.example");
  c.research.fields.push({ field: "z" });
  assert.equal(JSON.stringify(DEFAULTS), before);
  assert.deepEqual(merge({ a: [1] }, { a: null }), { a: [1] });   // null/undefined don't override
});

test("normalization lowercases and strips", () => {
  const c = loadConfig({ owner: { emails: [" Me@Mine.Example "] }, organization: { domains: ["@Mine.Example"] },
    domain_names: { "NW.Example": "Northwind" } });
  assert.deepEqual(c.owner.emails, ["me@mine.example"]);
  assert.deepEqual(c.organization.domains, ["mine.example"]);
  assert.deepEqual(c.domain_names, { "nw.example": "Northwind" });
});

test("highlighted accepts strings and objects, drops nameless", () => {
  const c = loadConfig({ highlighted: ["Alpha", { name: "Beta", label: "key" }, { label: "no name" }] });
  assert.deepEqual(c.highlighted, [{ name: "Alpha", label: "" }, { name: "Beta", label: "key" }]);
});

test("categories get lists and colors", () => {
  const c = loadConfig({ categories: ["Plain", { name: "Rich", keywords: ["Demo"], domains: ["@X.example"], color: "#123456" }, { keywords: ["x"] }] });
  assert.equal(c.categories.length, 2);
  const [plain, rich] = c.categories;
  assert.deepEqual(plain.keywords, []);
  assert.match(plain.color, /^#/);
  assert.deepEqual(rich.keywords, ["demo"]);
  assert.deepEqual(rich.domains, ["x.example"]);
  assert.equal(rich.color, "#123456");
});

test("category colors and the public view", () => {
  const c = loadConfig({ categories: [{ name: "A", color: "#111111" }], owner: { emails: ["me@mine.example"] } });
  const colors = categoryColors(c, ["A", "Zed", "Internal"]);
  assert.equal(colors.A, "#111111");
  assert.ok(colors.Zed && colors.Internal);
  const pv = publicView(c, ["A"]);
  assert.deepEqual(Object.keys(pv).sort(), ["categoryColors", "focus", "highlighted", "labels", "ownerOrganization", "vis"]);
  assert.ok(!JSON.stringify(pv).includes("me@mine.example"), "owner emails never reach dashboards");
});

test("your categories never get the same colour as Internal, Solo or External", () => {
  const builtin = ["Internal", "Solo", "External"];
  const c = loadConfig({ categories: Array.from({ length: 12 }, (_, i) => `Cat ${i}`) });
  const colors = categoryColors(c, [...builtin, "Extra 1", "Extra 2"]);
  const reserved = builtin.map(b => colors[b]);
  for (const [name, color] of Object.entries(colors)) {
    if (!builtin.includes(name)) assert.ok(!reserved.includes(color), `${name} has ${color}`);
  }
  assert.equal(loadConfig({ categories: [{ name: "Own", color: "#3b82f6" }] }).categories[0].color, "#3b82f6", "a colour you choose is kept");
});
