# Development guide

## Setup

```bash
git clone https://github.com/syoels/calendar-analyzer && cd calendar-analyzer
npm test                    # node --test && python -m unittest; should end green
python app.py               # run the app at http://localhost:5050
```

- **Needed:** Node 20+ (engine tests and CLI) and Python 3.10+ (local server and its tests). There's nothing to `npm install`; the project has no dependencies.
- **Optional:** the end-to-end browser tests need `pip install playwright && python -m playwright install chromium`.

## How it fits together

```
web/index.html ─ app.js ─┬─ engine/  (analysis: no DOM, no Node APIs)
                         │    config · heuristics · tables · stats · ai · analysis · google · pipeline · export · util
                         ├─ dashboard.js / dashboard.css   (classic script; also inlined into exported files)
                         ├─ forms.js (settings form ⇄ settings)   store.js (localStorage / sessionStorage / IndexedDB)
cli.mjs ─────────────────┘  (Node: same engine, writes files + dashboard.html)
app.py                      (serves web/ on 127.0.0.1)
```

- **One engine.** All analysis logic lives in `web/engine/`, used by both the browser and the CLI. Don't duplicate it.
- **Browser-safe JavaScript.** No build step. Avoid syntax older mobile Safari can't parse, such as regex look-behind (`hasWord()` in `util.js` exists for this reason).
- **Parity with Python's difflib.** `sequenceRatio()` must match CPython's `difflib` exactly. `tests/js/fixtures/difflib.json` holds 400 pairs computed with CPython; regenerate it with the script in that test's history if you change the rules.

## The workflow

Every change follows the same loop:

1. **Run the suite first:** `npm test`. If it isn't green before you start, fix or report that first.
2. **Write the test with the change:**
   - **New feature:** add tests for what it does, its edge cases, and what it must not do.
   - **Bug fix:** write a test that reproduces the bug and watch it fail, then fix the code.
   - **Behaviour change:** update the tests that describe the old behaviour. Changing a test is fine; quietly weakening it isn't. Explain the change in the commit message.
   - **UI or mobile change:** extend the browser tests (phone viewport first).
   - **Refactor:** tests shouldn't need to change. If they do, the refactor changed behaviour.
3. **Run the whole suite again** before committing. CI runs it on Linux, Windows and macOS for every push and pull request.

When you add a module, add a matching test file, and add a row to the table below.

## What is tested where

