// web/engine/util.js
import fs from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Counter, capitalize, dayNumber, hasWord, isoWeek, parseCSV, sequenceRatio, stripPunct, toCSV, words, ymdFromDayNumber, todayYMD } from "../../web/engine/util.js";

test("sequenceRatio matches Python difflib.SequenceMatcher(None, a, b).ratio()", () => {
  // expected values computed with CPython's difflib
  const cases = [["northwind", "nortwind", 0.9411764705882353], ["acme", "acme", 1], ["abc", "xyz", 0],
    ["quillworks", "quilworks", 0.9473684210526315], ["silverline labs", "silverline", 0.8], ["", "", 1], ["a", "", 0],
    ["blue peak", "bluepeak", 0.9411764705882353], ["the acme company", "acme", 0.4]];
  for (const [a, b, want] of cases) assert.ok(Math.abs(sequenceRatio(a, b) - want) < 1e-12, `${a} / ${b}: ${sequenceRatio(a, b)} != ${want}`);
});

test("sequenceRatio matches difflib for long strings (popular-element rule + match extension)", () => {
  const a = "x".repeat(250) + "abc", b = "x".repeat(250) + "abd";
  assert.ok(Math.abs(sequenceRatio(a, b) - 0.9960474308300395) < 1e-12, String(sequenceRatio(a, b)));
  assert.equal(sequenceRatio("ab".repeat(150), "ba".repeat(150) + "c"), 0);   // both letters "popular": no match
});

test("sequenceRatio equals Python on 400 random pairs (fixture generated with CPython)", () => {
  const { pairs } = JSON.parse(fs.readFileSync(new URL("./fixtures/difflib.json", import.meta.url), "utf8"));
  for (const [a, b, want] of pairs) assert.ok(Math.abs(sequenceRatio(a, b) - want) < 1e-12, `${JSON.stringify([a, b])}: ${sequenceRatio(a, b)} != ${want}`);
});

test("hasWord is a Unicode whole-word match", () => {
  assert.ok(hasWord("prep for nw call", "nw"));
  assert.ok(!hasWord("snwing", "nw"));
  assert.ok(hasWord("línea ü", "línea"));
  assert.ok(!hasWord("líneas", "línea"));
  assert.ok(hasWord("a.b (x+y)", "x+y"));       // regex characters are escaped
  assert.ok(!hasWord("anything", ""));
});

test("string helpers behave like Python's", () => {
  assert.deepEqual(words("  a \t b\nc "), ["a", "b", "c"]);
  assert.deepEqual(words(""), []);
  assert.equal(capitalize("aCME"), "Acme");
  assert.equal(stripPunct("Acme, Inc. (UK)"), "Acme  Inc   UK ");
});

test("Counter keeps first-seen order on ties", () => {
  const c = new Counter(["b", "a", "a", "b", "c"]);
  assert.equal(c.top(), "b");
  assert.deepEqual(c.mostCommon(), [["b", 2], ["a", 2], ["c", 1]]);
  assert.equal(c.get("zzz"), 0);
  assert.equal(new Counter().top(), undefined);
});

test("CSV round trip with quotes, commas, newlines, unicode and CRLF", () => {
  const rows = [{ a: 'say "hi"', b: "x,y", c: "line1\nline2" }, { a: "Línea ✓", b: "", c: 3 }];
  const text = toCSV(rows, ["a", "b", "c"]);
  assert.ok(text.includes("\r\n"));
  assert.deepEqual(parseCSV(text), [{ a: 'say "hi"', b: "x,y", c: "line1\nline2" }, { a: "Línea ✓", b: "", c: "3" }]);
  assert.deepEqual(parseCSV("\uFEFFa,b\n1,2\n"), [{ a: "1", b: "2" }]);
  assert.deepEqual(parseCSV(""), []);
  assert.deepEqual(parseCSV("a,b\n1"), [{ a: "1", b: "" }]);
});

test("dates are calendar days, independent of time zone", () => {
  assert.equal(dayNumber("2026-03-02") - dayNumber("2026-02-28"), 2);
  assert.equal(ymdFromDayNumber(dayNumber("2024-02-29")), "2024-02-29");
  assert.deepEqual(isoWeek("2026-01-01"), [2026, 1]);
  assert.deepEqual(isoWeek("2027-01-01"), [2026, 53]);
  assert.deepEqual(isoWeek("2024-12-30"), [2025, 1]);
  assert.equal(todayYMD(new Date(2026, 0, 5)), "2026-01-05");
});
