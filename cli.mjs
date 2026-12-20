#!/usr/bin/env node
// Calendar Analyzer — command line (uses the same engine as the web app).
//
//   node cli.mjs --sample                          analyze the fictional sample calendar
//   node cli.mjs --events my_events.json           analyze events (e.g. raw_events.json from the app)
//   node cli.mjs --events work.json --events home.json   several calendars together
//   node cli.mjs --rebuild analysis_outputs/x      rebuild tables + dashboard after editing meetings.csv
//
// Options: --out DIR  --config settings.json  --no-ai  --today YYYY-MM-DD
// AI: set AI_PROVIDER, AI_API_KEY, AI_MODEL (and AI_BASE_URL for openai-compatible) in the
// environment or in a .env file next to this script. Needs Node 20+.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.join(ROOT, "web");
const { loadConfig } = await import("./web/engine/config.js");
const { AIClient } = await import("./web/engine/ai.js");
const { runAnalysis, resultFromCSV, analysisFiles, dashboardData, mergeCalendars, slugify } = await import("./web/engine/pipeline.js");
const { buildDashboardHtml } = await import("./web/engine/export.js");

const USAGE = `Usage:
  node cli.mjs --sample [--out DIR]
  node cli.mjs --events FILE [--events FILE …] [--config FILE] [--out DIR] [--no-ai]
               (several --events files = several calendars, analysed together)
  node cli.mjs --rebuild DIR [--config FILE]
`;

export function loadDotenv(file, env = process.env) {
  if (!fs.existsSync(file)) return;
  for (let line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    line = line.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    let [k, ...v] = line.split("=");
    k = k.replace(/^export\s+/, "").trim();
    let val = v.join("=").trim();
    if (val.length >= 2 && val[0] === val[val.length - 1] && (val[0] === '"' || val[0] === "'")) val = val.slice(1, -1);
    if (k && !(k in env)) env[k] = val;
  }
}

const readJSON = f => JSON.parse(fs.readFileSync(f, "utf8"));
const read = f => fs.readFileSync(f, "utf8");

function writeOutputs(result, out) {
  fs.mkdirSync(out, { recursive: true });
  for (const [name, text] of Object.entries(analysisFiles(result))) fs.writeFileSync(path.join(out, name), text);
  const sources = { d3: read(path.join(WEB, "vendor", "d3.v7.min.js")), dashboardJs: read(path.join(WEB, "dashboard.js")), dashboardCss: read(path.join(WEB, "dashboard.css")) };
  const html = buildDashboardHtml(sources, dashboardData(result), `${result.meta.calendar_name || "Calendar"} · dashboard`);
  fs.writeFileSync(path.join(out, "dashboard.html"), html);
}

async function main(argv) {
  let args;
  try {
    ({ values: args } = parseArgs({ args: argv, options: {
      sample: { type: "boolean" }, events: { type: "string", multiple: true }, rebuild: { type: "string" },
      out: { type: "string" }, config: { type: "string" }, "no-ai": { type: "boolean" }, today: { type: "string" },
      help: { type: "boolean", short: "h" },
    } }));
  } catch (e) { process.stderr.write(`${e.message}\n\n${USAGE}`); return 2; }
  if (args.help) { process.stdout.write(USAGE); return 0; }
  const sources = ["sample", "events", "rebuild"].filter(k => args[k]);
  if (sources.length !== 1) { process.stderr.write(`Choose exactly one of --sample, --events, --rebuild.\n\n${USAGE}`); return 2; }

  loadDotenv(path.join(ROOT, ".env"));
  const settingsFile = args.config || (args.sample ? path.join(WEB, "samples", "sample_config.json")
    : fs.existsSync(path.join(ROOT, "config.json")) ? path.join(ROOT, "config.json") : null);
  const cfg = loadConfig(settingsFile ? readJSON(settingsFile) : {});
  const opts = args.today ? { today: args.today } : {};

  if (args.rebuild) {
    const dir = args.rebuild;
    const meta = fs.existsSync(path.join(dir, "metadata.json")) ? readJSON(path.join(dir, "metadata.json")) : {};
    const opt = f => (fs.existsSync(path.join(dir, f)) ? read(path.join(dir, f)) : "");
    const result = resultFromCSV(read(path.join(dir, "meetings.csv")), cfg, { researchText: opt("org_research.csv"), notes: opt("notes.md"), meta, ...opts });
    writeOutputs(result, dir);
    console.log(`Rebuilt ${dir} (${result.meta.meetings_count} meetings). Open ${path.join(dir, "dashboard.html")}`);
    return 0;
  }

  const files = args.sample ? [path.join(WEB, "samples", "sample_events.json")] : args.events;
  const inputs = files.map(file => {
    const data = readJSON(file);
    return { name: (!Array.isArray(data) && data.calendar_name) || path.basename(file).replace(/\.json$/i, ""),
      events: Array.isArray(data) ? data : data.events || [] };
  });
  // one file is one calendar; several are merged (the same meeting in two calendars counts once)
  const events = inputs.length > 1 ? mergeCalendars(inputs) : inputs[0].events;
  const name = inputs.map(x => x.name).join(" + ");
  const calendars = inputs.length > 1 ? { calendars: inputs.map(x => x.name) } : {};
  const ai = args["no-ai"] ? null : AIClient.fromEnv(process.env);
  console.log(`${events.length} events · AI: ${ai ? `${ai.provider} / ${ai.model}` : "off"}`);
  const result = await runAnalysis(events, cfg, {
    ai, ...opts,
    progress: ({ message, percent }) => console.log(`  [${String(percent).padStart(3)}%] ${message}`),
    meta: { calendar_name: name, ...calendars, start_date: events[0]?.start?.slice(0, 10) || "", end_date: events[events.length - 1]?.start?.slice(0, 10) || "" },
  });
  const out = args.out || path.join(ROOT, "analysis_outputs", slugify(name));
  writeOutputs(result, out);
  console.log(`\nDone: ${result.meta.meetings_count} meetings, ${result.meta.organizations_count} organizations → ${out}`);
  console.log(`Open ${path.join(out, "dashboard.html")}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, e => { console.error(e.message || e); process.exitCode = 1; });
}
