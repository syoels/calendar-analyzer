// web/engine/heuristics.js — rule-based analysis (works with no AI)
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { att, cfg, day, event, sampleConfig, sampleEvents, ME } from "./helpers.mjs";
import * as h from "../../web/engine/heuristics.js";

const analyze = (events, settings = {}) => h.analyzeEvents(events, cfg(settings));
const one = (events, title, settings) => analyze(events, settings).find(r => r.title === title);

describe("helpers", () => {
  test("domainToName", () => {
    const c = cfg({ domain_names: { "odd.example": "Proper Name", "parent.example": "Parent Co" } });
    const cases = { "acme.example": "Acme", "acme-labs.example": "Acme Labs", "mail.acme.example": "Acme",
      "www.acme_corp.example": "Acme Corp", "acme.co.uk": "Acme", "acme.com.au": "Acme",
      "odd.example": "Proper Name", "eu.sub.parent.example": "Parent Co", "ACME.EXAMPLE": "Acme" };
    for (const [d, want] of Object.entries(cases)) assert.equal(h.domainToName(d, c), want, d);
  });
  test("norm and similarity", () => {
    assert.equal(h.norm("Acme, Inc."), "acme");
    assert.equal(h.norm("The Acme Company Ltd"), "acme");
    assert.ok(h.similarity("Northwind", "Nortwind") > 0.85);
    assert.equal(h.similarity("", "x"), 0);
  });
  test("personLabel", () => {
    assert.equal(h.personLabel({ name: "Dana Fox", email: "d@x.example" }), "Dana Fox");
    assert.equal(h.personLabel({ name: "", email: "dana.fox@x.example" }), "Dana Fox");
    assert.equal(h.personLabel({ name: " ", email: "dana_fox@x.example" }), "Dana Fox");
  });
  test("meetingMode", () => {
    assert.equal(h.meetingMode({ hangout_link: "https://meet.google.com/x" }), "video");
    assert.equal(h.meetingMode({ location: "https://zoom.us/j/1" }), "video");
    assert.equal(h.meetingMode({ description: "join on teams.microsoft.com" }), "video");
    assert.equal(h.meetingMode({ location: "Room 4" }), "in-person");
    assert.equal(h.meetingMode({}), "");
  });
  test("duration and timestamp", () => {
    assert.equal(h.durationMinutes({ start: "2026-03-02T10:00:00+02:00", end: "2026-03-02T11:15:00+02:00" }), 75);
    assert.equal(h.durationMinutes({ start: "2026-03-02", end: "2026-03-03" }), "");
    assert.equal(h.durationMinutes({ start: "bad T", end: "worse T" }), "");
    assert.equal(h.toTimestamp("2026-03-02T10:05:00+02:00"), "2026-03-02 10:05");
    assert.equal(h.toTimestamp("2026-03-02"), "2026-03-02 00:00");
    assert.equal(h.emailDomain("A@B.Example"), "b.example");
    assert.equal(h.emailDomain("nobody"), "");
  });
});

describe("matching organizations in titles", () => {
  const m = () => { const x = new h.OrgMatcher(cfg({ aliases: { NW: "Northwind", "blue peak": "Bluepeak" }, highlighted: ["Silverline Labs"] })); x.add("Quillworks"); return x; };
  test("aliases, whole or inside a title, on word boundaries", () => {
    assert.deepEqual(m().fromTitle("nw"), ["Northwind", "alias"]);
    assert.deepEqual(m().fromTitle("Prep for NW call"), ["Northwind", "alias"]);
    assert.deepEqual(m().fromTitle("Blue Peak sync"), ["Bluepeak", "alias"]);
    assert.notEqual(m().fromTitle("Snwing practice")[0], "Northwind");
  });
  test("exact and fuzzy", () => {
    assert.deepEqual(m().fromTitle("Quillworks"), ["Quillworks", "exact"]);
    assert.equal(m().fromTitle("Quilworks")[0], "Quillworks");
    assert.equal(m().fromTitle("Silverline")[0], "Silverline Labs");
    assert.deepEqual(m().fromTitle("Dentist"), [null, null]);
    assert.deepEqual(m().fromTitle(""), [null, null]);
  });
  test("canonical names", () => {
    assert.equal(m().canonical("QUILLWORKS"), "Quillworks");
    assert.equal(m().canonical("nw"), "Northwind");
    assert.equal(m().canonical("Totally New"), "Totally New");
  });
});

