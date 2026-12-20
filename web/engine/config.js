// Settings. Everything specific to a person, company or field of work comes from the
// user's own settings; without any, the tool runs on these neutral defaults.

export const DEFAULTS = Object.freeze({
  owner: { name: "", emails: [] },
  organization: { name: "", domains: [] },
  team_members: [],
  labels: { organization: "Organization", person: "Person", focus: "Focus" },
  highlighted: [],
  aliases: {},
  domain_names: {},
  // Personal webmail domains: attendees from these are individuals, not organizations.
  personal_email_domains: [
    "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com",
    "msn.com", "yahoo.com", "icloud.com", "me.com", "mac.com", "aol.com",
    "proton.me", "protonmail.com", "gmx.com", "gmx.net", "mail.com",
    "yandex.com", "zoho.com", "fastmail.com", "hey.com",
  ],
  // Calendar-system addresses that are not people.
  ignored_email_patterns: [
    "resource.calendar.google.com", "group.calendar.google.com",
    "noreply", "no-reply", "calendar-notification",
  ],
  categories: [],
  default_category: "External",
  research: {
    categories: [],
    max_orgs: 20,
    fields: [
      { field: "summary", description: "One-sentence description of what the organization does" },
      { field: "size", description: "Approximate size, if known" },
      { field: "location", description: "Headquarters or main location, if known" },
      { field: "website", description: "Main website, if known" },
    ],
  },
  focus: { categories: [], organizations: [] },
  vis: { min_meetings: 2, last_meeting_days: 0 },
  analysis: { context: "", batch_size: 20 },
});

/** Keys a user may set (the web app's settings form and settings files). */
export const EDITABLE_KEYS = ["owner", "organization", "team_members", "labels", "highlighted", "aliases",
  "domain_names", "categories", "default_category", "research", "focus", "vis", "analysis",
  "personal_email_domains", "ignored_email_patterns"];

export const BUILTIN_CATEGORY_COLORS = { Internal: "#64748b", Solo: "#475569", External: "#3b82f6" };
export const PALETTE = ["#3b82f6", "#22c55e", "#a855f7", "#f97316", "#ec4899",
  "#14b8a6", "#eab308", "#ef4444", "#8b5cf6", "#06b6d4"];

// colours for your own categories: the palette without the built-in categories' colours
const USER_PALETTE = PALETTE.filter(c => !Object.values(BUILTIN_CATEGORY_COLORS).includes(c));

const isObj = v => v && typeof v === "object" && !Array.isArray(v);
const clone = v => JSON.parse(JSON.stringify(v));

export function merge(base, override) {
  const out = clone(base);
  for (const [k, v] of Object.entries(override || {})) {
    if (isObj(v) && isObj(out[k])) out[k] = merge(out[k], v);
    else if (v !== null && v !== undefined) out[k] = clone(v);
  }
  return out;
}

/** Only the keys a user may set; anything else in a settings file is dropped. */
export function pickEditable(settings) {
  const out = {};
  for (const k of EDITABLE_KEYS) if (settings && k in settings) out[k] = settings[k];
  return out;
}

/** Defaults + user settings, normalized for lookups. */
export function loadConfig(userSettings = {}) {
  return normalize(merge(DEFAULTS, pickEditable(userSettings)));
}

const lowerList = (xs, strip = "") => (xs || []).map(x => String(x).toLowerCase().trim().replace(strip, "")).filter(Boolean);

export function normalize(cfg) {
  cfg.owner.emails = lowerList(cfg.owner.emails);
  cfg.organization.domains = lowerList(cfg.organization.domains, /^@/);
  cfg.personal_email_domains = lowerList(cfg.personal_email_domains);
  cfg.team_members = (cfg.team_members || []).map(String);

  cfg.highlighted = (cfg.highlighted || []).map(h =>
    typeof h === "string" ? { name: h, label: "" } : (isObj(h) && h.name ? { name: h.name, label: h.label || "" } : null)
  ).filter(Boolean);

  cfg.categories = (cfg.categories || []).map((c, i) => {
    if (typeof c === "string") c = { name: c };
    return {
      name: c.name,
      keywords: lowerList(c.keywords),
      domains: lowerList(c.domains, /^@/),
      organizations: lowerList(c.organizations),
      color: c.color || USER_PALETTE[i % USER_PALETTE.length],
    };
  }).filter(c => c.name);

  cfg.domain_names = Object.fromEntries(Object.entries(cfg.domain_names || {}).map(([k, v]) => [k.toLowerCase(), v]));
  cfg.aliases = { ...(cfg.aliases || {}) };
  cfg.focus = { categories: cfg.focus?.categories || [], organizations: cfg.focus?.organizations || [] };
  return cfg;
}

export function categoryColors(cfg, extraNames = []) {
  const colors = { ...BUILTIN_CATEGORY_COLORS };
  for (const c of cfg.categories) colors[c.name] = c.color;
  let i = cfg.categories.length;
  for (const name of extraNames) {
    if (name && !(name in colors)) colors[name] = USER_PALETTE[i++ % USER_PALETTE.length];
  }
  return colors;
}

/** The subset of config embedded in dashboards (never includes owner emails or rules). */
export function publicView(cfg, categoryNames = []) {
  return {
    labels: cfg.labels,
    highlighted: cfg.highlighted,
    focus: cfg.focus,
    vis: cfg.vis,
    categoryColors: categoryColors(cfg, categoryNames),
    ownerOrganization: cfg.organization.name,
  };
}
