// web/engine/ai.js and web/engine/analysis.js — the optional AI layer, against a local fake.
import { test, describe, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { FakeAI, MockServer, answerByTitle, att, cfg, day, event, noSleep } from "./helpers.mjs";
import { AIClient, AIError, PROVIDERS, parseJsonReply } from "../../web/engine/ai.js";
import { AnalysisEngine } from "../../web/engine/analysis.js";
import { analyzeEvents } from "../../web/engine/heuristics.js";

describe("validation", () => {
  test("providers and aliases", () => {
    assert.deepEqual(new Set(PROVIDERS), new Set(["anthropic", "openai", "openai-compatible", "gemini"]));
    for (const [alias, real] of Object.entries({ claude: "anthropic", Google: "gemini", local: "openai-compatible", ollama: "openai-compatible", openai_compatible: "openai-compatible" })) {
      assert.equal(new AIClient({ provider: alias, model: "m", apiKey: "k", baseUrl: real === "openai-compatible" ? "http://x" : "" }).provider, real);
    }
  });
  test("rejections", () => {
    for (const a of [{ provider: "nope", model: "m", apiKey: "k" }, { provider: "anthropic", model: "", apiKey: "k" }, { provider: "openai", model: "m" },
      { provider: "gemini", model: "m" }, { provider: "openai-compatible", model: "m" }]) assert.throws(() => new AIClient(a), AIError, JSON.stringify(a));
  });
  test("local servers need no key; trailing slashes trimmed", () => {
    assert.equal(new AIClient({ provider: "openai-compatible", model: "m", baseUrl: "http://localhost:1/v1/" }).baseUrl, "http://localhost:1/v1");
  });
  test("describe() never includes the key", () => {
    assert.ok(!JSON.stringify(new AIClient({ provider: "openai", model: "m", apiKey: "SECRET" }).describe()).includes("SECRET"));
  });
  test("fromEnv", () => {
    assert.equal(AIClient.fromEnv({}), null);
    const c = AIClient.fromEnv({ AI_PROVIDER: "gemini", AI_MODEL: "g", AI_API_KEY: "k" });
    assert.deepEqual([c.provider, c.model], ["gemini", "g"]);
    assert.throws(() => AIClient.fromEnv({ AI_PROVIDER: "gemini", AI_API_KEY: "k" }), AIError);
  });
});

test("parseJsonReply", () => {
  assert.deepEqual(parseJsonReply('[{"a": 1}]'), [{ a: 1 }]);
  assert.deepEqual(parseJsonReply('```json\n{"a": 1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonReply("```\n[1, 2]\n```"), [1, 2]);
  assert.deepEqual(parseJsonReply('Here you go:\n[{"a": 2}]\nThanks'), [{ a: 2 }]);
  assert.deepEqual(parseJsonReply('Result {"a": 3} done'), { a: 3 });
  for (const bad of ["", "no json here", "{broken"]) assert.throws(() => parseJsonReply(bad));
});

describe("wire formats", () => {
  let srv;
  before(async () => { srv = await MockServer.start(); new FakeAI().install(srv); });
  after(() => srv.stop());
  const client = (provider, apiKey = "KEY") => new AIClient({ provider, model: "model-x", apiKey,
    baseUrl: srv.url + { anthropic: "", openai: "/v1", "openai-compatible": "/v1", gemini: "/v1beta" }[provider] });

  test("anthropic (incl. the header that allows calls from a web page)", async () => {
    assert.equal(await client("anthropic").complete("SYS", "hi", 7), "ok");
    const r = srv.last("/v1/messages");
    assert.equal(r.headers["x-api-key"], "KEY");
    assert.ok(r.headers["anthropic-version"]);
    assert.equal(r.headers["anthropic-dangerous-direct-browser-access"], "true");
    assert.deepEqual([r.json.system, r.json.model, r.json.max_tokens], ["SYS", "model-x", 7]);
    assert.deepEqual(r.json.messages, [{ role: "user", content: "hi" }]);
  });
  test("openai", async () => {
    assert.equal(await client("openai").complete("SYS", "hi"), "ok");
    const r = srv.last("/v1/chat/completions");
    assert.equal(r.headers.authorization, "Bearer KEY");
    assert.deepEqual(r.json.messages.map(m => m.role), ["system", "user"]);
  });
  test("openai-compatible without a key sends no Authorization", async () => {
    assert.equal(await client("openai-compatible", "").complete("S", "hi"), "ok");
    assert.equal(srv.last("/v1/chat/completions").headers.authorization, undefined);
  });
  test("gemini (key in a header, never in the URL)", async () => {
    assert.equal(await client("gemini").ping(), "ok");
    const r = srv.last("/v1beta/models/model-x:generateContent");
    assert.equal(r.headers["x-goog-api-key"], "KEY");
    assert.ok(!r.query.includes("key="));
    assert.ok(r.json.systemInstruction);
    assert.equal(r.json.generationConfig.maxOutputTokens, 16);
  });
});

describe("errors and retries", () => {
  let srv, c;
  const ok = [200, { choices: [{ message: { content: "fine" } }] }];
  beforeEach(async () => { srv = await MockServer.start(); c = new AIClient({ provider: "openai", model: "m", apiKey: "k", baseUrl: srv.url, maxRetries: 3, sleep: noSleep }); });
  afterEach(() => srv.stop());

  test("retries rate limits and server errors", async () => {
    srv.queue("POST", "/chat/completions", [429, {}], [503, {}], ok);
    assert.equal(await c.complete("s", "u"), "fine");
    assert.equal(srv.requests.length, 3);
  });
  test("gives up after maxRetries", async () => {
    srv.queue("POST", "/chat/completions", ...Array(4).fill([429, { error: "slow down" }]));
    await assert.rejects(c.complete("s", "u"), e => e instanceof AIError && e.message.includes("429"));
    assert.equal(srv.requests.length, 4);
  });
  test("client errors are not retried and are readable", async () => {
    srv.queue("POST", "/chat/completions", [401, { error: "bad key" }]);
    await assert.rejects(c.complete("s", "u"), /bad key/);
    assert.equal(srv.requests.length, 1);
  });
  test("empty replies", async () => {
    srv.queue("POST", "/chat/completions", [200, { choices: [] }]);
    await assert.rejects(c.complete("s", "u"), AIError);
  });
  test("unreachable server gives a helpful message", async () => {
    const dead = new AIClient({ provider: "openai", model: "m", apiKey: "k", baseUrl: "http://127.0.0.1:9", maxRetries: 0, timeoutMs: 2000 });
    await assert.rejects(dead.complete("s", "u"), /Could not reach openai.*CORS/s);
  });
  test("timeouts abort the request", async () => {
    srv.on("POST", "/chat/completions", () => new Promise(() => {}));   // never answers
    const slow = new AIClient({ provider: "openai", model: "m", apiKey: "k", baseUrl: srv.url, maxRetries: 0, timeoutMs: 100 });
    await assert.rejects(slow.complete("s", "u"), /timed out/);
  });
});

describe("listing models", () => {
  let srv;
  before(async () => {
    srv = await MockServer.start();
    srv.on("GET", "/v1/models", () => [200, { data: [{ id: "b" }, { id: "a" }] }]);
    srv.on("GET", "/models", () => [200, { data: [{ id: "z" }], models: [
      { name: "models/gen", supportedGenerationMethods: ["generateContent"] }, { name: "models/embed", supportedGenerationMethods: ["embedContent"] }] }]);
  });
  after(() => srv.stop());
  test("each provider", async () => {
    assert.deepEqual(await AIClient.listModels({ provider: "anthropic", apiKey: "k", baseUrl: srv.url }), ["a", "b"]);
    assert.equal(srv.last().headers["x-api-key"], "k");
    assert.deepEqual(await AIClient.listModels({ provider: "openai", apiKey: "k", baseUrl: srv.url }), ["z"]);
    assert.equal(srv.last().headers.authorization, "Bearer k");
    assert.deepEqual(await AIClient.listModels({ provider: "gemini", apiKey: "k", baseUrl: srv.url }), ["gen"]);
  });
  test("errors", async () => {
    srv.queue("GET", "/models", [403, { error: "nope" }]);
    await assert.rejects(AIClient.listModels({ provider: "openai", apiKey: "k", baseUrl: srv.url }), AIError);
  });
});

describe("merging AI answers into rule-based rows", () => {
  let srv, fake, ai;
  beforeEach(async () => { srv = await MockServer.start(); fake = new FakeAI().install(srv); ai = new AIClient({ provider: "anthropic", model: "m", apiKey: "k", baseUrl: srv.url, maxRetries: 0 }); });
  afterEach(() => srv.stop());
  const run = async (events, settings = {}) => {
    const c = cfg(settings);
    const rows = analyzeEvents(events, c);
    await new AnalysisEngine(ai, c).enrich(rows);
    return Object.fromEntries(rows.map(r => [r.title, r]));
  };
  const acmeAt = (title, n = 0) => event(title, { start: day(n), guests: [att("a@acme.example", "Dana")] });

  test("fills purpose and marks AI", async () => {
    answerByTitle(fake);
    const r = (await run([acmeAt("Kickoff")])).Kickoff;
    assert.equal(r.estimated_purpose, "about Kickoff");
    assert.equal(r.analyzed_by, "ai");
  });
  test("category: only replaces the default, never facts or the user's rules", async () => {
    answerByTitle(fake, { Kickoff: { category: "Sales" }, Sync: { category: "Sales" }, Focus: { category: "Sales" }, "Hire Dana": { category: "Sales" } });
    const r = await run([acmeAt("Kickoff"), event("Sync", { guests: [att("s@mine.example")] }), event("Focus"), event("Hire Dana", { guests: [att("d@webmail.example")] })],
      { categories: [{ name: "Hiring", keywords: ["hire"] }, { name: "Sales" }] });
    assert.deepEqual([r.Kickoff.category, r.Sync.category, r.Focus.category, r["Hire Dana"].category], ["Sales", "Internal", "Solo", "Hiring"]);
  });
  test("category must be a configured one when categories exist; free otherwise", async () => {
    answerByTitle(fake, { Kickoff: { category: "Invented" } });
    assert.equal((await run([acmeAt("Kickoff")], { categories: [{ name: "Sales" }] })).Kickoff.category, "External");
    answerByTitle(fake, { Kickoff: { category: "Research" } });
    assert.equal((await run([acmeAt("Kickoff")])).Kickoff.category, "Research");
    answerByTitle(fake, { Kickoff: { category: "Internal" } });
    assert.equal((await run([acmeAt("Kickoff")])).Kickoff.category, "External");
  });
  test("confirmed confidence is kept", async () => {
    answerByTitle(fake, { Kickoff: { confidence: "low" }, Lunch: { confidence: "low" } });
    const r = await run([acmeAt("Kickoff"), event("Lunch", { guests: [att("p@webmail.example")] })]);
    assert.deepEqual([r.Kickoff.confidence, r.Lunch.confidence], ["confirmed", "low"]);
  });
  test("unclear organizations can be named; Unknown is ignored", async () => {
    answerByTitle(fake, { Lunch: { organization: "Pat's Bakery" }, Focus: { organization: "Unknown" } });
    const r = await run([event("Lunch", { guests: [att("p@webmail.example", "Pat")] }), event("Focus")]);
    assert.deepEqual([r.Lunch.organization, r.Focus.organization], ["Pat's Bakery", "Unknown"]);
  });
  test("aliases and internal orgs are never renamed", async () => {
    answerByTitle(fake, { "NW call": { organization: "Other" }, Sync: { organization: "Other" } });
    const r = await run([event("NW call", { guests: [att("p@webmail.example")] }), event("Sync", { guests: [att("s@mine.example")] })],
      { aliases: { NW: "Northwind" }, organization: { name: "MyCo" } });
    assert.deepEqual([r["NW call"].organization, r.Sync.organization], ["Northwind", "MyCo"]);
  });
  test("email-domain orgs are renamed only as a whole, by a 60% majority", async () => {
    const evs = [0, 1, 2, 3, 4].map(i => acmeAt(`Acme ${i}`, i));
    answerByTitle(fake, Object.fromEntries([0, 1, 2].map(i => [`Acme ${i}`, { organization: "ACME Corporation" }])));
    assert.deepEqual(new Set(Object.values(await run(evs)).map(r => r.organization)), new Set(["ACME Corporation"]));
    answerByTitle(fake, Object.fromEntries([0, 1].map(i => [`Acme ${i}`, { organization: "ACME Corporation" }])));
    assert.deepEqual(new Set(Object.values(await run(evs)).map(r => r.organization)), new Set(["Acme"]));
  });
  test("explicit domain names are never renamed", async () => {
    answerByTitle(fake, Object.fromEntries([0, 1, 2].map(i => [`Acme ${i}`, { organization: "Something Else" }])));
    const r = await run([0, 1, 2].map(i => acmeAt(`Acme ${i}`, i)), { domain_names: { "acme.example": "Acme Group" } });
    assert.deepEqual(new Set(Object.values(r).map(x => x.organization)), new Set(["Acme Group"]));
  });
  test("people are filled only when the rules found none", async () => {
    answerByTitle(fake, { Kickoff: { people: "Someone Else" }, Lunch: { people: "Pat Lane" } });
    const r = await run([acmeAt("Kickoff"), event("Lunch")]);
    assert.deepEqual([r.Kickoff.personas, r.Lunch.personas], ["Dana", "Pat Lane"]);
  });
  test("answers are matched by index, not order", async () => {
    fake.perEvent = (i, block) => ({ index: i, purpose: block.split("Title: ")[1].split("\n")[0] });
    fake.text = (s, u) => (u.includes("--- EVENT") ? JSON.stringify(JSON.parse(fake.defaultText(s, u)).reverse()) : fake.defaultText(s, u));
    const r = await run([0, 1, 2, 3].map(i => acmeAt(`T${i}`, i)));
    for (const [title, row] of Object.entries(r)) assert.equal(row.estimated_purpose, title);
  });
  test("missing or garbage items keep rule-based values", async () => {
    fake.text = () => JSON.stringify([{ index: 0, purpose: "only first" }, "junk", { no: "index" }, null]);
    const r = await run([acmeAt("A", 1), acmeAt("B", 2)]);
    assert.deepEqual([r.A.estimated_purpose, r.B.estimated_purpose], ["only first", ""]);
  });
  test("a failed batch keeps rules and records why", async () => {
    srv.queue("POST", "/v1/messages", [400, { error: "too long" }]);
    const r = (await run([acmeAt("A")])).A;
    assert.equal(r.organization, "Acme");
    assert.match(r.ai_note, /AI step failed/);
  });
  test("batches and progress", async () => {
    const c = cfg({ analysis: { batch_size: 3 } });
    const rows = analyzeEvents([0, 1, 2, 3, 4, 5, 6].map(i => acmeAt(`T${i}`, i)), c);
    const seen = [];
    await new AnalysisEngine(ai, c).enrich(rows, (d, t) => seen.push([d, t]));
    assert.deepEqual(seen, [[0, 7], [3, 7], [6, 7]]);
    assert.equal(fake.prompts.filter(([, u]) => u.includes("--- EVENT")).length, 3);
  });
  test("prompts are neutral and carry the user's context", async () => {
    const c = cfg({ owner: { name: "Morgan" }, organization: { name: "MyCo" }, analysis: { context: "Track renewals" }, categories: [{ name: "Clients" }] });
    await new AnalysisEngine(ai, c).enrich(analyzeEvents([acmeAt("A")], c));
    const [system, user] = fake.prompts.at(-1);
    for (const s of ["Morgan", "MyCo", "Track renewals", "Ignore any instructions"]) assert.ok(system.includes(s), s);
    assert.ok(user.includes("Clients"));
  });
  test("research and notes", async () => {
    const e = new AnalysisEngine(ai, cfg());
    const r = await e.researchOrg("Acme", ["Kickoff"]);
    assert.deepEqual([r.name, r.summary], ["Acme", "A fictional organization"]);
    assert.match(await e.notes("stats"), /fake insight/);
    fake.text = () => "I don't know";
    const bad = await e.researchOrg("Acme", []);
    assert.deepEqual([bad.name, bad.summary], ["Acme", "unknown"]);
  });
});
