// Calendar Analyzer — the browser app. Runs entirely on the user's device.
import { loadConfig, pickEditable } from "./engine/config.js";
import { AIClient, AIError } from "./engine/ai.js";
import { CalendarClient, GoogleAuthError, buildAuthUrl, looksLikeClientId, parseRedirect, redirectUriFor } from "./engine/google.js";
import { analysisFiles, dashboardData, extendCalendars, mergeCalendars, nameCalendars, runAnalysis, slugify } from "./engine/pipeline.js";
import { buildDashboardHtml } from "./engine/export.js";
import { formToSettings, monthRange, pickDefaultModel, presetMonths, settingsToForm } from "./forms.js";
import { buildAskPrompt } from "./engine/prompt.js";
import { createZip } from "./engine/zip.js";
import * as store from "./store.js";

const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function msg(id, text, ok) { const e = $(id); e.className = "msg " + (text ? (ok ? "ok" : "err") : ""); e.textContent = text || ""; }
const lines = id => $(id).value.split("\n").map(s => s.trim()).filter(Boolean);

const KEY_PAGES = {
  gemini: ["https://aistudio.google.com/apikey", "Opens Google AI Studio: tap Create API key."],
  anthropic: ["https://console.anthropic.com/settings/keys", "Opens the Anthropic Console: tap Create Key (needs API credit)."],
  openai: ["https://platform.openai.com/api-keys", "Opens the OpenAI dashboard: tap Create new secret key (needs API credit)."],
};
const KEY_HINTS = {
  "openai-compatible": "Any service that speaks the OpenAI API and allows requests from web pages (for example a hosted gateway). " +
    "A model server on your own computer works when you run the app there with python app.py.",
};

let calendars = [];            // from Google, every signed-in account: { id, summary, account, key, … }
let accountGroups = [];        // [{ email, signedOut }] in the list's order
const selected = new Set();   // keys ("account/calendar id") of the calendars to analyse
let adding = null;            // { id, rec, keys, names } while adding calendars to an analysis
let dashboard = null;
let running = false;

// ─── Startup ─────────────────────────────────────────────────────
function redirectUri() { return redirectUriFor({ origin: location.origin, pathname: location.pathname.replace(/index\.html$/, "") }); }

function handleIncoming() {
  const url = new URL(location.href);
  const gcid = url.searchParams.get("gcid");
  if (gcid && looksLikeClientId(gcid)) store.google.setClientId(gcid.trim());
  if (url.searchParams.has("gcid")) { url.searchParams.delete("gcid"); history.replaceState(null, "", url.pathname + url.search + url.hash); }

  if (/access_token=|error=/.test(location.hash)) {
    try {
      const token = parseRedirect(location.hash, store.google.takeState());
      store.google.setToken(token);
      history.replaceState(null, "", location.pathname + location.search + "#/");
      return { open: "stepRun", ok: "Signed in to Google." };
    } catch (e) {
      history.replaceState(null, "", location.pathname + location.search + "#/");
      return { open: "stepGoogle", err: e.message };
    }
  }
  return null;
}

async function route() {
  const m = /^#\/a\/(.+)$/.exec(location.hash);
  if (m) return showDashboard(decodeURIComponent(m[1]));
  if (dashboard) { dashboard.destroy(); dashboard = null; }
  $("dashView").hidden = true;
  $("home").hidden = false;
  document.title = "Calendar Analyzer";
  loadPast();
}

