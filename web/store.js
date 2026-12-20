// Device storage. Everything stays in this browser on this device.
//
//   settings     localStorage  (user settings JSON)
//   Google       Client ID and the signed-in accounts' addresses in localStorage; access tokens in
//                sessionStorage, one per account (each expires within an hour)
//   AI           in sessionStorage, or localStorage when "Remember on this device" is ticked
//   analyses     IndexedDB (falls back to memory where IndexedDB is unavailable)

const K = {
  settings: "ca.settings", clientId: "ca.google.clientId", token: "ca.google.token",
  oauthState: "ca.google.state", ai: "ca.ai", calendars: "ca.google.calendars",
  tokens: "ca.google.tokens", accounts: "ca.google.accounts", addTo: "ca.addTo",
};

function safe(storage) {
  try { const k = "__ca_test"; storage.setItem(k, "1"); storage.removeItem(k); return storage; }
  catch { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; }
}
const local = typeof localStorage !== "undefined" ? safe(localStorage) : safe(null);
const session = typeof sessionStorage !== "undefined" ? safe(sessionStorage) : safe(null);
const readJSON = (s, k) => { try { return JSON.parse(s.getItem(k) || "null"); } catch { return null; } };

export const settings = {
  get: () => readJSON(local, K.settings) || {},
  set: v => local.setItem(K.settings, JSON.stringify(v)),
};

export const google = {
  clientId: () => local.getItem(K.clientId) || "",
  setClientId: id => (id ? local.setItem(K.clientId, id) : local.removeItem(K.clientId)),
  /** A token from a sign-in whose account isn't known yet (until its calendars are listed). */
  pending(now = Date.now()) {
    const t = readJSON(session, K.token);
    return valid(t, now) ? t : null;
  },
  /** Any usable token: is Google connected at all? */
  token(now = Date.now()) {
    return this.pending(now) || this.accounts(now).map(a => a.token).find(Boolean) || null;
  },
  /** setToken(t) keeps a new sign-in's token until its account is known; setToken(null) signs out of every account. */
  setToken(t) {
    if (t) return session.setItem(K.token, JSON.stringify(t));
    session.removeItem(K.token); session.removeItem(K.tokens); local.removeItem(K.accounts);
  },
  /** The accounts signed in on this device, in the order they were added: [{ email, token|null }]. */
  accounts(now = Date.now()) {
    const tokens = readJSON(session, K.tokens) || {};
    return (readJSON(local, K.accounts) || []).map(email => ({ email, token: valid(tokens[email], now) ? tokens[email] : null }));
  },
  addAccount(email, token) {
    const tokens = readJSON(session, K.tokens) || {};
    tokens[email] = token;
    session.setItem(K.tokens, JSON.stringify(tokens));
    const list = readJSON(local, K.accounts) || [];
    if (!list.includes(email)) local.setItem(K.accounts, JSON.stringify([...list, email]));
    if (JSON.stringify(readJSON(session, K.token)) === JSON.stringify(token)) session.removeItem(K.token);
  },
  /** Forget an account's token (it expired or was refused) but keep it listed, to sign in again. */
  dropToken(email) {
    const tokens = readJSON(session, K.tokens) || {};
    delete tokens[email];
    session.setItem(K.tokens, JSON.stringify(tokens));
  },
  removeAccount(email) {
    this.dropToken(email);
    local.setItem(K.accounts, JSON.stringify((readJSON(local, K.accounts) || []).filter(e => e !== email)));
  },
  /** The calendars picked last time, as "account/calendar id" (remembered on this device). */
  selectedCalendars: () => readJSON(local, K.calendars) || [],
  setSelectedCalendars: ids => local.setItem(K.calendars, JSON.stringify(ids)),
  newState() {
    const a = new Uint8Array(16);
    crypto.getRandomValues(a);
    const s = [...a].map(b => b.toString(16).padStart(2, "0")).join("");
    session.setItem(K.oauthState, s);
    return s;
  },
  takeState() { const s = session.getItem(K.oauthState); session.removeItem(K.oauthState); return s; },
};

const valid = (t, now) => !!(t && t.accessToken && t.expiresAt > now + 60000);

/** The analysis that calendars are being added to (kept across the Google sign-in page). */
export const addTo = {
  get: () => session.getItem(K.addTo) || "",
  set: id => (id ? session.setItem(K.addTo, id) : session.removeItem(K.addTo)),
};

export const ai = {
  get: () => readJSON(session, K.ai) || readJSON(local, K.ai),
  remembered: () => !!readJSON(local, K.ai),
  set(cfg, remember) {
    session.setItem(K.ai, JSON.stringify(cfg));
    if (remember) local.setItem(K.ai, JSON.stringify(cfg)); else local.removeItem(K.ai);
  },
  clear() { session.removeItem(K.ai); local.removeItem(K.ai); },
};

// ─── Analyses (IndexedDB) ────────────────────────────────────────
const DB = "calendar-analyzer", STORE = "analyses";
const memory = new Map();
let dbPromise = null;

function open() {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (!dbPromise) {
    dbPromise = new Promise(resolve => {
      let req;
      try { req = indexedDB.open(DB, 1); } catch { resolve(null); return; }
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    });
  }
  return dbPromise;
}

function tx(db, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const r = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(r && r.result);
    t.onerror = () => reject(t.error);
  });
}

export const analyses = {
  async list() {
    const db = await open();
    const all = db ? await tx(db, "readonly", s => s.getAll()) : [...memory.values()];
    return (all || []).map(({ id, created, meta }) => ({ id, created, meta })).sort((a, b) => (a.created < b.created ? 1 : -1));
  },
  async get(id) {
    const db = await open();
    return db ? tx(db, "readonly", s => s.get(id)) : memory.get(id);
  },
  async put(record) {
    const db = await open();
    if (db) await tx(db, "readwrite", s => s.put(record)); else memory.set(record.id, record);
    return record.id;
  },
  async remove(id) {
    const db = await open();
    if (db) await tx(db, "readwrite", s => s.delete(id)); else memory.delete(id);
  },
};
