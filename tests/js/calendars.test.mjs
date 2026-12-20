// Analysing several calendars together: merging, de-duplication and the calendar column.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { att, cfg, day, event } from "./helpers.mjs";
import { mergeCalendars, runAnalysis, analysisFiles } from "../../web/engine/pipeline.js";
import { parseEvent } from "../../web/engine/google.js";
import { parseCSV } from "../../web/engine/util.js";
import { MEETING_FIELDS } from "../../web/engine/tables.js";

const acme = (title, n, extra = {}) => event(title, { start: day(n), guests: [att("dana@acme.example", "Dana")], ...extra });

describe("mergeCalendars", () => {
  test("combines calendars, tags each event with its calendar, sorts by time", () => {
    const merged = mergeCalendars([
      { name: "Work", events: [acme("B", 3), acme("A", 1)] },
      { name: "Personal", events: [event("Dentist", { start: day(2) })] },
    ]);
    assert.deepEqual(merged.map(e => [e.title, e.calendars]), [["A", ["Work"]], ["Dentist", ["Personal"]], ["B", ["Work"]]]);
  });

  test("the same meeting in two calendars counts once, listed under both", () => {
    const inv = acme("Kickoff", 1, { ical_uid: "abc@google.com" });
    const copy = { ...inv, event_id: "different-id-in-other-calendar" };
    const merged = mergeCalendars([{ name: "Work", events: [inv] }, { name: "Personal", events: [copy] }]);
    assert.equal(merged.length, 1);
    assert.deepEqual(merged[0].calendars, ["Work", "Personal"]);
  });

  test("recurring instances share an iCal UID but are different meetings", () => {
    const a = acme("Weekly", 1, { ical_uid: "series@google.com" });
    const b = acme("Weekly", 8, { ical_uid: "series@google.com" });
    assert.equal(mergeCalendars([{ name: "Work", events: [a, b] }, { name: "Team", events: [b] }]).length, 2);
  });

  test("without an iCal UID, the event id identifies the meeting", () => {
    const e = acme("X", 1, { ical_uid: "" });
    assert.equal(mergeCalendars([{ name: "A", events: [e] }, { name: "B", events: [{ ...e }] }]).length, 1);
    assert.equal(mergeCalendars([{ name: "A", events: [e] }, { name: "B", events: [{ ...e, event_id: "other" }] }]).length, 2);
  });

  test("time order is by real time, across time zones and all-day events", () => {
    const merged = mergeCalendars([{ name: "A", events: [
      event("late-utc", { start: "2026-03-02T09:30:00Z" }),
      event("early-local", { start: "2026-03-02T10:00:00+02:00" }),     // = 08:00Z
      event("all-day", { start: "2026-03-01" }),
    ] }]);
    assert.deepEqual(merged.map(e => e.title), ["all-day", "early-local", "late-utc"]);
  });

  test("inputs are not modified", () => {
    const e = acme("A", 1);
    mergeCalendars([{ name: "Work", events: [e] }]);
    assert.equal(e.calendars, undefined);
  });

  test("an empty selection gives no events", () => {
    assert.deepEqual(mergeCalendars([]), []);
    assert.deepEqual(mergeCalendars([{ name: "Empty", events: [] }]), []);
  });
});

describe("the calendar column", () => {
  test("meetings record which calendar(s) they came from", async () => {
    const inv = acme("Kickoff", 1, { ical_uid: "abc@google.com" });
    const events = mergeCalendars([
      { name: "Work", events: [inv, acme("Review", 2)] },
      { name: "Personal", events: [{ ...inv, event_id: "x" }, event("Lunch", { start: day(3), guests: [att("p@webmail.example", "Pat")] })] },
    ]);
    const r = await runAnalysis(events, cfg(), { meta: { calendars: ["Work", "Personal"] } });
    const by = Object.fromEntries(r.meetings.map(m => [m.title, m.calendar]));
    assert.deepEqual(by, { Kickoff: "Work; Personal", Review: "Work", Lunch: "Personal" });
    assert.equal(r.meta.events_count, 3);
    assert.deepEqual(r.meta.calendars, ["Work", "Personal"]);
    assert.ok(MEETING_FIELDS.includes("calendar"));
    assert.equal(parseCSV(analysisFiles(r)["meetings.csv"])[0].calendar, "Work; Personal");
  });

  test("single-calendar and older data simply leave it empty", async () => {
    const r = await runAnalysis([acme("A", 1)], cfg());
    assert.equal(r.meetings[0].calendar, "");
  });
});

test("Google events carry their iCal UID (used to spot the same meeting across calendars)", () => {
  assert.equal(parseEvent({ id: "e1", iCalUID: "abc@google.com" }).ical_uid, "abc@google.com");
  assert.equal(parseEvent({}).ical_uid, "");
});