// ─── Status ─────────────────────────────────────────────────────
function refresh() {
  const cid = store.google.clientId(), token = store.google.token(), aiCfg = store.ai.get();
  const gDone = !!token;
  $("chipGoogle").textContent = "Google: " + (gDone ? "connected" : cid ? "sign-in needed" : "not set up");
  $("chipGoogle").className = "chip " + (gDone ? "ok" : "warn");
  $("chipAI").textContent = "AI: " + (aiCfg ? `${aiCfg.provider} · ${aiCfg.model}` : "off (optional)");
  $("chipAI").className = "chip " + (aiCfg ? "ok" : "");

  $("stepGoogle").classList.toggle("done", gDone);
  $("stGoogle").textContent = gDone ? "Connected" : cid ? "Sign in" : "Set up";
  $("gSetup").hidden = !!cid;
  $("gSignIn").hidden = !cid || gDone;
  $("gDone").hidden = !gDone;
  if (gDone) {
    const live = store.google.accounts().filter(a => a.token);
    $("gWho").textContent = live.length > 1 ? ` to ${live.length} accounts` : live.length ? ` as ${live[0].email}` : "";
    const soonest = Math.min(...[token, ...live.map(a => a.token)].map(t => t.expiresAt));
    $("gExpiry").textContent = `(for about ${Math.max(1, Math.round((soonest - Date.now()) / 60000))} more minutes)`;
  }

  $("stepAI").classList.toggle("done", !!aiCfg);
  $("stAI").textContent = aiCfg ? "Connected" : "Skip or connect";
  $("aiForm").hidden = !!aiCfg;
  $("aiDone").hidden = !aiCfg;
  if (aiCfg) {
    $("aiDesc").textContent = `${aiCfg.provider} · ${aiCfg.model}`;
    $("aiWhere").textContent = store.ai.remembered() ? "(remembered on this device)" : "(until you close this tab)";
  }
  $("stSettings").textContent = Object.keys(store.settings.get()).length ? "Saved" : "Defaults";
  if (gDone && !$("calList").dataset.loaded) loadCalendars();
  if (!gDone) {
    $("calList").textContent = "Connect Google Calendar first, or use the sample data.";
    delete $("calList").dataset.loaded; calendars = []; accountGroups = []; selected.clear();
    $("calCount").hidden = true; $("btnAddAccount").hidden = true;
  }
}

// ─── Google ─────────────────────────────────────────────────────
$("gOrigin").textContent = location.origin;
$("gRedirect").textContent = redirectUri();
document.querySelectorAll("[data-copy]").forEach(b => b.onclick = async () => {
  try { await navigator.clipboard.writeText($(b.dataset.copy).textContent); b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1500); }
  catch { const r = document.createRange(); r.selectNodeContents($(b.dataset.copy)); getSelection().removeAllRanges(); getSelection().addRange(r); }
});
$("btnSaveClient").onclick = () => {
  const id = $("gClientId").value.trim();
  if (!looksLikeClientId(id)) return msg("gMsg", "That doesn't look like a Client ID. It should end in .apps.googleusercontent.com.");
  store.google.setClientId(id);
  msg("gMsg", "Saved. Now sign in.", true);
  refresh();
};
$("btnChangeClient").onclick = () => { store.google.setClientId(""); store.google.setToken(null); refresh(); };
function signIn(loginHint) {
  location.assign(buildAuthUrl({ clientId: store.google.clientId(), redirectUri: redirectUri(), state: store.google.newState(), loginHint }));
}
$("btnSignIn").onclick = () => signIn();
$("btnAddAccount").onclick = () => signIn();
$("btnSignOut").onclick = () => { store.google.setToken(null); msg("gMsg", "Signed out on this device.", true); refresh(); };

