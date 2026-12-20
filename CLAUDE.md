# Working on this repo

Instructions for anyone, human or AI agent, changing the code. The full guide is [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Always

1. **Run the tests before you start**, so you know the baseline is green:
   ```bash
   npm test            # = node --test  &&  python -m unittest
   ```
2. **Write or update tests with every change**, in the same change:
   - **New behaviour:** add tests for it, including the edge cases and the "must not happen" cases.
   - **Bug fix:** first add a test that fails because of the bug, then fix it.
   - **Changed behaviour:** update the tests that describe it. Never delete or weaken a test just to make it pass; if a test is wrong, say why when you change it.
   - **UI or mobile changes:** extend `tests/py/test_browser.py`, which runs the real app on a phone-sized screen.
3. **Run the full suite again before you finish** and report the result. Don't call a change done while anything fails.
4. **Before a commit:** the suite is green and `git status` shows no personal files.

## Architecture in one breath

Everything runs in the browser:
- **Analysis engine:** `web/engine/*.js`, ES modules with no DOM or Node APIs, also used by `cli.mjs` in Node.
- **Dashboard:** `web/dashboard.js`, a classic script that is also inlined into exported files.
- **App:** `web/app.js`.

`app.py` only serves `web/`. There is one engine; don't add analysis logic anywhere else.

## Rules the tests protect

Keep these true. Each has tests; extend them if you touch the area.

- **No personal or industry content in tracked files.** No real people, companies, emails or field-specific knowledge in code, docs, tests or samples. Everything specific comes from the user's own settings. Test and sample data use invented names on the reserved `.example` domain.
- **AI is optional and connected only by the user's token.** Every feature that uses AI must also work, possibly reduced, without AI. AI never overrides facts: email-domain organizations (except a whole-org rename by majority), aliases, internal/solo, and categories from the user's rules. Keys never end up in results, exports or URLs.
- **Google access is read-only.** Only `calendar.readonly` is requested; write scopes and forged OAuth replies (state mismatch) are refused.
- **Data stays on the device:**
  - The only network calls are to Google and to the user's chosen AI provider.
  - Exported dashboards make no network requests at all.
  - Calendar text is data: it is escaped in the dashboard and in exports.
- **It works on phones:** charts fit a 390px-wide screen, touch opens details, and form fields don't trigger zoom.
- **No build step and no runtime dependencies.** The engine runs in browsers as-is (avoid syntax that older mobile Safari can't parse, such as regex look-behind) and in Node 20+. The Python side uses only the standard library. Playwright is an optional test extra.

## Tests in one minute

- `node --test`: the engine, dashboard logic, settings form and CLI. About 2 seconds, offline.
- `python -m unittest`: the local server, plus end-to-end browser tests on phone and desktop. The browser tests skip without Playwright.
- **Helpers:**
  - JavaScript, in `tests/js/helpers.mjs`: `event()`, `att()` and `cfg()` build inputs, `MockServer` stands in for any HTTP API, and `FakeAI` gives AI replies.
  - Browser tests replace Google and the AI provider with Playwright routes.
- **No real network or keys:** never call real Google or AI services from tests, and never read the developer's own `.env`, `config.json` or browser data.
