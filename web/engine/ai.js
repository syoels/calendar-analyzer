// AI connector — one small interface over several providers, using fetch().
//
// Nothing in this project talks to an AI model unless the user connects one with a token.
// The same code runs in a phone's browser (requests go straight from the device to the
// provider) and in Node (the CLI).
//
//   provider: anthropic | openai | openai-compatible | gemini
//   apiKey:   the provider's key/token (optional for local openai-compatible servers)
//   model:    the model name (required)
//   baseUrl:  optional; required for openai-compatible (e.g. http://localhost:11434/v1)

import { sleep as realSleep } from "./util.js";

export const PROVIDERS = ["anthropic", "openai", "openai-compatible", "gemini"];

export const DEFAULT_BASE_URLS = {
  anthropic: "https://api.anthropic.com",
  openai: "https://api.openai.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
};

const ALIASES = { claude: "anthropic", google: "gemini", openai_compatible: "openai-compatible",
  compatible: "openai-compatible", local: "openai-compatible", ollama: "openai-compatible" };

export class AIError extends Error {
  constructor(message) { super(message); this.name = "AIError"; }
}

export const normalizeProvider = p => {
  const v = String(p || "").trim().toLowerCase();
  return ALIASES[v] || v;
};

const RETRY = new Set([429, 500, 502, 503, 504, 529]);

export class AIClient {
  constructor({ provider, model, apiKey = "", baseUrl = "", timeoutMs = 120000, maxRetries = 5, fetchImpl, sleep, onWait } = {}) {
    provider = normalizeProvider(provider);
    if (!PROVIDERS.includes(provider)) throw new AIError(`Unknown AI provider '${provider}'. Use one of: ${PROVIDERS.join(", ")}`);
    if (!model) throw new AIError("A model name is required.");
    if (provider !== "openai-compatible" && !apiKey) throw new AIError(`An API key is required for provider '${provider}'.`);
    if (provider === "openai-compatible" && !baseUrl) throw new AIError("A base URL is required for an openai-compatible provider.");
    this.provider = provider;
    this.model = model;
    this.apiKey = apiKey || "";
    this.baseUrl = (baseUrl || DEFAULT_BASE_URLS[provider] || "").replace(/\/+$/, "");
    this.timeoutMs = timeoutMs;
    this.maxRetries = maxRetries;
    this.fetch = fetchImpl || ((...a) => globalThis.fetch(...a));
    this.sleep = sleep || realSleep;
    this.onWait = onWait || null;     // called with the wait (ms) when a rate limit makes us pause
  }

  /** From AI_* variables (Node: process.env), or null when AI_PROVIDER is unset. */
  static fromEnv(env, opts = {}) {
    if (!String(env.AI_PROVIDER || "").trim()) return null;
    return new AIClient({ provider: env.AI_PROVIDER, model: String(env.AI_MODEL || "").trim(),
      apiKey: String(env.AI_API_KEY || "").trim(), baseUrl: String(env.AI_BASE_URL || "").trim(), ...opts });
  }

  /** Safe to display: never includes the key. */
  describe() { return { provider: this.provider, model: this.model, base_url: this.baseUrl }; }

  async complete(system, user, maxTokens = 4096) {
    const [url, headers, body] = this.request(system, user, maxTokens);
    const data = await this.post(url, headers, body);
    return this.parse(data);
  }

  ping() { return this.complete("Reply with the single word: ok", "ping", 16); }