async function loadCalendars() {
  const list = $("calList");
  list.textContent = "Loading your calendars…";
  list.dataset.loaded = "1";
  const found = [];
  accountGroups = [];
  try {
    // a new sign-in: its primary calendar's id is the account's address
    const pending = store.google.pending();
    let pendingCals = null;
    if (pending) {
      pendingCals = await new CalendarClient({ accessToken: pending.accessToken }).listCalendars();
      const primary = pendingCals.find(c => c.primary) || pendingCals[0];
      store.google.addAccount((primary && primary.id) || "Google account", pending);
    }
    for (const acct of store.google.accounts()) {
      if (!acct.token) { accountGroups.push({ email: acct.email, signedOut: true }); continue; }
      let cals;
      try {
        cals = pending && acct.token.accessToken === pending.accessToken ? pendingCals
          : await new CalendarClient({ accessToken: acct.token.accessToken }).listCalendars();
      } catch (e) {
        if (!(e instanceof GoogleAuthError)) throw e;
        store.google.dropToken(acct.email);
        accountGroups.push({ email: acct.email, signedOut: true });
        continue;
      }
      accountGroups.push({ email: acct.email, signedOut: false });
      for (const c of cals) found.push({ ...c, account: acct.email, key: `${acct.email}/${c.id}` });
    }
  } catch (e) {
    if (e instanceof GoogleAuthError) { store.google.setToken(null); refresh(); msg("gMsg", e.message); $("stepGoogle").open = true; }
    list.textContent = e.message;
    return;
  }
  calendars = found;
  if (!store.google.token()) { refresh(); return; }
  // last time's calendars if they still exist (older versions stored the bare calendar id), otherwise the primary one
  selected.clear();
  for (const k of store.google.selectedCalendars()) {
    const c = calendars.find(x => x.key === k) || calendars.find(x => x.id === k);
    if (c) selected.add(c.key);
  }
  if (!selected.size) { const p = calendars.find(c => c.primary) || calendars[0]; if (p) selected.add(p.key); }
  renderCalendars();
  refresh();
}

function renderCalendars() {
  const list = $("calList");
  const many = accountGroups.length > 1;
  let html = "";
  for (const g of accountGroups) {
    if (many || g.signedOut) {
      html += `<div class="acct"><span class="who">${esc(g.email)}</span>` +
        (g.signedOut ? `<button class="link quiet" data-signin="${esc(g.email)}">Sign in again</button>` : "") +
        `<button class="link quiet" data-remove="${esc(g.email)}">Remove</button></div>`;
    }
    html += calendars.map((c, i) => c.account !== g.email ? "" : `<div class="cal" role="checkbox" tabindex="0" aria-checked="false" data-i="${i}">
        <span class="box" aria-hidden="true"></span><span class="dot" style="background:${esc(c.backgroundColor || "#3b82f6")}"></span>
        <div class="t"><div>${esc(c.summary)}${c.primary ? ' <span class="muted">(primary)</span>' : ""}</div><div class="hint">${esc(c.id)}</div></div></div>`).join("");
  }
  list.innerHTML = html || "No calendars found.";
  list.querySelectorAll(".cal").forEach(el => {
    const c = calendars[+el.dataset.i];
    const toggle = () => {
      if (included(c)) return;
      selected.has(c.key) ? selected.delete(c.key) : selected.add(c.key);
      if (!adding) store.google.setSelectedCalendars([...selected]);
      paintCalendars();
    };
    el.onclick = toggle;
    el.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } };
  });
  list.querySelectorAll("[data-signin]").forEach(b => b.onclick = () => signIn(b.dataset.signin));
  list.querySelectorAll("[data-remove]").forEach(b => b.onclick = () => {
    store.google.removeAccount(b.dataset.remove);
    if (!store.google.token()) { store.google.setToken(null); refresh(); return; }
    loadCalendars();
  });
  $("btnAddAccount").hidden = !accountGroups.some(g => !g.signedOut);
  paintCalendars();
}

/** Is this calendar already part of the analysis that calendars are being added to? */
function included(c) {
  return !!adding && (adding.keys.length ? adding.keys.includes(c.key) : adding.names.includes(c.summary));
}

function paintCalendars() {
  $("calList").querySelectorAll(".cal").forEach(el => {
    const c = calendars[+el.dataset.i];
    const inc = included(c);
    const on = inc || selected.has(c.key);
    el.classList.toggle("sel", on && !inc);
    el.classList.toggle("inc", inc);
    el.setAttribute("aria-checked", String(on));
    el.setAttribute("aria-disabled", String(inc));
    el.querySelector(".box").textContent = on ? "✓" : "";
    el.querySelector(".hint").textContent = inc ? "Already in this analysis" : c.id;
  });
  const n = [...selected].filter(k => !included(calendars.find(c => c.key === k) || {})).length;
  $("calCount").hidden = !calendars.length;
  $("calCount").textContent = adding
    ? (n ? `${n} calendar${n === 1 ? "" : "s"} to add. Meetings already in the analysis are counted once.` : "Pick the calendars to add.")
    : (n ? `${n} calendar${n === 1 ? "" : "s"} selected. Meetings that appear in more than one are counted once.` : "Pick at least one calendar.");
}

