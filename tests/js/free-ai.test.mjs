// Making AI practical on free tiers and without any key:
// - "Ask my AI app": a ready-made question to share with the user's own Claude/Gemini/ChatGPT app
// - fewer requests (bigger batches, one research request), and waiting as long as the provider asks
// - picking a sensible default model after "Load models"
import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { FakeAI, MockServer, cfg, sampleConfig, sampleEvents } from "./helpers.mjs";
import { AIClient } from "../../web/engine/ai.js";
import { AnalysisEngine } from "../../web/engine/analysis.js";
import { buildAskPrompt } from "../../web/engine/prompt.js";
import { runAnalysis } from "../../web/engine/pipeline.js";
import { DEFAULTS } from "../../web/engine/config.js";
import { pickDefaultModel } from "../../web/forms.js";

describe("Ask my AI app: the shared question", async () => {
  const result = await runAnalysis(sampleEvents(), sampleConfig(), { today: "2026-12-20", meta: { calendar_name: "Work + Personal", start_date: "2026-07-01", end_date: "2026-12-31" } });
  const text = buildAskPrompt(result, { context: "Which relationships need attention?" });

  test("asks a clear question and includes the user's goal", () => {
    assert.match(text, /^You are helping me understand my own calendar/);
    assert.ok(text.includes("Which relationships need attention?"));
    assert.ok(text.includes("2026-07-01 → 2026-12-31"));
  });
  test("includes the summary and a table of organizations", () => {
    assert.ok(text.includes("# Meeting summary"));
    assert.ok(text.includes("| Organization | Category | Meetings | People | First met | Last met |"));
    assert.ok(text.includes("| Quillworks |"));
  });
  test("shares no people's names, email addresses or meeting titles", () => {
    for (const m of result.meetings) {
      for (const p of m.persona.split(";").map(s => s.trim()).filter(Boolean)) assert.ok(!text.includes(p), `person ${p}`);
      if (m.title.length > 12) assert.ok(!text.includes(m.title), `title ${m.title}`);
    }
    assert.doesNotMatch(text, /[\w.+-]+@[\w-]+\.[a-z]{2,}/);
  });
  test("stays short enough to share between phone apps", () => {
    const many = { ...result, organizations: Array.from({ length: 500 }, (_, i) => ({ ...result.organizations[0], organization: `Org ${i}` })) };
    const long = buildAskPrompt(many);
    assert.ok(long.length <= 12000, String(long.length));
    assert.ok(long.includes("(and 470 more)"));
  });
  test("works with no context and an empty analysis", () => {
    const empty = buildAskPrompt({ meta: {}, organizations: [], summary: "# Notes\n\nNo meetings in this range.\n" });
    assert.ok(empty.includes("No meetings"));
    assert.ok(!empty.includes("My goal"));
  });
});

describe("fewer AI requests", () => {
  let srv, fake;
  beforeEach(async () => { srv = await MockServer.start(); fake = new FakeAI().install(srv); });
  afterEach(() => srv.stop());

  test("meetings go 20 to a request by default", () => {
    assert.equal(DEFAULTS.analysis.batch_size, 20);
  });
  test("organizations are researched together in one request", async () => {
    const ai = new AIClient({ provider: "anthropic", model: "m", apiKey: "k", baseUrl: srv.url, maxRetries: 0 });
    const out = await new AnalysisEngine(ai, cfg()).researchOrgs([
      { name: "Acme", examples: ["Kickoff"] }, { name: "Bluepeak", examples: [] }, { name: "Quillworks", examples: ["Demo"] }]);
    assert.deepEqual(Object.keys(out), ["Acme", "Bluepeak", "Quillworks"]);
    assert.equal(out.Acme.summary, "A fictional organization");
    assert.equal(out.Acme.name, "Acme");
    assert.equal(fake.prompts.filter(([, u]) => u.startsWith("Organizations:")).length, 1);
  });
  test("missing or broken research answers become 'unknown', never invented", async () => {
    fake.text = () => JSON.stringify({ Acme: { summary: "ok" }, Stranger: { summary: "not asked for" } });
    const ai = new AIClient({ provider: "anthropic", model: "m", apiKey: "k", baseUrl: srv.url, maxRetries: 0 });
    const out = await new AnalysisEngine(ai, cfg()).researchOrgs([{ name: "Acme", examples: [] }, { name: "Bluepeak", examples: [] }]);
    assert.deepEqual(Object.keys(out), ["Acme", "Bluepeak"]);
    assert.equal(out.Acme.summary, "ok");
    assert.equal(out.Bluepeak.summary, "unknown");
    fake.text = () => "no idea";
    assert.equal((await new AnalysisEngine(ai, cfg()).researchOrgs([{ name: "Acme", examples: [] }])).Acme.size, "unknown");
  });
  test("a full sample run needs only a handful of requests", async () => {
    const ai = new AIClient({ provider: "gemini", model: "g", apiKey: "k", baseUrl: srv.url, maxRetries: 0 });
    const r = await runAnalysis(sampleEvents(), sampleConfig(), { ai });
    const requests = srv.requests.filter(q => q.method === "POST").length;
    assert.equal(requests, Math.ceil(sampleEvents().filter(e => e.status !== "cancelled").length / 20) + Math.ceil(r.meta.research_count / 10) + 1);
    assert.ok(requests <= 9, String(requests));
  });
});

