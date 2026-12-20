// Small shared helpers. No DOM, no Node APIs: runs in browsers and in Node.

/** Counter that remembers insertion order (ties go to the first key seen, like Python's Counter). */
export class Counter {
  constructor(items = []) { this.map = new Map(); for (const x of items) this.add(x); }
  add(key, n = 1) { this.map.set(key, (this.map.get(key) || 0) + n); return this; }
  get(key) { return this.map.get(key) || 0; }
  mostCommon(k) {
    const arr = [...this.map.entries()];
    // stable sort keeps insertion order among equal counts
    arr.sort((a, b) => b[1] - a[1]);
    return k === undefined ? arr : arr.slice(0, k);
  }
  top() { const m = this.mostCommon(1)[0]; return m ? m[0] : undefined; }
  get size() { return this.map.size; }
}

const WORD = "\\p{L}\\p{N}_";

export function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * True if `needle` occurs in `hay` as a whole word (Unicode-aware).
 * Avoids look-behind so it also runs on older mobile Safari.
 */
export function hasWord(hay, needle) {
  if (!needle) return false;
  const re = new RegExp(`(^|[^${WORD}])${escapeRegExp(needle)}(?=$|[^${WORD}])`, "u");
  return re.test(hay);
}

/** Python-style str.split(): split on runs of whitespace, drop empties. */
export const words = s => String(s || "").trim().split(/\s+/).filter(Boolean);

/** Python-style str.capitalize(). */
export const capitalize = w => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w);

/** Replace every non-word, non-space character by a space (Python re.sub(r"[^\w\s]", " ", s)). */
export const stripPunct = s => String(s || "").replace(new RegExp(`[^${WORD}\\s]`, "gu"), " ");

/** Ratcliff/Obershelp similarity — same result as Python's difflib.SequenceMatcher(None, a, b).ratio(). */
export function sequenceRatio(a, b) {
  const la = a.length, lb = b.length;
  if (!la && !lb) return 1;
  const b2j = new Map();
  for (let j = 0; j < lb; j++) {
    const ch = b[j];
    if (!b2j.has(ch)) b2j.set(ch, []);
    b2j.get(ch).push(j);
  }
  // difflib's "popular element" junk heuristic only applies for len(b) >= 200
  if (lb >= 200) {
    const ntest = Math.floor(lb / 100) + 1;
    for (const [ch, idx] of [...b2j]) if (idx.length > ntest) b2j.delete(ch);
  }
  function longest(alo, ahi, blo, bhi) {
    let besti = alo, bestj = blo, bestsize = 0;
    let j2len = new Map();
    for (let i = alo; i < ahi; i++) {
      const newj2len = new Map();
      for (const j of b2j.get(a[i]) || []) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (j2len.get(j - 1) || 0) + 1;
        newj2len.set(j, k);
        if (k > bestsize) { besti = i - k + 1; bestj = j - k + 1; bestsize = k; }
      }
      j2len = newj2len;
    }
    // like difflib: extend the match over elements dropped by the popularity rule (no junk function is used)
    while (besti > alo && bestj > blo && a[besti - 1] === b[bestj - 1]) { besti--; bestj--; bestsize++; }
    while (besti + bestsize < ahi && bestj + bestsize < bhi && a[besti + bestsize] === b[bestj + bestsize]) bestsize++;
    return [besti, bestj, bestsize];
  }
  let matches = 0;
  const queue = [[0, la, 0, lb]];
  while (queue.length) {
    const [alo, ahi, blo, bhi] = queue.pop();
    const [i, j, k] = longest(alo, ahi, blo, bhi);
    if (k) {
      matches += k;
      if (alo < i && blo < j) queue.push([alo, i, blo, j]);
      if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
    }
  }
  return (2 * matches) / (la + lb);
}

// ─── CSV ─────────────────────────────────────────────────────────
function csvCell(v) {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Rows (objects) → CSV text with a header row, CRLF line endings (spreadsheet-friendly). */
export function toCSV(rows, fields) {
  const lines = [fields.join(",")];
  for (const r of rows) lines.push(fields.map(f => csvCell(r[f])).join(","));
  return lines.join("\r\n") + "\r\n";
}

/** CSV text → array of objects (handles quotes, embedded commas/newlines, CRLF, BOM). */
export function parseCSV(text) {
  text = String(text || "").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [], cell = "", i = 0, q = false;
  while (i < text.length) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 2; continue; }
        q = false; i++; continue;
      }
      cell += c; i++; continue;
    }
    if (c === '"') { q = true; i++; continue; }
    if (c === ",") { row.push(cell); cell = ""; i++; continue; }
    if (c === "\r" || c === "\n") {
      row.push(cell); cell = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
      i += c === "\r" && text[i + 1] === "\n" ? 2 : 1;
      continue;
    }
    cell += c; i++;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  if (!rows.length) return [];
  const [head, ...body] = rows;
  return body.map(r => Object.fromEntries(head.map((h, k) => [h, r[k] ?? ""])));
}

// ─── Dates (calendar days, independent of the runtime's time zone) ──
export function dayNumber(ymd) {
  const [y, m, d] = ymd.slice(0, 10).split("-").map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 864e5);
}

export function ymdFromDayNumber(n) {
  return new Date(n * 864e5).toISOString().slice(0, 10);
}

export function todayYMD(date = new Date()) {
  const p = n => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}

/** ISO-8601 [year, week] for a 'YYYY-MM-DD' date. */
export function isoWeek(ymd) {
  const n = dayNumber(ymd);
  const dow = (new Date(n * 864e5).getUTCDay() + 6) % 7;           // Mon=0
  const thursday = n - dow + 3;
  const year = new Date(thursday * 864e5).getUTCFullYear();
  const jan1 = dayNumber(`${year}-01-01`);
  return [year, Math.floor((thursday - jan1) / 7) + 1];
}

export const sleep = ms => new Promise(r => setTimeout(r, ms));