// ─── Adding calendars to an analysis ────────────────────────────
async function startAdding(id) {
  const rec = await store.analyses.get(id);
  if (!rec) return;
  store.addTo.set(id);
  adding = { id, rec, keys: rec.calendarKeys || [], names: rec.result.meta.calendars || [rec.result.meta.calendar_name] };
  selected.clear();
  const m = rec.result.meta;
  $("addText").innerHTML = `Adding calendars to <b>${esc(m.calendar_name)}</b>, for the same period (${esc(m.start_date)} → ${esc(m.end_date)}).`;
  $("addBanner").hidden = false;
  $("from").value = m.start_date.slice(0, 7); $("to").value = m.end_date.slice(0, 7);
  $("from").disabled = $("to").disabled = true;
  $("presets").hidden = true;
  document.querySelectorAll("#stepRun [data-sample]").forEach(b => (b.hidden = true));
  $("btnRun").textContent = "Add to analysis";
  msg("runMsg", "");
  if (location.hash !== "#/") location.hash = "#/";
  $("stepRun").open = true;
  if (!store.google.token()) { $("stepGoogle").open = true; msg("runMsg", "Sign in to Google first (step 1)."); }
  if (calendars.length) renderCalendars();
  setTimeout(() => $("stepRun").scrollIntoView({ block: "start" }), 60);   // after the page switches from the dashboard
}

function stopAdding() {
  if (!adding && !store.addTo.get()) return;
  adding = null;
  store.addTo.set("");
  $("addBanner").hidden = true;
  $("from").disabled = $("to").disabled = false;
  $("presets").hidden = false;
  preset(6);
  document.querySelectorAll("#stepRun [data-sample]").forEach(b => (b.hidden = false));
  $("btnRun").textContent = "Analyze";
  selected.clear();
  for (const k of store.google.selectedCalendars()) { const c = calendars.find(x => x.key === k || x.id === k); if (c) selected.add(c.key); }
  if (calendars.length) renderCalendars();
}
$("btnAddCancel").onclick = stopAdding;

// ─── AI ─────────────────────────────────────────────────────────
function onProvider() {
  const p = $("aiProvider").value;
  const page = KEY_PAGES[p];
  $("aiBaseRow").hidden = p !== "openai-compatible";
  $("keySteps").hidden = !page;
  $("geminiNote").hidden = p !== "gemini";
  $("getKeyHint").textContent = page ? page[1] : "";
  $("aiHint").textContent = KEY_HINTS[p] || "";
  if (!page) $("aiManual").open = true;
  $("aiModels").innerHTML = "";
  $("aiModel").value = "";
  $("aiModelPick").hidden = true;
}
$("aiProvider").onchange = onProvider;
onProvider();
const aiForm = () => ({ provider: $("aiProvider").value, apiKey: $("aiKey").value.trim(), baseUrl: $("aiBase").value.trim(), model: $("aiModel").value.trim() });

$("btnGetKey").onclick = () => { const page = KEY_PAGES[$("aiProvider").value]; if (page) window.open(page[0], "_blank", "noopener"); };

// Paste → fetch the models → preselect one → test the connection. One tap after copying the key.
$("btnPaste").onclick = async () => {
  msg("aiMsg", "");
  const text = await readClipboard();
  if (!text) {
    $("aiManual").open = true;
    $("aiKey").focus();
    return msg("aiMsg", "Couldn't read the clipboard here. Paste the key into the API key box, then tap Load models and Connect.");
  }
  $("aiKey").value = text;
  if (await loadModels()) await connect();
};

