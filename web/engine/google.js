// Google Calendar, READ ONLY, from the browser.
//
// Sign-in uses the OAuth 2.0 browser ("implicit") flow: the page sends the user to Google,
// Google sends them back with a short-lived access token in the URL fragment. Only the
// calendar.readonly scope is ever requested, and any token carrying a write scope is refused.
// The user supplies their own "Web application" OAuth client ID; no client secret is needed.

export const SCOPE = "https://www.googleapis.com/auth/calendar.readonly";
export const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
export const API_BASE = "https://www.googleapis.com/calendar/v3";

export class GoogleAuthError extends Error {
  constructor(message, code) { super(message); this.name = "GoogleAuthError"; this.code = code; }
}

export function checkReadonlyScope(scope) {
  scope = String(scope || "");
  if (!scope.includes("calendar.readonly")) throw new GoogleAuthError(`Granted scope '${scope}' does not include calendar.readonly`, "scope");
  let rest = scope.split(SCOPE).join("");
  for (const harmless of ["openid", "profile", "email"]) rest = rest.split(harmless).join("");
  if (rest.includes("calendar")) throw new GoogleAuthError(`A calendar write scope was granted (${scope}); refusing to use it.`, "scope");
}

export function looksLikeClientId(id) {
  return /^[\w-]+\.apps\.googleusercontent\.com$/.test(String(id || "").trim());
}

/** URL to send the user to. redirectUri must be listed in the OAuth client's "Authorized redirect URIs". */
export function buildAuthUrl({ clientId, redirectUri, state, loginHint, authEndpoint = AUTH_ENDPOINT }) {
  const p = new URLSearchParams({
    client_id: clientId, redirect_uri: redirectUri, response_type: "token", scope: SCOPE,
    include_granted_scopes: "false", state, prompt: "select_account",
  });
  if (loginHint) p.set("login_hint", loginHint);
  return `${authEndpoint}?${p}`;
}

/** The page address Google should send the user back to (no query, no fragment). */
export function redirectUriFor(location) {
  return location.origin + location.pathname;
}

/**
 * Read Google's reply from location.hash. Returns null if the hash isn't an OAuth reply.
 * Throws GoogleAuthError on errors, state mismatch or a non-read-only scope.
 */
export function parseRedirect(hash, expectedState, now = Date.now()) {
  const h = String(hash || "").replace(/^#/, "");
  if (!h) return null;
  const p = new URLSearchParams(h);
  if (!p.has("access_token") && !p.has("error")) return null;
  if (!expectedState || p.get("state") !== expectedState) {
    throw new GoogleAuthError("This sign-in reply doesn't match a sign-in started here. Please try again.", "state");
  }
  if (p.has("error")) throw new GoogleAuthError(`Google sign-in was cancelled or failed: ${p.get("error")}`, p.get("error"));
  const scope = p.get("scope") || "";
  checkReadonlyScope(scope);
  return { accessToken: p.get("access_token"), scope, expiresAt: now + (parseInt(p.get("expires_in"), 10) || 3600) * 1000 };
}

export class CalendarClient {
  constructor({ accessToken, apiBase = API_BASE, fetchImpl, timeoutMs = 60000 }) {
    this.token = accessToken;
    this.apiBase = apiBase.replace(/\/+$/, "");
    this.fetch = fetchImpl || ((...a) => globalThis.fetch(...a));
    this.timeoutMs = timeoutMs;
  }

  async get(url) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), this.timeoutMs);
    let res;
    try { res = await this.fetch(url, { headers: { Authorization: `Bearer ${this.token}` }, signal: ctl.signal }); }
    catch (e) { throw new Error(`Could not reach Google Calendar (${e.message || e}).`); }
    finally { clearTimeout(t); }
    if (res.status === 401) throw new GoogleAuthError("Your Google sign-in has expired. Please sign in again.", "expired");
    if (!res.ok) throw new Error(`Google Calendar error (${res.status}): ${(await res.text().catch(() => "")).slice(0, 300)}`);
    return res.json();
  }

  async listCalendars() {
    const data = await this.get(`${this.apiBase}/users/me/calendarList`);
    return (data.items || []).map(c => ({ id: c.id || "", summary: c.summary || "", description: c.description || "",
      accessRole: c.accessRole || "", primary: Boolean(c.primary), backgroundColor: c.backgroundColor || "" }));
  }

  async getEvents(calendarId, timeMin, timeMax, onPage) {
    const events = [];
    let pageToken = null;
    do {
      const p = new URLSearchParams({ timeMin, timeMax, maxResults: "250", singleEvents: "true", orderBy: "startTime" });
      if (pageToken) p.set("pageToken", pageToken);
      const data = await this.get(`${this.apiBase}/calendars/${encodeURIComponent(calendarId)}/events?${p}`);
      for (const ev of data.items || []) events.push(parseEvent(ev));
      if (onPage) onPage(events.length);
      pageToken = data.nextPageToken;
    } while (pageToken);
    return events;
  }
}

export function parseEvent(ev) {
  const start = ev.start || {}, end = ev.end || {};
  const attendees = (ev.attendees || []).map(a => ({ email: a.email || "", name: a.displayName || "",
    response: a.responseStatus || "", organizer: Boolean(a.organizer), self: Boolean(a.self) }));
  return {
    event_id: ev.id || "", ical_uid: ev.iCalUID || "", title: ev.summary || "",
    start: start.dateTime || start.date || "", end: end.dateTime || end.date || "",
    location: ev.location || "", description: String(ev.description || "").slice(0, 1000),
    creator_email: ev.creator?.email || "", creator_name: ev.creator?.displayName || "",
    organizer_email: ev.organizer?.email || "", organizer_name: ev.organizer?.displayName || "",
    attendees, attendee_count: attendees.length, status: ev.status || "",
    hangout_link: ev.hangoutLink || "", html_link: ev.htmlLink || "", recurring_event_id: ev.recurringEventId || "",
  };
}
