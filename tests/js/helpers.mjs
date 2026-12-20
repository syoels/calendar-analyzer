// Shared helpers for the engine tests (node --test). Everything is offline: external APIs
// (AI providers, Google) are replaced by MockServer, a local HTTP server driven by a script.
// All names and domains are invented; use the reserved .example TLD for new ones.

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULTS, loadConfig } from "../../web/engine/config.js";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const WEB = path.join(ROOT, "web");
export const ME = "me@mine.example";

export const att = (email, name = "", { self = false, response = "accepted" } = {}) => ({ email, name, self, response, organizer: false });
export const me = (response = "accepted") => att(ME, "Morgan Me", { self: true, response });

let counter = 0;
/** An event in the shape CalendarClient.getEvents() returns. */
export function event(title, { start = "2026-03-02T10:00:00+02:00", minutes = 30, guests = [], withMe = true, ...extra } = {}) {
  counter++;
  const end = start.includes("T") ? new Date(Date.parse(start) + minutes * 60000).toISOString() : start;
  const attendees = [...(withMe && guests.length ? [me()] : []), ...guests];
  return { event_id: `t${String(counter).padStart(5, "0")}`, title, start, end, location: "", description: "", attendees,
    attendee_count: attendees.length, status: "confirmed", hangout_link: "", html_link: "", recurring_event_id: "",
    creator_email: ME, organizer_email: ME, ...extra };
}

/** ISO start for day n of a fixed month (2026-03-01 + n days), at `hour` local (+02:00). */
export function day(n, hour = 10) {
  const d = new Date(Date.UTC(2026, 2, 1 + n));
  return `${d.toISOString().slice(0, 10)}T${String(hour).padStart(2, "0")}:00:00+02:00`;
}

/** A personal-webmail domain for tests, so no test uses an address that could exist on a real webmail service. */
export const WEBMAIL = "webmail.example";
export const cfg = (settings = {}) => loadConfig({ personal_email_domains: [...DEFAULTS.personal_email_domains, WEBMAIL], ...settings });
export const readJSON = rel => JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"));
export const sampleEvents = () => readJSON("web/samples/sample_events.json").events;
export const sampleConfig = () => cfg(readJSON("web/samples/sample_config.json"));

/** setTimeout-free sleep for retry tests. */
export const noSleep = () => Promise.resolve();

// ─── Mock HTTP server ────────────────────────────────────────────
/**
 *   const srv = await MockServer.start();
 *   srv.on("POST", "/v1/messages", req => [200, {...}]);      // fixed handler
 *   srv.queue("POST", "/token", [429, {}], [200, {...}]);      // one-shot replies, in order
 *   srv.url, srv.requests, srv.last(path); await srv.stop();
 * Patterns starting with "~" are regular expressions on the path.
 */
export class MockServer {
  static async start() {
    const s = new MockServer();
    await new Promise(r => s.server.listen(0, "127.0.0.1", r));
    s.url = `http://127.0.0.1:${s.server.address().port}`;
    return s;
  }

  constructor() {
    this.routes = []; this.queues = new Map(); this.requests = [];
    this.server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", c => (raw += c));
      req.on("end", async () => {
        const [p, query = ""] = req.url.split("?");
        let json = null;
        try { json = raw ? JSON.parse(raw) : null; } catch { /* not JSON */ }
        const r = { method: req.method, path: p, query, headers: req.headers, body: raw, json };
        this.requests.push(r);
        const [status, body] = await this.reply(r);   // handlers may return a Promise (or one that never settles)
        const text = typeof body === "string" ? body : JSON.stringify(body);
        res.writeHead(status, { "Content-Type": typeof body === "string" ? "text/plain" : "application/json" });
        res.end(text);
      });
    });
  }

  on(method, pattern, handler) { this.routes.push([method, pattern, handler]); return this; }
  queue(method, p, ...replies) {
    const k = `${method} ${p}`;
    this.queues.set(k, [...(this.queues.get(k) || []), ...replies]);
    return this;
  }
  reply(r) {
    const q = this.queues.get(`${r.method} ${r.path}`);
    if (q && q.length) return q.shift();
    for (const [m, pat, h] of [...this.routes].reverse()) {
      if (m !== r.method) continue;
      if ((pat.startsWith("~") && new RegExp(pat.slice(1)).test(r.path)) || pat === r.path) return h(r);
    }
    return [404, { error: `no mock route for ${r.method} ${r.path}` }];
  }
  last(p) { const rs = this.requests.filter(r => !p || r.path === p); return rs[rs.length - 1]; }
  stop() { return new Promise(r => { this.server.closeAllConnections?.(); this.server.close(r); }); }
}

/** A fake AI that understands this project's prompts and answers all four wire formats. */
export class FakeAI {
  constructor() {
    this.perEvent = (i, block) => ({ index: i, organization: "", people: "", purpose: `purpose ${i}`, category: "", confidence: "high" });
    this.research = { summary: "A fictional organization", size: "unknown" };
    this.notes = "## Notes\n- fake insight";
    this.prompts = [];
    this.text = (system, user) => this.defaultText(system, user);
  }
  defaultText(system, user) {
    this.prompts.push([system, user]);
    const parts = user.split(/--- EVENT (\d+) ---/);
    if (parts.length > 1) {
      const out = [];
      for (let k = 1; k < parts.length; k += 2) out.push(this.perEvent(Number(parts[k]), parts[k + 1]));
      return JSON.stringify(out);
    }
    if (user.startsWith("Organization:")) return "```json\n" + JSON.stringify(this.research) + "\n```";
    if (user.startsWith("Organizations:")) {
      const names = user.split("\n\n")[0].split("\n").slice(1).map(l => l.replace(/^- /, "").replace(/ \(seen in:.*\)$/, ""));
      return "```json\n" + JSON.stringify(Object.fromEntries(names.map(n => [n, this.research]))) + "\n```";
    }
    if (user.includes("statistical summary")) return this.notes;
    return "ok";
  }
  install(srv) {
    srv.on("POST", "/v1/messages", r => [200, { content: [{ type: "text", text: this.text(r.json.system, r.json.messages[0].content) }] }]);
    srv.on("POST", "~/chat/completions$", r => [200, { choices: [{ message: { content: this.text(r.json.messages[0].content, r.json.messages[1].content) } }] }]);
    srv.on("POST", "~:generateContent$", r => [200, { candidates: [{ content: { parts: [{ text: this.text(r.json.systemInstruction.parts[0].text, r.json.contents[0].parts[0].text) }] } }] }]);
    return this;
  }
}

/** Per-title answers: fake.answerByTitle({ Kickoff: { category: "Sales" } }) */
export function answerByTitle(fake, byTitle = {}) {
  fake.perEvent = (i, block) => {
    const title = block.split("Title: ")[1].split("\n")[0];
    return { index: i, organization: "", people: "", purpose: `about ${title}`, category: "", confidence: "medium", ...(byTitle[title] || {}) };
  };
}