/** Clipboard text, or "" if the browser won't give it (denied, unsupported, or no answer within 8 seconds). */
async function readClipboard() {
  try {
    const perm = await navigator.permissions?.query({ name: "clipboard-read" }).catch(() => null);
    if (perm?.state === "denied" || !navigator.clipboard?.readText) return "";
    const timeout = new Promise(resolve => setTimeout(() => resolve(""), 8000));
    return String((await Promise.race([navigator.clipboard.readText(), timeout])) || "").trim();
  } catch {
    return "";
  }
}

async function loadModels() {
  msg("aiMsg", "");
  $("btnModels").disabled = true;
  try {
    const f = aiForm();
    const models = await AIClient.listModels(f);
    $("aiModels").innerHTML = models.map(m => `<option value="${esc(m)}">`).join("");
    // datalists are awkward on phones: also offer a plain picker
    const pick = $("aiModelPick");
    pick.innerHTML = `<option value="">Choose a model (${models.length})…</option>` + models.map(m => `<option>${esc(m)}</option>`).join("");
    pick.hidden = !models.length;
    if (!$("aiModel").value.trim()) $("aiModel").value = pickDefaultModel(f.provider, models);
    pick.value = $("aiModel").value;
    msg("aiMsg", models.length ? `${models.length} models available.` : "No models listed. Type a model name.", true);
    return !!$("aiModel").value.trim();
  } catch (e) {
    $("aiManual").open = true;
    msg("aiMsg", e.message);
    return false;
  } finally { $("btnModels").disabled = false; }
}
$("btnModels").onclick = loadModels;
$("aiModelPick").onchange = e => { if (e.target.value) $("aiModel").value = e.target.value; };

async function connect() {
  msg("aiMsg", "");
  const f = aiForm();
  $("btnConnect").disabled = $("btnPaste").disabled = true;
  $("btnConnect").textContent = "Testing…";
  try {
    const client = new AIClient({ ...f, maxRetries: 1 });
    await client.ping();
    store.ai.set({ provider: client.provider, model: client.model, apiKey: client.apiKey, baseUrl: f.baseUrl }, $("aiRemember").checked);
    $("aiKey").value = "";
    msg("aiMsg", `Connected (${client.model}).`, true);
    refresh();
  } catch (e) {
    $("aiManual").open = true;
    msg("aiMsg", e instanceof AIError ? e.message : String(e.message || e));
  } finally { $("btnConnect").disabled = $("btnPaste").disabled = false; $("btnConnect").textContent = "Connect & test"; }
}
$("btnConnect").onclick = connect;
$("btnDisconnect").onclick = () => { store.ai.clear(); msg("aiMsg", "Disconnected. The key was removed from this device.", true); refresh(); };

function currentAI() {
  const c = store.ai.get();
  return c ? new AIClient({ provider: c.provider, model: c.model, apiKey: c.apiKey, baseUrl: c.baseUrl }) : null;
}

// ─── Ask my AI app ──────────────────────────────────────────────
function openAsk(result) {
  const text = buildAskPrompt(result, { context: loadConfig(store.settings.get()).analysis.context });
  $("askText").value = text;
  $("btnAskShare").hidden = typeof navigator.share !== "function";
  msg("askMsg", "");
  $("askModal").hidden = false;
}
$("btnAskClose").onclick = () => { $("askModal").hidden = true; };
$("askModal").onclick = e => { if (e.target === $("askModal")) $("askModal").hidden = true; };
document.addEventListener("keydown", e => { if (e.key === "Escape") $("askModal").hidden = true; });
$("btnAskShare").onclick = async () => {
  try { await navigator.share({ title: "My calendar summary", text: $("askText").value }); }
  catch (e) { if (e.name !== "AbortError") msg("askMsg", "Sharing didn't work here. Tap Copy instead."); }
};
$("btnAskCopy").onclick = async () => {
  try { await navigator.clipboard.writeText($("askText").value); }
  catch { $("askText").select(); document.execCommand("copy"); }
  msg("askMsg", "Copied. Open your AI app and paste it into a new chat.", true);
};

