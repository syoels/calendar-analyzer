// Adding calendars to an analysis after the fact: merging into the stored events, naming
// calendars from several accounts, and reusing earlier AI answers so only new meetings go to the AI.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { FakeAI, MockServer, answerByTitle, att, cfg, day, event } from "./helpers.mjs";
import { dashboardData, eventKey, extendCalendars, mergeCalendars, nameCalendars, runAnalysis } from "../../web/engine/pipeline.js";
import { AIClient } from "../../web/engine/ai.js";

const meet = (title, n, email, extra = {}) => event(title, { start: day(n), guests: [att(email, title + " guest")], ...extra });
const work = () => [meet("Acme kickoff", 1, "dana@acme.example"), meet("Globex sync", 2, "lee@globex.example"),
  meet("Shared review", 3, "sam@acme.example", { ical_uid: "shared@google.com" })];
const personal = () => [meet("Initech intro", 4, "kim@initech.example"),
  { ...meet("Shared review", 3, "sam@acme.example", { ical_uid: "shared@google.com" }), event_id: "copy-in-personal" }];
const titlesSent = fake => fake.prompts.filter(([, u]) => u.includes("--- EVENT")).flatMap(([, u]) => [...u.matchAll(/^Title: (.*)$/gm)].map(m => m[1]));
const researchAsked = fake => fake.prompts.filter(([, u]) => u.startsWith("Organizations:"))
  .flatMap(([, u]) => u.split("\n\n")[0].split("\n").slice(1).map(l => l.replace(/^- /, "").replace(/ \(seen in:.*\)$/, "")));

async function withAI(fn) {
  const srv = await MockServer.start();
  const fake = new FakeAI();
  fake.down = false;
  srv.on("POST", "/v1/messages", r => fake.down ? [503, { error: { message: "down" } }]
    : [200, { content: [{ type: "text", text: fake.text(r.json.system, r.json.messages[0].content) }] }]);
  answerByTitle(fake);
  try { return await fn(fake, new AIClient({ provider: "anthropic", model: "m", apiKey: "k", baseUrl: srv.url, maxRetries: 0 })); }
  finally { await srv.stop(); }
}

describe("extendCalendars", () => {
  test("keeps the stored events and their calendars, adds the new calendar, counts shared meetings once", () => {
    const before = mergeCalendars([{ name: "Work", events: work() }]);
    const after = extendCalendars(before, [{ name: "Personal", events: personal() }]);
    assert.equal(after.length, 4);
    assert.deepEqual(after.map(e => [e.title, e.calendars]), [
      ["Acme kickoff", ["Work"]], ["Globex sync", ["Work"]], ["Shared review", ["Work", "Personal"]], ["Initech intro", ["Personal"]]]);
    assert.deepEqual(before.find(e => e.title === "Shared review").calendars, ["Work"], "the stored events are not changed");
  });

  test("events stored in several calendars stay in all of them", () => {
    const w = work();
    const before = mergeCalendars([{ name: "Work", events: w }, { name: "Team", events: w.slice(0, 1) }]);
    const after = extendCalendars(before, [{ name: "Personal", events: [] }]);
    assert.deepEqual(after[0].calendars, ["Work", "Team"]);
    assert.equal(after.length, 3);
  });

  test("eventKey is how meetings are matched: iCal UID (or id) plus start", () => {
    const a = meet("X", 1, "a@acme.example", { ical_uid: "u@google.com" });
    assert.equal(eventKey(a), eventKey({ ...a, event_id: "other" }));
    assert.notEqual(eventKey(a), eventKey({ ...a, start: day(2) }));
  });
});

describe("nameCalendars", () => {
  test("uses the calendar's name, and adds the account only where names repeat", () => {
    const cals = [{ summary: "Work", account: "a@one.example" }, { summary: "Family", account: "b@two.example" }, { summary: "Work", account: "b@two.example" }];
    assert.deepEqual(nameCalendars(cals), ["Work (a@one.example)", "Family", "Work (b@two.example)"]);
  });

  test("avoids names already in the analysis", () => {
    assert.deepEqual(nameCalendars([{ summary: "Work", account: "b@two.example" }], ["Work"]), ["Work (b@two.example)"]);
    assert.deepEqual(nameCalendars([{ summary: "", id: "cal-id", account: "" }]), ["cal-id"]);
  });
});