describe("analyzeEvents", () => {
  test("organization from the most common external domain", () => {
    const r = analyze([event("Kickoff", { guests: [att("a@acme.example", "A"), att("b@acme.example", "B"), att("c@other.example", "C")] })])[0];
    assert.deepEqual([r.organization, r.org_source, r.confidence], ["Acme", "domain", "confirmed"]);
    assert.equal(r.personas, "A; B; C");
    assert.equal(r.category, "External");
    assert.equal(r.is_internal, false);
  });
  test("owner and colleagues are internal", () => {
    const r = one([event("Sync", { guests: [att("sam@mine.example", "Sam"), att("x@else.example", "Riley Friend")] })], "Sync", { team_members: ["Riley Friend"] });
    assert.equal(r.is_internal, true);
    assert.equal(r.category, "Internal");
    assert.equal(r.personas, "");
  });
  test("internal meetings use the organization name", () => {
    const ev = event("Sync", { guests: [att("sam@mine.example", "Sam")] });
    assert.equal(one([ev], "Sync", { organization: { name: "MyCo" } }).organization, "MyCo");
    assert.equal(one([ev], "Sync").organization, "Internal");
  });
  test("configured internal domains", () => {
    const ev = event("Sync", { guests: [att("sam@sister.example", "Sam")] });
    assert.equal(one([ev], "Sync", { organization: { domains: ["sister.example"] } }).is_internal, true);
    assert.equal(one([ev], "Sync").is_internal, false);
  });
  test("personal addresses are individuals unless the title names an org", () => {
    const rows = analyze([event("Coffee", { guests: [att("pat@webmail.example", "Pat")] }), event("NW follow-up", { guests: [att("lee@webmail.example", "Lee")] })], { aliases: { NW: "Northwind" } });
    assert.equal(rows.find(r => r.title === "Coffee").organization, "Individual");
    assert.equal(rows.find(r => r.title === "NW follow-up").organization, "Northwind");
  });
  test("an owner on a personal domain doesn't make that domain internal", () => {
    const ev = event("Chat");
    ev.attendees = [att("me@webmail.example", "Me", { self: true }), att("pat@webmail.example", "Pat")];
    const r = analyze([ev])[0];
    assert.equal(r.is_internal, false);
    assert.equal(r.organization, "Individual");
  });
  test("cancelled and declined events are skipped", () => {
    const declined = event("Declined", { guests: [att("a@acme.example")] });
    declined.attendees[0].response = "declined";
    assert.deepEqual(analyze([event("Cancelled", { guests: [att("a@acme.example")], status: "cancelled" }), declined]), []);
  });
  test("rooms and group addresses are ignored", () => {
    const r = analyze([event("Meet", { guests: [att("room-1@resource.calendar.google.com", "Room"), att("a@acme.example", "A")] })])[0];
    assert.equal(r.personas, "A");
    assert.ok(!r.extra_details.includes("resource.calendar"));
  });
  test("solo events are Unknown/Solo", () => {
    const r = analyze([event("Focus time")])[0];
    assert.deepEqual([r.organization, r.category, r.confidence, r.is_prep_block], ["Unknown", "Solo", "unknown", false]);
  });
  test("a solo title can match an organization met elsewhere", () => {
    const r = analyze([event("Acme / Mine", { start: day(0), guests: [att("a@acme.example")] }), event("Acme notes", { start: day(1) })]).find(x => x.title === "Acme notes");
    assert.equal(r.organization, "Acme");
    assert.ok(r.org_source.startsWith("title-"));
  });
  test("extra details, highlights and domain names", () => {
    const r = analyze([event("Visit", { guests: [att("a@acme.example")], location: "Their office" })], { highlighted: ["acme"] })[0];
    assert.equal(r.meeting_mode, "in-person");
    assert.ok(r.extra_details.includes("location: Their office"));
    assert.ok(r.extra_details.includes("guests: a@acme.example"));
    assert.equal(r.is_highlighted, true);
    assert.equal(analyze([event("K", { guests: [att("a@mail-acme.example")] })], { domain_names: { "mail-acme.example": "Acme Group" } })[0].organization, "Acme Group");
  });
});