  request(system, user, maxTokens) {
    switch (this.provider) {
      case "anthropic":
        return [`${this.baseUrl}/v1/messages`,
          { "x-api-key": this.apiKey, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" },
          { model: this.model, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] }];
      case "gemini":
        return [`${this.baseUrl}/models/${encodeURIComponent(this.model)}:generateContent`,
          { "x-goog-api-key": this.apiKey },
          { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts: [{ text: user }] }],
            generationConfig: { maxOutputTokens: maxTokens } }];
      default:
        return [`${this.baseUrl}/chat/completions`,
          this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {},
          { model: this.model, max_tokens: maxTokens, messages: [{ role: "system", content: system }, { role: "user", content: user }] }];
    }
  }

  parse(data) {
    if (this.provider === "anthropic") {
      return (data.content || []).filter(b => b.type === "text").map(b => b.text || "").join("");
    }
    if (this.provider === "gemini") {
      const c = data.candidates || [];
      if (!c.length) throw new AIError(`Empty response: ${JSON.stringify(data).slice(0, 300)}`);
      return (c[0].content?.parts || []).map(p => p.text || "").join("");
    }
    const ch = data.choices || [];
    if (!ch.length) throw new AIError(`Empty response: ${JSON.stringify(data).slice(0, 300)}`);
    return ch[0].message?.content || "";
  }

  async post(url, headers, body) {
    let delay = 2000;
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await fetchWithTimeout(this.fetch, url, {
          method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
        }, this.timeoutMs);
      } catch (e) {
        if (attempt < this.maxRetries) { await this.sleep(delay); delay = Math.min(delay * 2, 60000); continue; }
        throw new AIError(unreachable(this.provider, url, e));
      }
      if (res.ok) return res.json();
      const raw = await res.text().catch(() => "");
      if (RETRY.has(res.status) && attempt < this.maxRetries) {
        // wait as long as the provider asks (free tiers say how long), else back off exponentially
        const wait = Math.max(delay, retryHintMs(res.headers, raw));
        if (this.onWait) this.onWait(wait);
        await this.sleep(wait); delay = Math.min(delay * 2, 60000); continue;
      }
      throw new AIError(`${this.provider} API error (${res.status}): ${raw.slice(0, 500)}`);
    }
  }

  /** List the models a key can use (for the setup screen). */
  static async listModels({ provider, apiKey = "", baseUrl = "", fetchImpl } = {}) {
    provider = normalizeProvider(provider);
    const doFetch = fetchImpl || ((...a) => globalThis.fetch(...a));
    const base = (baseUrl || DEFAULT_BASE_URLS[provider] || "").replace(/\/+$/, "");
    if (!base) throw new AIError("A base URL is needed to list models for this provider.");
    let url, headers = {};
    if (provider === "anthropic") {
      url = `${base}/v1/models?limit=100`;
      headers = { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" };
    } else if (provider === "gemini") {
      url = `${base}/models?pageSize=200`; headers = { "x-goog-api-key": apiKey };
    } else {
      url = `${base}/models`; if (apiKey) headers = { Authorization: `Bearer ${apiKey}` };
    }
    let res;
    try { res = await fetchWithTimeout(doFetch, url, { headers }, 30000); }
    catch (e) { throw new AIError(unreachable(provider, url, e)); }
    if (!res.ok) throw new AIError(`${provider} rejected the request (${res.status}): ${(await res.text().catch(() => "")).slice(0, 300)}`);
    const data = await res.json();
    if (provider === "gemini") {
      return (data.models || []).filter(m => (m.supportedGenerationMethods || []).includes("generateContent"))
        .map(m => m.name.replace(/^models\//, "")).sort();
    }
    return (data.data || []).map(m => m.id).filter(Boolean).sort();
  }
}

/**
 * How long a provider asked us to wait, in ms (0 if it didn't say): a Retry-After header, or
 * Google's RetryInfo "retryDelay" in the error body. Capped at 2 minutes.
 */
export function retryHintMs(headers, bodyText) {
  let ms = 0;
  const ra = headers && typeof headers.get === "function" ? headers.get("retry-after") : null;
  if (ra && /^\d+(\.\d+)?$/.test(ra.trim())) ms = parseFloat(ra) * 1000;
  try {
    const details = JSON.parse(bodyText || "null")?.error?.details || [];
    for (const d of details) {
      const m = /^(\d+(?:\.\d+)?)s$/.exec(String(d.retryDelay || ""));
      if (m) ms = Math.max(ms, parseFloat(m[1]) * 1000);
    }
  } catch { /* not JSON */ }
  return Math.min(Math.round(ms), 120000);
}

async function fetchWithTimeout(doFetch, url, init, ms) {
  const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const t = ctl ? setTimeout(() => ctl.abort(), ms) : null;
  try { return await doFetch(url, ctl ? { ...init, signal: ctl.signal } : init); }
  finally { if (t) clearTimeout(t); }
}

function unreachable(provider, url, e) {
  const why = e?.name === "AbortError" ? "timed out" : (e?.message || String(e));
  return `Could not reach ${provider} at ${url} (${why}). Check the address and your connection. ` +
    "In a browser this can also mean the server doesn't accept requests from web pages (CORS).";
}

/** Extract JSON from a model reply, tolerating ``` fences and surrounding prose. */
export function parseJsonReply(text) {
  let t = String(text || "").trim();
  if (t.startsWith("```")) {
    t = t.includes("\n") ? t.slice(t.indexOf("\n") + 1) : "";
    if (t.trimEnd().endsWith("```")) t = t.trimEnd().slice(0, -3);
  }
  t = t.trim();
  try { return JSON.parse(t); } catch { /* fall through */ }
  for (const [o, c] of [["[", "]"], ["{", "}"]]) {
    const s = t.indexOf(o), e = t.lastIndexOf(c);
    if (s !== -1 && e > s) { try { return JSON.parse(t.slice(s, e + 1)); } catch { /* next */ } }
  }
  throw new Error("No JSON found in model reply");
}