describe("reusing earlier AI answers", () => {
  test("only new meetings and new organizations go to the AI; earlier answers stay the same", () => withAI(async (fake, ai) => {
    const c = cfg();
    const first = await runAnalysis(mergeCalendars([{ name: "Work", events: work() }]), c, { ai });
    assert.equal(Object.keys(first.aiAnswers).length, 3);
    assert.deepEqual(titlesSent(fake).sort(), ["Acme kickoff", "Globex sync", "Shared review"]);

    fake.prompts.length = 0;
    const events = extendCalendars(first.events, [{ name: "Personal", events: personal() }]);
    const second = await runAnalysis(events, c, { ai, reuse: first });
    assert.deepEqual(titlesSent(fake), ["Initech intro"], "only the new meeting is sent");
    assert.deepEqual(researchAsked(fake), ["Initech"], "only the new organization is researched");
    for (const m of first.meetings) {
      const again = second.meetings.find(x => x.title === m.title);
      assert.equal(again.estimated_purpose, m.estimated_purpose);
      assert.equal(again.organization, m.organization);
    }
    assert.equal(second.meetings.find(m => m.title === "Initech intro").estimated_purpose, "about Initech intro");
    assert.deepEqual(Object.keys(second.research).sort(), ["Acme", "Globex", "Initech"]);
    assert.equal(Object.keys(second.aiAnswers).length, 4);
    assert.match(second.notes, /fake insight/);
  }));

  test("without AI now, earlier answers are kept and new meetings use rules only", () => withAI(async (fake, ai) => {
    const c = cfg();
    const first = await runAnalysis(mergeCalendars([{ name: "Work", events: work() }]), c, { ai });
    fake.prompts.length = 0;
    const events = extendCalendars(first.events, [{ name: "Personal", events: personal() }]);
    const second = await runAnalysis(events, c, { reuse: first, meta: { ai: first.meta.ai } });
    assert.equal(fake.prompts.length, 0, "no AI requests");
    assert.equal(second.meetings.find(m => m.title === "Acme kickoff").estimated_purpose, "about Acme kickoff");
    assert.equal(second.meetings.find(m => m.title === "Initech intro").estimated_purpose, "");
    assert.ok(second.research.Acme, "earlier research kept");
    assert.ok(!second.research.Initech);
    assert.deepEqual(second.meta.ai, first.meta.ai);
  }));

  test("a meeting whose AI request failed is not remembered, so the next update tries it again", () => withAI(async (fake, ai) => {
    const c = cfg();
    fake.down = true;
    const first = await runAnalysis(mergeCalendars([{ name: "Work", events: work() }]), c, { ai });
    assert.deepEqual(first.aiAnswers, {});
    fake.down = false;
    const second = await runAnalysis(extendCalendars(first.events, [{ name: "Personal", events: [] }]), c, { ai, reuse: first });
    assert.deepEqual(titlesSent(fake).sort(), ["Acme kickoff", "Globex sync", "Shared review"]);
    assert.ok(second.meetings.every(m => m.estimated_purpose));
  }));

  test("an analysis made before this feature (no stored answers) simply asks again", () => withAI(async (fake, ai) => {
    const c = cfg();
    const first = await runAnalysis(mergeCalendars([{ name: "Work", events: work() }]), c, { ai });
    delete first.aiAnswers;
    fake.prompts.length = 0;
    await runAnalysis(first.events, c, { ai, reuse: first });
    assert.equal(titlesSent(fake).length, 3);
  }));

  test("stored answers are not part of the dashboard data or exported files", () => withAI(async (fake, ai) => {
    const r = await runAnalysis(mergeCalendars([{ name: "Work", events: work() }]), cfg(), { ai });
    assert.ok(!("aiAnswers" in dashboardData(r)));
  }));
});
