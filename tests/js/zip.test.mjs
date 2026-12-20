// web/engine/zip.js — the "Download data (.zip)" file, built in the browser with no dependencies.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { crc32, createZip } from "../../web/engine/zip.js";

const dec = new TextDecoder();

/** A small reader for the zips we write (stored entries): name → text, via the central directory. */
function readZip(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = bytes.length - 22;
  while (eocd >= 0 && dv.getUint32(eocd, true) !== 0x06054b50) eocd--;
  assert.ok(eocd >= 0, "end of central directory found");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out = {};
  for (let i = 0; i < count; i++) {
    assert.equal(dv.getUint32(p, true), 0x02014b50, "central directory entry");
    const flags = dv.getUint16(p + 8, true), method = dv.getUint16(p + 10, true);
    const crc = dv.getUint32(p + 16, true), size = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    assert.equal(method, 0, "stored");
    assert.ok(flags & 0x800, "UTF-8 names flag");
    assert.equal(dv.getUint32(local, true), 0x04034b50, "local header");
    const dataStart = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const data = bytes.subarray(dataStart, dataStart + size);
    assert.equal(crc32(data), crc, `crc of ${name}`);
    out[name] = dec.decode(data);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

test("crc32 matches the standard check value", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  assert.equal(crc32(new Uint8Array()), 0);
});

test("files round-trip: text, unicode names and content, empty files, bytes", () => {
  const files = { "meetings.csv": 'a,b\r\n"x, y",2\r\n', "notes.md": "# Línea ✓ — ünïcode\n", "empty.txt": "", "dir/raw.bin": new Uint8Array([0, 255, 10]) };
  const zip = createZip(files, new Date(2026, 11, 20, 18, 30, 4));
  const back = readZip(zip);
  assert.deepEqual(Object.keys(back), Object.keys(files));
  assert.equal(back["meetings.csv"], files["meetings.csv"]);
  assert.equal(back["notes.md"], files["notes.md"]);
  assert.equal(back["empty.txt"], "");
  assert.equal(back["dir/raw.bin"].length, 3);
});

test("an empty zip is still valid", () => {
  assert.deepEqual(readZip(createZip({})), {});
});

test("the zip opens with Python's zipfile (an independent reader)", t => {
  const py = ["python3", "python"].find(c => spawnSync(c, ["--version"]).status === 0);
  if (!py) return t.skip("Python not available");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ca-zip-"));
  const file = path.join(dir, "data.zip");
  fs.writeFileSync(file, createZip({ "meetings.csv": "timestamp,title\r\n2026-03-02 10:00,Kickoff\r\n", "notes.md": "Línea ✓\n" }));
  const r = spawnSync(py, ["-c", "import sys,zipfile,json; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(json.dumps({n: z.read(n).decode('utf-8') for n in z.namelist()}))", file], { encoding: "utf8" });
  fs.rmSync(dir, { recursive: true });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { "meetings.csv": "timestamp,title\r\n2026-03-02 10:00,Kickoff\r\n", "notes.md": "Línea ✓\n" });
});
