// web/store.js: several Google accounts, each with its own short-lived token.
// In Node there is no browser storage, so store.js uses its in-memory fallback.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as store from "../../web/store.js";

const NOW = 1_800_000_000_000;
const tok = (name, minutes = 60) => ({ accessToken: name, scope: "s", expiresAt: NOW + minutes * 60000 });

beforeEach(() => { store.google.setToken(null); store.addTo.set(""); });

test("a new sign-in waits as pending until its account is known, then becomes that account's", () => {
  store.google.setToken(tok("t1"));
  assert.equal(store.google.pending(NOW).accessToken, "t1");
  assert.equal(store.google.token(NOW).accessToken, "t1");
  store.google.addAccount("a@one.example", tok("t1"));
  assert.equal(store.google.pending(NOW), null);
  assert.deepEqual(store.google.accounts(NOW).map(a => [a.email, a.token.accessToken]), [["a@one.example", "t1"]]);
});

test("a second account is added beside the first; signing in again to one replaces its token", () => {
  store.google.addAccount("a@one.example", tok("t1"));
  store.google.addAccount("b@two.example", tok("t2"));
  store.google.addAccount("a@one.example", tok("t1b"));
  assert.deepEqual(store.google.accounts(NOW).map(a => [a.email, a.token.accessToken]), [["a@one.example", "t1b"], ["b@two.example", "t2"]]);
});

test("expired or dropped tokens leave the account listed, signed out", () => {
  store.google.addAccount("a@one.example", tok("t1", 0.5));      // expires within the minute: treated as expired
  store.google.addAccount("b@two.example", tok("t2"));
  assert.deepEqual(store.google.accounts(NOW).map(a => [a.email, !!a.token]), [["a@one.example", false], ["b@two.example", true]]);
  assert.equal(store.google.token(NOW).accessToken, "t2");
  store.google.dropToken("b@two.example");
  assert.deepEqual(store.google.accounts(NOW).map(a => !!a.token), [false, false]);
  assert.equal(store.google.token(NOW), null);
});

test("removing an account forgets it; signing out forgets every account", () => {
  store.google.addAccount("a@one.example", tok("t1"));
  store.google.addAccount("b@two.example", tok("t2"));
  store.google.removeAccount("b@two.example");
  assert.deepEqual(store.google.accounts(NOW).map(a => a.email), ["a@one.example"]);
  store.google.setToken(tok("pending"));
  store.google.setToken(null);
  assert.deepEqual(store.google.accounts(NOW), []);
  assert.equal(store.google.token(NOW), null);
});

test("the analysis being extended is remembered for this tab only", () => {
  assert.equal(store.addTo.get(), "");
  store.addTo.set("work-abc");
  assert.equal(store.addTo.get(), "work-abc");
  store.addTo.set("");
  assert.equal(store.addTo.get(), "");
});
