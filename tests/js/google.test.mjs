// web/engine/google.js — browser sign-in and the read-only Calendar client, against a fake Google.
import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { MockServer } from "./helpers.mjs";
import { CalendarClient, GoogleAuthError, SCOPE, buildAuthUrl, checkReadonlyScope, looksLikeClientId, parseEvent, parseRedirect, redirectUriFor } from "../../web/engine/google.js";

const RW = "https://www.googleapis.com/auth/calendar";

test("read-only scope accepted; anything else refused", () => {
  for (const s of [SCOPE, `openid ${SCOPE} email profile`]) checkReadonlyScope(s);
  for (const s of ["", "openid email", RW, `${SCOPE} ${RW}`, `${SCOPE} https://www.googleapis.com/auth/calendar.events`]) {
    assert.throws(() => checkReadonlyScope(s), GoogleAuthError, s);
  }
});

test("client id shape", () => {
  assert.ok(looksLikeClientId("1234-abc.apps.googleusercontent.com"));
  assert.ok(looksLikeClientId("  1234-abc.apps.googleusercontent.com "));
  for (const bad of ["", "abc", "x.apps.googleusercontent.com.evil.example", "a b.apps.googleusercontent.com"]) assert.ok(!looksLikeClientId(bad), bad);
});

test("auth URL asks only for read-only access, as a browser token flow", () => {
  const url = new URL(buildAuthUrl({ clientId: "cid", redirectUri: "https://x.example/app/", state: "st8", loginHint: "me@mine.example" }));
  assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  const q = Object.fromEntries(url.searchParams);
  assert.deepEqual([q.scope, q.response_type, q.client_id, q.redirect_uri, q.state, q.login_hint], [SCOPE, "token", "cid", "https://x.example/app/", "st8", "me@mine.example"]);
  assert.equal(q.include_granted_scopes, "false");
});

test("redirect URI is the page without query or fragment", () => {
  assert.equal(redirectUriFor({ origin: "https://u.github.io", pathname: "/calendar-analyzer/" }), "https://u.github.io/calendar-analyzer/");
});

describe("reading Google's reply", () => {
  const ok = s => `#access_token=AT&token_type=Bearer&expires_in=3599&scope=${encodeURIComponent(SCOPE)}&state=${s}`;
  test("valid reply", () => {
    const t = parseRedirect(ok("s1"), "s1", 1000);
    assert.deepEqual([t.accessToken, t.expiresAt], ["AT", 1000 + 3599000]);
  });
  test("not an OAuth reply", () => {
    assert.equal(parseRedirect("", "s"), null);
    assert.equal(parseRedirect("#/a/x", "s"), null);
  });
  test("state must match a sign-in started here", () => {
    assert.throws(() => parseRedirect(ok("forged"), "s1"), e => e.code === "state");
    assert.throws(() => parseRedirect(ok("s1"), null), e => e.code === "state");
  });
  test("errors and write scopes are refused", () => {
    assert.throws(() => parseRedirect("#error=access_denied&state=s1", "s1"), e => e.code === "access_denied");
    assert.throws(() => parseRedirect(`#access_token=AT&scope=${encodeURIComponent(SCOPE + " " + RW)}&state=s1`, "s1"), e => e.code === "scope");
  });
});

describe("calendar client", () => {
  let srv, cal;
  beforeEach(async () => { srv = await MockServer.start(); cal = new CalendarClient({ accessToken: "AT", apiBase: srv.url }); });
  afterEach(() => srv.stop());

  test("lists calendars with the token", async () => {
    srv.on("GET", "/users/me/calendarList", () => [200, { items: [{ id: "p", summary: "Me", primary: true, accessRole: "owner" }, { id: "x", summary: "Other" }] }]);
    const cals = await cal.listCalendars();
    assert.deepEqual(cals.map(c => [c.id, c.primary]), [["p", true], ["x", false]]);
    assert.equal(srv.last().headers.authorization, "Bearer AT");
  });
  test("pages through events and parses them", async () => {
    const page2 = { items: [{ id: "e2", summary: "Two", start: { date: "2026-03-03" }, end: { date: "2026-03-04" } }] };
    const page1 = { nextPageToken: "P2", items: [{ id: "e1", summary: "One", status: "confirmed", hangoutLink: "https://meet.google.com/x",
      start: { dateTime: "2026-03-02T10:00:00+02:00" }, end: { dateTime: "2026-03-02T10:30:00+02:00" }, description: "d".repeat(5000),
      attendees: [{ email: "me@mine.example", self: true, responseStatus: "accepted" }, { email: "a@acme.example", displayName: "Dana", responseStatus: "needsAction" }] }] };
    srv.on("GET", "~/calendars/.+/events$", r => [200, r.query.includes("pageToken=P2") ? page2 : page1]);
    const pages = [];
    const evs = await cal.getEvents("me@mine.example", "2026-03-01T00:00:00Z", "2026-03-31T23:59:59Z", n => pages.push(n));
    assert.deepEqual(evs.map(e => e.event_id), ["e1", "e2"]);
    assert.deepEqual(pages, [1, 2]);
    assert.deepEqual(evs[0].attendees[1], { email: "a@acme.example", name: "Dana", response: "needsAction", organizer: false, self: false });
    assert.equal(evs[0].description.length, 1000);
    assert.equal(evs[1].start, "2026-03-03");
    assert.ok(srv.requests[0].path.includes("/calendars/me%40mine.example/events"));
    const q = new URLSearchParams(srv.requests[0].query);
    assert.deepEqual([q.get("singleEvents"), q.get("orderBy"), q.get("timeMin")], ["true", "startTime", "2026-03-01T00:00:00Z"]);
  });
  test("an expired token asks to sign in again", async () => {
    srv.queue("GET", "/users/me/calendarList", [401, {}]);
    await assert.rejects(cal.listCalendars(), e => e instanceof GoogleAuthError && e.code === "expired");
  });
  test("other errors are readable", async () => {
    srv.queue("GET", "/users/me/calendarList", [403, { error: "calendar API not enabled" }]);
    await assert.rejects(cal.listCalendars(), /403.*not enabled/);
  });
  test("the client has no write methods", () => {
    const methods = Object.getOwnPropertyNames(CalendarClient.prototype).filter(m => m !== "constructor");
    assert.deepEqual(methods.sort(), ["get", "getEvents", "listCalendars"]);
  });
  test("parseEvent tolerates missing fields", () => {
    const e = parseEvent({});
    assert.deepEqual([e.event_id, e.title, e.start, e.attendees], ["", "", "", []]);
  });
});