// ─── Settings ───────────────────────────────────────────────────
const FORM_IDS = ["sOwnerName", "sOwnerEmails", "sOrgName", "sOrgDomains", "sTeam", "sCategories", "sDefaultCat", "sOrgLabel",
  "sHighlighted", "sAliases", "sDomainNames", "sFocusLabel", "sMinMeetings", "sFocusCats", "sFocusOrgs", "sResearchCats",
  "sResearchMax", "sResearchFields", "sContext"];
function loadSettingsForm() {
  const f = settingsToForm(loadConfig(store.settings.get()));
  for (const id of FORM_IDS) $(id).value = f[id];
}
$("btnSaveSettings").onclick = () => {
  const f = Object.fromEntries(FORM_IDS.map(id => [id, $(id).value]));
  store.settings.set(pickEditable(formToSettings(f, store.settings.get())));
  loadSettingsForm();
  msg("sMsg", "Saved on this device. They apply to the next analysis.", true);
  refresh();
};
$("btnExportSettings").onclick = () => download("calendar-analyzer-settings.json", JSON.stringify(store.settings.get(), null, 2) + "\n", "application/json");
$("btnImportSettings").onclick = () => $("importFile").click();
$("importFile").onchange = async e => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("not a settings object");
    const clean = pickEditable(data);
    loadConfig(clean);   // validate
    store.settings.set(clean);
    loadSettingsForm();
    msg("sMsg", "Imported.", true);
    refresh();
  } catch (err) {
    msg("sMsg", `Couldn't import that file: ${err.message}`);
  }
};

// ─── Run ────────────────────────────────────────────────────────
function preset(n) { const p = presetMonths(n); $("from").value = p.from; $("to").value = p.to; }
document.querySelectorAll("[data-preset]").forEach(b => b.onclick = () => preset(+b.dataset.preset));
preset(6);
document.querySelectorAll("[data-sample]").forEach(b => b.onclick = () => { $("stepRun").open = true; run({ source: "sample" }); });
$("btnRun").onclick = () => {
  if (!store.google.token()) return msg("runMsg", "Connect Google Calendar first (step 1), or analyze the sample data.");
  const picked = calendars.filter(c => selected.has(c.key) && !included(c));   // in the list's order
  if (!picked.length) return msg("runMsg", adding ? "Pick at least one calendar to add." : "Pick at least one calendar above.");
  const range = monthRange($("from").value, $("to").value);
  if (!range) return msg("runMsg", "Choose a valid date range.");
  run({ source: "google", calendars: picked, range, adding });
};

async function fetchJSON(path) {
  const r = await fetch(path, { cache: "no-store" });
  if (!r.ok) throw new Error(`Couldn't load ${path} (${r.status})`);
  return r.json();
}