describe("categories", () => {
  const CATS = [{ name: "Clients", organizations: ["Acme"] }, { name: "Hiring", keywords: ["interview"] }, { name: "Partners", domains: ["partner.example"] }];
  const cat = (title, guests) => analyze([event(title, { guests })], { categories: CATS })[0];
  test("by organization, keyword and domain; first rule wins", () => {
    assert.equal(cat("Kickoff", [att("a@acme.example")]).category, "Clients");
    assert.equal(cat("Interview: Dana", [att("d@webmail.example")]).category, "Hiring");
    assert.equal(cat("Sync", [att("x@eu.partner.example")]).category, "Partners");
    assert.equal(cat("Interview", [att("a@acme.example")]).category, "Clients");
  });
  test("keywords need whole words", () => {
    assert.equal(cat("Interviewing tips", [att("x@other.example")]).category, "External");
  });
  test("category source markers", () => {
    const rows = analyze([event("Kickoff", { guests: [att("a@acme.example")] }), event("Sync", { guests: [att("s@mine.example")] }),
      event("Other", { guests: [att("o@other.example")] }), event("Focus")], { categories: CATS });
    assert.deepEqual(Object.fromEntries(rows.map(r => [r.title, r.category_source])), { Kickoff: "rule", Sync: "fact", Other: "default", Focus: "fact" });
  });
  test("default category is configurable", () => {
    assert.equal(analyze([event("Other", { guests: [att("o@other.example")] })], { default_category: "Misc" })[0].category, "Misc");
  });
});

describe("prep blocks", () => {
  const base = () => [event("Acme / Mine review", { start: day(5), guests: [att("a@acme.example")] })];
  const prep = (ev, s) => analyze([...base(), ev], s).find(r => r.title === ev.title);
  test("detected, and take their organization's category", () => {
    const r = prep(event("Acme", { start: day(5, 8), minutes: 15 }));
    assert.equal(r.is_prep_block, true);
    assert.equal(r.organization, "Acme");
    assert.equal(r.category, "External");
    assert.equal(prep(event("Acme", { start: day(5, 8) }), { categories: [{ name: "Clients", organizations: ["Acme"] }] }).category, "Clients");
  });
  test("not a prep block when", () => {
    const cases = { "long title": event("Acme prep notes for tomorrow", { start: day(5, 8) }),
      "video call": event("Acme", { start: day(5, 8), hangout_link: "https://meet.google.com/x" }),
      "no real meeting with that org": event("Bluepeak", { start: day(5, 8) }),
      "has guests": event("Acme", { start: day(6), guests: [att("a@acme.example")] }) };
    for (const [why, ev] of Object.entries(cases)) assert.equal(prep(ev, { aliases: { bluepeak: "Bluepeak" } }).is_prep_block, false, why);
  });
});

describe("the fictional sample calendar (used by the demo button)", () => {
  const rows = h.analyzeEvents(sampleEvents(), sampleConfig());
  test("expected shape", () => {
    assert.deepEqual(new Set(rows.filter(r => r.org_source === "domain").map(r => r.organization)),
      new Set(["Northwind", "Bluepeak", "Harborlight", "Quillworks", "Copperleaf", "Silverline Labs", "Maple And Co"]));
    assert.ok(rows.some(r => r.is_prep_block));
    const cats = new Set(rows.map(r => r.category));
    for (const c of ["Clients", "Partners", "Suppliers", "Internal", "Solo"]) assert.ok(cats.has(c), c);
    assert.equal(rows.find(r => r.title === "Coffee with Pat").organization, "Individual");
  });
  test("the owner is never listed as a person; working fields stay internal", () => {
    assert.ok(!rows.some(r => r.personas.includes("Alex Owner") || r.personas.includes(ME)));
    assert.ok(!Object.keys(h.publicRow(rows[0])).some(k => k.startsWith("_")));
  });
});
