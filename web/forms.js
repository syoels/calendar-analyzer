// Settings ⇄ the simple text fields of the settings form. Pure functions (tested in Node).

const lines = text => String(text || "").split(/\r?\n/).map(s => s.trim()).filter(Boolean);

function pairs(text, sep) {
  const out = {};
  for (const l of lines(text)) {
    const i = l.indexOf(sep);
    if (i <= 0) continue;
    const k = l.slice(0, i).trim(), v = l.slice(i + 1).trim();
    if (k && v) out[k] = v;
  }
  return out;
}

/** Normalized config → form field values (strings). */
export function settingsToForm(cfg) {
  return {
    sOwnerName: cfg.owner.name || "",
    sOwnerEmails: (cfg.owner.emails || []).join("\n"),
    sOrgName: cfg.organization.name || "",
    sOrgDomains: (cfg.organization.domains || []).join("\n"),
    sTeam: (cfg.team_members || []).join("\n"),
    sCategories: (cfg.categories || []).map(c => c.name + (c.keywords.length ? ": " + c.keywords.join(", ") : "")).join("\n"),
    sDefaultCat: cfg.default_category || "",
    sOrgLabel: cfg.labels.organization || "",
    sHighlighted: (cfg.highlighted || []).map(h => h.name + (h.label ? " | " + h.label : "")).join("\n"),
    sAliases: Object.entries(cfg.aliases || {}).map(([k, v]) => `${k} = ${v}`).join("\n"),
    sDomainNames: Object.entries(cfg.domain_names || {}).map(([k, v]) => `${k} = ${v}`).join("\n"),
    sFocusLabel: cfg.labels.focus || "",
    sMinMeetings: String(cfg.vis.min_meetings ?? 2),
    sFocusCats: (cfg.focus.categories || []).join("\n"),
    sFocusOrgs: (cfg.focus.organizations || []).join("\n"),
    sResearchCats: (cfg.research.categories || []).join("\n"),
    sResearchMax: String(cfg.research.max_orgs ?? 20),
    sResearchFields: (cfg.research.fields || []).map(f => `${f.field}: ${f.description}`).join("\n"),
    sContext: cfg.analysis.context || "",
  };
}

/**
 * Form field values → user settings. `previous` (the user's saved settings) keeps what the
 * form can't edit: per-category domains/organizations/colors and any other keys.
 */
export function formToSettings(f, previous = {}) {
  const prevCats = new Map((previous.categories || []).map(c => [typeof c === "string" ? c : c.name, typeof c === "string" ? { name: c } : c]));
  const categories = lines(f.sCategories).map(l => {
    const i = l.indexOf(":");
    const name = (i === -1 ? l : l.slice(0, i)).trim();
    const keywords = i === -1 ? [] : l.slice(i + 1).split(",").map(x => x.trim()).filter(Boolean);
    const prev = prevCats.get(name) || {};
    const c = { name, keywords };
    for (const k of ["domains", "organizations", "color"]) if (prev[k] && (Array.isArray(prev[k]) ? prev[k].length : true)) c[k] = prev[k];
    return c;
  }).filter(c => c.name);
  const num = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) && n >= 0 ? n : d; };
  return {
    ...previous,
    owner: { name: String(f.sOwnerName || "").trim(), emails: lines(f.sOwnerEmails) },
    organization: { name: String(f.sOrgName || "").trim(), domains: lines(f.sOrgDomains) },
    team_members: lines(f.sTeam),
    labels: { ...(previous.labels || {}), organization: String(f.sOrgLabel || "").trim() || "Organization", focus: String(f.sFocusLabel || "").trim() || "Focus" },
    categories,
    default_category: String(f.sDefaultCat || "").trim() || "External",
    highlighted: lines(f.sHighlighted).map(l => { const [n, ...rest] = l.split("|"); return { name: n.trim(), label: rest.join("|").trim() }; }).filter(h => h.name),
    aliases: pairs(f.sAliases, "="),
    domain_names: pairs(f.sDomainNames, "="),
    focus: { categories: lines(f.sFocusCats), organizations: lines(f.sFocusOrgs) },
    vis: { ...(previous.vis || {}), min_meetings: Math.max(1, num(f.sMinMeetings, 2)) },
    research: {
      ...(previous.research || {}),
      categories: lines(f.sResearchCats),
      max_orgs: num(f.sResearchMax, 20),
      fields: lines(f.sResearchFields).map(l => {
        const i = l.indexOf(":");
        return i > 0 ? { field: l.slice(0, i).trim().replace(/\s+/g, "_"), description: l.slice(i + 1).trim() } : null;
      }).filter(Boolean),
    },
    analysis: { ...(previous.analysis || {}), context: String(f.sContext || "").trim() },
  };
}

/** Calendar month inputs ('YYYY-MM') → RFC 3339 range covering whole months. */
export function monthRange(from, to) {
  if (!/^\d{4}-\d{2}$/.test(from || "") || !/^\d{4}-\d{2}$/.test(to || "") || from > to) return null;
  const [y, m] = to.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { startDate: `${from}-01`, endDate: `${to}-${String(last).padStart(2, "0")}`,
    timeMin: `${from}-01T00:00:00Z`, timeMax: `${to}-${String(last).padStart(2, "0")}T23:59:59Z` };
}

/** The last `months` calendar months ending with the current one, as month-input values. */
export function presetMonths(months, now = new Date()) {
  const p = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  return { from: p(new Date(now.getFullYear(), now.getMonth() - months + 1, 1)), to: p(now) };
}

/** A sensible model to preselect after "Load models" (the user can always change it). */
export function pickDefaultModel(provider, models) {
  const list = (models || []).filter(Boolean);
  const skip = /(image|tts|audio|live|embed|vision|whisper|dall|moderation|realtime|transcribe|search|computer)/i;
  const usable = list.filter(m => !skip.test(m));
  const latest = xs => xs.slice().sort((a, b) => b.localeCompare(a, "en", { numeric: true }))[0];
  if (provider === "gemini") {
    const flash = usable.filter(m => /flash/i.test(m) && !/lite/i.test(m));
    return latest(flash.filter(m => !/preview|exp/i.test(m))) || latest(flash) || usable[0] || list[0] || "";
  }
  if (provider === "anthropic") return latest(usable.filter(m => /sonnet/i.test(m))) || usable[0] || list[0] || "";
  if (provider === "openai") return latest(usable.filter(m => /gpt.*mini/i.test(m))) || latest(usable.filter(m => /^gpt/i.test(m))) || usable[0] || list[0] || "";
  return usable[0] || list[0] || "";
}