async function run(job) {
  if (running) return;
  running = true;
  msg("runMsg", "");
  document.querySelectorAll("#btnRun, [data-sample]").forEach(b => (b.disabled = true));
  $("prog").hidden = false;
  let lastPercent = 0;
  const progress = ({ message, percent }) => {
    lastPercent = percent || lastPercent;
    $("progBar").style.width = lastPercent + "%";
    $("progMsg").textContent = message || "";
  };
  progress({ message: "Starting…", percent: 2 });
  let lock = null;
  try { lock = await navigator.wakeLock?.request("screen"); } catch { /* not supported or denied */ }
  try {
    let events, cfg, meta;
    if (job.source === "sample") {
      const [sample, sampleCfg] = await Promise.all([fetchJSON("samples/sample_events.json"), fetchJSON("samples/sample_config.json")]);
      events = sample.events;
      cfg = loadConfig(sampleCfg);
      meta = { calendar_name: sample.calendar_name || "Sample calendar", start_date: events[0].start.slice(0, 10), end_date: events[events.length - 1].start.slice(0, 10), source: "sample" };
    } else {
      cfg = loadConfig(store.settings.get());
      const prev = job.adding ? job.adding.rec.result : null;
      const names = nameCalendars(job.calendars, prev ? prev.meta.calendars || [prev.meta.calendar_name] : []);
      const sources = [];
      for (const [i, cal] of job.calendars.entries()) {
        const acct = store.google.accounts().find(a => a.email === cal.account);
        if (!acct || !acct.token) throw new GoogleAuthError(`Sign in to ${cal.account} again to read “${cal.summary}”.`);
        const client = new CalendarClient({ accessToken: acct.token.accessToken });
        const label = job.calendars.length > 1 ? `${cal.summary} (${i + 1}/${job.calendars.length})` : cal.summary;
        progress({ message: `Fetching ${label}…`, percent: 3 + Math.floor((9 * i) / job.calendars.length) });
        try {
          const evs = await client.getEvents(cal.id, job.range.timeMin, job.range.timeMax,
            n => progress({ message: `Fetching ${label}… ${n} events`, percent: 3 + Math.floor((9 * i) / job.calendars.length) }));
          sources.push({ name: names[i], events: evs });
        } catch (e) {
          if (e instanceof GoogleAuthError) throw e;
          throw new Error(`Couldn't read the calendar “${cal.summary || cal.id}”: ${e.message}`);
        }
      }
      if (prev) {
        events = extendCalendars(prev.events || [], sources);
        const all = [...(prev.meta.calendars || [prev.meta.calendar_name]), ...names];
        meta = { calendar_name: all.join(" + "), calendars: all, start_date: prev.meta.start_date, end_date: prev.meta.end_date, source: "google", ai: prev.meta.ai };
      } else {
        events = mergeCalendars(sources);
        meta = { calendar_name: names.join(" + "), calendars: names, start_date: job.range.startDate, end_date: job.range.endDate, source: "google" };
      }
    }
    if (!events.length) { progress({ message: "", percent: 0 }); msg("runMsg", "No events in that date range."); return; }
    const known = new Set(cfg.highlighted.map(h => h.name.toLowerCase()));
    for (const n of lines("runHighlights")) if (!known.has(n.toLowerCase())) cfg.highlighted.push({ name: n, label: "" });

    const ai = currentAI();
    if (ai) ai.onWait = ms => progress({ message: `The AI asked to slow down (free tiers allow only a few requests a minute). Waiting ${Math.ceil(ms / 1000)}s…`, percent: lastPercent });
    const add = job.adding;
    const result = await runAnalysis(events, cfg, { ai, progress, meta, reuse: add ? add.rec.result : null });
    const id = add ? add.id : `${slugify(meta.calendar_name)}-${Date.now().toString(36)}`;
    const calendarKeys = job.source === "google" ? [...(add ? add.rec.calendarKeys || [] : []), ...job.calendars.map(c => c.key)] : [];
    await store.analyses.put({ id, created: add ? add.rec.created : new Date().toISOString(), updated: add ? new Date().toISOString() : undefined,
      meta: result.meta, result, calendarKeys });
    if (add) stopAdding();
    msg("runMsg", `Done: ${result.meta.meetings_count} meetings, ${result.meta.organizations_count} organizations.`, true);
    await loadPast();
    location.hash = `#/a/${encodeURIComponent(id)}`;
  } catch (e) {
    if (e instanceof GoogleAuthError) { store.google.setToken(null); refresh(); }
    msg("runMsg", e.message || String(e));
  } finally {
    running = false;
    $("prog").hidden = true;
    document.querySelectorAll("#btnRun, [data-sample]").forEach(b => (b.disabled = false));
    try { await lock?.release(); } catch { /* already released */ }
  }
}