| Test file | Covers | Notes |
|---|---|---|
| `tests/js/util.test.mjs` | `engine/util.js` | difflib parity (400 CPython-computed pairs), Unicode word matching, CSV, ISO weeks |
| `tests/js/config.test.mjs` | `engine/config.js` | defaults, merge, normalisation, public view (no owner data) |
| `tests/js/heuristics.test.mjs` | `engine/heuristics.js` | org from domain, aliases and fuzzy matching, internal/solo, categories, prep blocks, sample shape |
| `tests/js/tables.test.mjs` | `engine/tables.js`, `engine/stats.js` | dedup, counts, CSV round-trip, summary sections |
| `tests/js/ai.test.mjs` | `engine/ai.js`, `engine/analysis.js` | four provider wire formats, retries, timeouts, model listing, the rules for merging AI answers |
| `tests/js/google.test.mjs` | `engine/google.js` | read-only scope, auth URL, redirect parsing and state check, paging, expiry |
| `tests/js/calendars.test.mjs` | `pipeline.mergeCalendars`, the `calendar` column | several calendars together: merging, the same meeting in two calendars counted once, recurring instances kept apart, time order across time zones |
| `tests/js/free-ai.test.mjs` | `engine/prompt.js`, rate-limit waits in `engine/ai.js`, batched research, `forms.pickDefaultModel` | "Ask my AI app" summary (no people, emails or titles; length-capped), fewer requests (20 meetings per request, research in one request), honouring the provider's wait hints, default model choice |
| `tests/js/pipeline.test.mjs` | `engine/pipeline.js`, `engine/export.js` | full runs with and without AI, files, rebuild from CSV, export escaping and self-containment |
| `tests/js/zip.test.mjs` | `engine/zip.js` | CRC-32 check value, round-trip of text, Unicode names and bytes, empty zip, readable by Python's `zipfile` |
| `tests/js/add-calendars.test.mjs` | `engine/pipeline.js` (`extendCalendars`, `nameCalendars`, reuse), `engine/analysis.js` | adding calendars to stored events, names across accounts, only new meetings and organizations go to the AI, failed answers asked again |
| `tests/js/store.test.mjs` | `store.js` | several Google accounts: pending sign-in, one token per account, expiry, remove, sign out |
| `tests/js/dashboard.test.mjs` | `dashboard.js` (pure parts) | filters (incl. the calendar filter), periods, summaries, KPIs, signals, safe markdown |
| `tests/js/app.test.mjs` | `forms.js`, `cli.mjs` | settings form round trip, month ranges, CLI as a real process |
| `tests/py/test_server.py` | `app.py`, `web/privacy.html`, `web/terms.html` | serves only `web/`, JS MIME types, no listings, localhost only, every page asset exists, privacy/terms pages linked and stating what Google's verification checks |
| `tests/py/test_browser.py` | the whole app | phone end-to-end (Google sign-in → AI linking → analysis → dashboard → ⋮ menu: snapshot, data .zip, delete; menu fits a 390px screen), a second Google account (own token per account, remove), adding calendars to an analysis (only the new calendar fetched, only new meetings to the AI, cancel), several calendars together (selection remembered, filter, no double counting), Get a key → Paste key for Anthropic and Gemini (default model, free-tier note), Paste key's fallbacks (no clipboard access, a prompt never answered), "Ask my AI app" (content, copy), offline export, filters, forged sign-in, shared setup link |

## Test conventions

- **Offline and deterministic:**
  - JavaScript tests replace external services with `MockServer` from `tests/js/helpers.mjs`, a local HTTP server you script per test:
    ```js
    const srv = await MockServer.start();
    srv.on("GET", "/users/me/calendarList", req => [200, { items: [] }]);   // fixed reply (may return a Promise)
    srv.queue("POST", "/chat/completions", [429, {}], [200, {...}]);        // one-shot replies, in order
    srv.last("/chat/completions").headers;                                   // inspect what was sent
    ```
    Point clients at `srv.url` with the `baseUrl` / `apiBase` options. `new FakeAI().install(srv)` answers all four AI wire formats with replies shaped like the project's prompts. `answerByTitle(fake, {...})` steers it per event.
  - Browser tests replace Google and the AI provider with Playwright routes and abort any other outside request. If the app starts calling a new host, the test fails.
- **Build inputs with helpers:** `event(title, { start, minutes, guests: [att(email, name)] })`, `day(n)` for dates, `cfg(settings)` for a normalised config.
- **Invented data only.** Use names you make up and the reserved `.example` domain (`acme.example`). For personal-webmail cases use `webmail.example`, which `cfg()` treats as webmail. Never use real webmail addresses.
- **Fast:** inject `sleep: noSleep` into `AIClient` rather than waiting for retries. The JavaScript suite runs in about 2 seconds.
- **Name tests by behaviour**, e.g. `category: only replaces the default, never facts or the user's rules`, so a failure reads as a sentence.

## Sample data

`web/samples/sample_events.json` is generated by `web/samples/make_sample.py` (seeded, so the output is reproducible) and analysed with `web/samples/sample_config.json`. `heuristics.test.mjs` pins its shape. If you change the generator, regenerate the file and update those expectations in the same commit.

## Deploying

`.github/workflows/pages.yml` publishes `web/` to GitHub Pages on every push to `main`, after the tests pass. To turn it on: repository *Settings → Pages → Source: GitHub Actions*.

## Before committing

- [ ] `npm test` is green
- [ ] new or changed behaviour has tests
- [ ] `git status` shows no `config.json`, `.env` or `analysis_outputs/` (all git-ignored)
- [ ] no real names, companies or emails in tracked files