describe("rate limits: wait as long as the provider asks", () => {
  let srv;
  const ok = [200, { candidates: [{ content: { parts: [{ text: "fine" }] } }] }];
  beforeEach(async () => { srv = await MockServer.start(); });
  afterEach(() => srv.stop());

  test("Gemini's retryDelay is honoured and reported", async () => {
    const waits = [], reported = [];
    srv.queue("POST", "/models/g:generateContent", [429, { error: { code: 429, status: "RESOURCE_EXHAUSTED",
      details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "37s" }] } }], ok);
    const c = new AIClient({ provider: "gemini", model: "g", apiKey: "k", baseUrl: srv.url, sleep: ms => (waits.push(ms), Promise.resolve()), onWait: ms => reported.push(ms) });
    assert.equal(await c.complete("s", "u"), "fine");
    assert.deepEqual(waits, [37000]);
    assert.deepEqual(reported, [37000]);
  });
  test("a Retry-After header is honoured", async () => {
    const waits = [];
    srv.on("POST", "/chat/completions", () => [200, { choices: [{ message: { content: "x" } }] }]);
    // MockServer can't set headers per reply, so check the parsing helper directly
    const { retryHintMs } = await import("../../web/engine/ai.js");
    assert.equal(retryHintMs({ get: h => (h === "retry-after" ? "3" : null) }, ""), 3000);
    assert.equal(retryHintMs({ get: () => null }, JSON.stringify({ error: { details: [{ retryDelay: "1.5s" }] } })), 1500);
    assert.equal(retryHintMs({ get: () => null }, "not json"), 0);
    assert.equal(retryHintMs({ get: h => (h === "retry-after" ? "9999" : null) }, ""), 120000);   // capped at 2 minutes
  });
  test("without a hint, backoff doubles as before", async () => {
    const waits = [];
    srv.queue("POST", "/models/g:generateContent", [429, {}], [429, {}], ok);
    const c = new AIClient({ provider: "gemini", model: "g", apiKey: "k", baseUrl: srv.url, sleep: ms => (waits.push(ms), Promise.resolve()) });
    await c.complete("s", "u");
    assert.deepEqual(waits, [2000, 4000]);
  });
});

describe("default model after Load models", () => {
  test("Gemini: a stable Flash model", () => {
    assert.equal(pickDefaultModel("gemini", ["gemini-2.5-pro", "gemini-3-flash", "gemini-3-flash-lite", "gemini-3-flash-image-preview", "gemini-3-flash-tts", "embedding-001"]), "gemini-3-flash");
    assert.equal(pickDefaultModel("gemini", ["gemini-3-flash-preview", "gemini-2.5-pro"]), "gemini-3-flash-preview");
  });
  test("Anthropic: the newest Sonnet; OpenAI: a mini model", () => {
    assert.equal(pickDefaultModel("anthropic", ["claude-haiku-5-5", "claude-sonnet-4-5", "claude-sonnet-5-5", "claude-opus-5-5"]), "claude-sonnet-5-5");
    assert.equal(pickDefaultModel("openai", ["gpt-5", "gpt-5-mini", "text-embedding-3-small", "whisper-1"]), "gpt-5-mini");
  });
  test("falls back to the first model, or nothing", () => {
    assert.equal(pickDefaultModel("openai-compatible", ["llama3.1", "qwen"]), "llama3.1");
    assert.equal(pickDefaultModel("gemini", []), "");
  });
});