// ─── Analyses ───────────────────────────────────────────────────
async function loadPast() {
  const list = await store.analyses.list();
  $("pastWrap").hidden = !list.length;
  $("past").innerHTML = list.map(a => `<div class="past">
      <div><div class="name">${esc(a.meta.calendar_name)}</div>
        <div class="hint">${a.meta.meetings_count} meetings · ${esc(a.meta.start_date || "")} → ${esc(a.meta.end_date || "")} · ${a.meta.ai ? "AI" : "rules only"}</div></div>
      <div class="acts"><button class="link" data-open="${esc(a.id)}">Open</button><button class="danger" data-del="${esc(a.id)}">Delete</button></div></div>`).join("");
  $("past").querySelectorAll("[data-open]").forEach(b => b.onclick = () => { location.hash = `#/a/${encodeURIComponent(b.dataset.open)}`; });
  $("past").querySelectorAll("[data-del]").forEach(b => b.onclick = async () => {
    if (!confirm("Delete this analysis from this device?")) return;
    await store.analyses.remove(b.dataset.del);
    loadPast();
  });
}

async function showDashboard(id) {
  const rec = await store.analyses.get(id);
  if (!rec) { location.hash = "#/"; return; }
  await scriptsReady();
  $("home").hidden = true;
  $("dashView").hidden = false;
  if (dashboard) dashboard.destroy();
  const r = rec.result;
  const name = r.meta.calendar_name || "calendar";
  document.title = `${name} · Calendar Analyzer`;
  dashboard = window.CalendarDashboard.mount($("dashboard"), dashboardData(r), {
    actions: [
      { label: "✨ Ask my AI app", onClick: () => openAsk(r) },
      ...(r.meta.source === "google" && r.events ? [{ menu: true, label: "Add calendars", hint: "From any of your Google accounts. Updates this analysis", onClick: () => startAdding(id) }] : []),
      { menu: true, label: "Save snapshot", hint: "The whole dashboard in one file. Opens offline; keep it or send it", onClick: () => exportDashboard(r) },
      { menu: true, label: "Download data (.zip)", hint: "Advanced: all tables and notes, for spreadsheets or the command line", onClick: () => downloadData(r) },
      { menu: true, danger: true, label: "Delete this analysis", hint: "Removes it from this device", onClick: () => deleteAnalysis(id) },
    ],
  });
  scrollTo(0, 0);
}

async function exportDashboard(result) {
  const [d3, js, css] = await Promise.all(["vendor/d3.v7.min.js", "dashboard.js", "dashboard.css"].map(p => fetch(p).then(r => r.text())));
  const name = result.meta.calendar_name || "calendar";
  const html = buildDashboardHtml({ d3, dashboardJs: js, dashboardCss: css }, dashboardData(result), `${name} · dashboard`);
  download(`${slugify(name)}-snapshot.html`, html, "text/html");
}

function downloadData(result) {
  const name = result.meta.calendar_name || "calendar";
  download(`${slugify(name)}-data.zip`, createZip(analysisFiles(result)), "application/zip");
}

async function deleteAnalysis(id) {
  if (!confirm("Delete this analysis from this device?")) return;
  await store.analyses.remove(id);
  location.hash = "#/";
}

function download(name, text, type) {
  const blob = new Blob([text], { type: type || "text/plain" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

function scriptsReady() {
  if (window.CalendarDashboard && window.d3) return Promise.resolve();
  return new Promise(resolve => window.addEventListener("load", resolve, { once: true }));
}

$("btnBack").onclick = () => { location.hash = "#/"; };
window.addEventListener("hashchange", route);

// ─── Go ─────────────────────────────────────────────────────────
const incoming = handleIncoming();
refresh();
loadSettingsForm();
loadPast();
if (incoming?.ok) msg("gMsg", incoming.ok, true);
if (incoming?.err) msg("gMsg", incoming.err);
if (incoming?.open) $(incoming.open).open = true;
else if (store.google.token()) $("stepRun").open = true;
else $("stepGoogle").open = true;
route();
if (store.addTo.get()) startAdding(store.addTo.get());
