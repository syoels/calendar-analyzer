"""
End-to-end tests of the web app in a real (headless) Chromium, on a phone and a desktop screen.

Google and the AI provider are replaced at the network level (Playwright request routing), so the
app's real code runs unchanged: OAuth redirect, Calendar API, AI calls, IndexedDB, dashboard, export.

Skipped unless Playwright and a browser are available:
    pip install playwright && python -m playwright install chromium
Set CHROME_PATH to use an installed Chrome/Chromium instead.
"""
import json
import pathlib
import shutil
import tempfile
import zipfile
import os
import re
import threading
import unittest
import urllib.parse

from tests.py.helpers import ROOT, serve

try:
    from playwright.sync_api import sync_playwright
except ImportError:  # pragma: no cover
    sync_playwright = None

SCOPE = "https://www.googleapis.com/auth/calendar.readonly"
CLIENT_ID = "1234-test.apps.googleusercontent.com"
PHONE = dict(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, device_scale_factor=2,
             user_agent="Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1")
DESKTOP = dict(viewport={"width": 1280, "height": 900})


def google_events():
    """The fictional sample calendar in Google Calendar API format."""
    with open(os.path.join(ROOT, "web", "samples", "sample_events.json"), encoding="utf-8") as f:
        events = json.load(f)["events"]
    out = []
    for e in events:
        out.append({"id": e["event_id"], "iCalUID": e["event_id"] + "@google.com", "summary": e["title"], "status": e["status"], "location": e["location"],
                    "hangoutLink": e["hangout_link"], "start": {"dateTime": e["start"]}, "end": {"dateTime": e["end"]},
                    "attendees": [{"email": a["email"], "displayName": a["name"], "self": a["self"],
                                   "responseStatus": a["response"]} for a in e["attendees"]]})
    return out


def other_calendar_events():
    """A second calendar: a copy of the first Northwind meeting (same iCal UID, own id) plus two new meetings."""
    first_nw = next(e for e in google_events() if any("northwind.example" in a["email"] for a in e.get("attendees", [])))
    copy = dict(first_nw, id="copy-in-other-calendar")
    fresh = [{"id": f"fresh{i}", "iCalUID": f"fresh{i}@google.com", "summary": f"Freshorg intro {i}", "status": "confirmed",
              "start": {"dateTime": f"2026-11-1{i}T10:00:00+02:00"}, "end": {"dateTime": f"2026-11-1{i}T10:30:00+02:00"},
              "attendees": [{"email": "alex@yourco.example", "self": True, "responseStatus": "accepted"},
                            {"email": "kim@freshorg.example", "displayName": "Kim Fresh", "responseStatus": "accepted"}]}
             for i in (1, 2)]
    return [copy] + fresh


def fake_ai_text(user):
    blocks = re.split(r"--- EVENT (\d+) ---", user)
    if len(blocks) > 1:
        return json.dumps([{"index": int(i), "purpose": f"Fake purpose {i}", "confidence": "high"} for i in blocks[1::2]])
    if user.startswith("Organizations:"):
        names = [l[2:].split(" (seen in:")[0] for l in user.split("\n\n")[0].split("\n")[1:]]
        return json.dumps({n: {"summary": "A fictional organization", "size": "unknown"} for n in names})
    if "statistical summary" in user:
        return "## Fake AI notes\n- something worth attention"
    return "ok"


def menu(page, item):
    """Open the dashboard's ⋮ menu and choose an item."""
    page.click(".cd-menubtn")
    page.click(f'.cd-menu [role=menuitem]:has-text("{item}")')


def open_step(page, step_id):
    page.evaluate(f"document.getElementById('{step_id}').open = true")


def launch(p):
    for path in (os.environ.get("CHROME_PATH"), None, "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"):
        try:
            return p.chromium.launch(executable_path=path) if path else p.chromium.launch()
        except Exception:
            continue
    return None


@unittest.skipIf(sync_playwright is None, "Playwright not installed")
class BrowserApp(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        cls.browser = launch(cls.pw)
        if not cls.browser:
            cls.pw.stop()
            raise unittest.SkipTest("no Chromium available")
        cls.server, cls.base = serve()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.browser.close()
        cls.pw.stop()

    def context(self, clipboard=True, **kw):
        ctx = self.browser.new_context(accept_downloads=True, **kw)
        if clipboard:
            ctx.grant_permissions(["clipboard-read", "clipboard-write"], origin=self.base.rstrip("/"))
        self.ai_requests, self.ai_prompts, self.google_requests, self.errors = [], [], [], []
        self.next_account = "work@example"     # which account the next Google sign-in picks

        def auth(route):
            q = urllib.parse.parse_qs(urllib.parse.urlparse(route.request.url).query)
            self.google_requests.append(("auth", q))
            token = "fake-token" if self.next_account == "work@example" else "fake-token-2"
            frag = urllib.parse.urlencode({"access_token": token, "expires_in": "3600", "token_type": "Bearer",
                                           "scope": SCOPE, "state": q["state"][0]})
            route.fulfill(status=302, headers={"Location": q["redirect_uri"][0] + "#" + frag})

        def calendar(route):
            url = route.request.url
            self.google_requests.append(("api", url, route.request.headers.get("authorization")))
            second = route.request.headers.get("authorization") == "Bearer fake-token-2"
            if url.split("?")[0].endswith("/users/me/calendarList"):
                body = {"items": [{"id": "me@second.example", "summary": "Family", "primary": True}, {"id": "team@second.example", "summary": "Work"}]} if second else \
                       {"items": [{"id": "work@example", "summary": "Work", "primary": True}, {"id": "other", "summary": "Other"}]}
            elif "/calendars/other/events" in url or "/calendars/me%40second.example/events" in url:
                body = {"items": other_calendar_events()}
            else:
                body = {"items": google_events()}
            route.fulfill(status=200, content_type="application/json", body=json.dumps(body),
                          headers={"Access-Control-Allow-Origin": "*"})

        def anthropic(route):
            req = route.request
            cors = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS"}
            if req.method == "OPTIONS":
                return route.fulfill(status=204, headers=cors)
            self.ai_requests.append((req.method, req.url, req.headers))
            if req.url.split("?")[0].endswith("/v1/models"):
                return route.fulfill(status=200, content_type="application/json", headers=cors,
                                     body=json.dumps({"data": [{"id": "fake-model-b"}, {"id": "fake-model-a"}]}))
            body = json.loads(req.post_data)
            self.ai_prompts.append(body["messages"][0]["content"])
            text = fake_ai_text(body["messages"][0]["content"])
            route.fulfill(status=200, content_type="application/json", headers=cors,
                          body=json.dumps({"content": [{"type": "text", "text": text}]}))

        ctx.route("https://accounts.google.com/o/oauth2/v2/auth**", auth)
        ctx.route("https://www.googleapis.com/calendar/v3/**", calendar)
        ctx.route("https://api.anthropic.com/**", anthropic)

        def gemini(route):
            req = route.request
            cors = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS"}
            if req.method == "OPTIONS":
                return route.fulfill(status=204, headers=cors)
            self.ai_requests.append((req.method, req.url, req.headers))
            if "/models?" in req.url or req.url.endswith("/models"):
                return route.fulfill(status=200, content_type="application/json", headers=cors, body=json.dumps({"models": [
                    {"name": "models/gemini-9-pro", "supportedGenerationMethods": ["generateContent"]},
                    {"name": "models/gemini-9-flash", "supportedGenerationMethods": ["generateContent"]},
                    {"name": "models/gemini-9-flash-lite", "supportedGenerationMethods": ["generateContent"]}]}))
            body = json.loads(req.post_data)
            text = fake_ai_text(body["contents"][0]["parts"][0]["text"])
            route.fulfill(status=200, content_type="application/json", headers=cors,
                          body=json.dumps({"candidates": [{"content": {"parts": [{"text": text}]}}]}))

        ctx.route("https://generativelanguage.googleapis.com/**", gemini)
        # nothing else may leave the device
        ctx.route(re.compile(r"^https?://(?!127\.0\.0\.1|localhost|accounts\.google\.com|www\.googleapis\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com).*"),
                  lambda route: (self.errors.append("unexpected request " + route.request.url), route.abort()))
        # the providers' key pages (registered last, so they take precedence over the catch-all above)
        ctx.route("https://console.anthropic.com/**", lambda r: r.fulfill(status=200, body="key page"))
        ctx.route("https://aistudio.google.com/**", lambda r: r.fulfill(status=200, body="key page"))
        page = ctx.new_page()
        page.on("pageerror", lambda e: self.errors.append(str(e) + " @ " + (e.stack or "")))
        page.on("console", lambda m: self.errors.append(m.text) if m.type == "error" else None)
        return ctx, page

    def test_phone_end_to_end_google_ai_dashboard_export(self):
        ctx, page = self.context(**PHONE)
        try:
            page.goto(self.base)
            # 1. Google: setup instructions show this page's exact origin and redirect URI
            self.assertTrue(page.is_visible("#gSetup"))
            self.assertEqual(page.text_content("#gRedirect"), self.base)
            page.fill("#gClientId", "not a client id")
            page.click("#btnSaveClient")
            self.assertIn("doesn't look like", page.text_content("#gMsg"))
            page.fill("#gClientId", CLIENT_ID)
            page.click("#btnSaveClient")
            page.click("#btnSignIn")
            page.wait_for_selector(".cal.sel")                          # back from Google, calendars loaded, primary picked
            auth = [g for g in self.google_requests if g[0] == "auth"][0][1]
            self.assertEqual(auth["scope"], [SCOPE])
            self.assertEqual(auth["response_type"], ["token"])
            self.assertEqual(auth["client_id"], [CLIENT_ID])
            self.assertNotIn("access_token", page.url)                  # token removed from the address bar
            self.assertIn("connected", page.text_content("#chipGoogle"))

            # 2. AI: list models, pick one, connect (keys go straight to the provider)
            open_step(page, "stepAI")
            page.select_option("#aiProvider", "anthropic")
            self.assertFalse(page.is_visible("#geminiNote"))                 # free-tier note is Gemini's only
            with page.expect_popup() as pop:
                page.click("#btnGetKey")                                    # opens the provider's key page
            self.assertTrue(pop.value.url.startswith("https://console.anthropic.com/"), pop.value.url)
            pop.value.close()
            page.evaluate("navigator.clipboard.writeText('sk-test-key')")   # the user copied their key there
            page.click("#btnPaste")                                         # one tap: models → default → connect
            page.wait_for_selector("#aiDone:not([hidden])")
            self.assertIn("anthropic · fake-model-a", page.text_content("#chipAI"))
            post = [r for r in self.ai_requests if r[0] == "POST"][0]
            self.assertEqual(post[2]["x-api-key"], "sk-test-key")
            self.assertEqual(post[2]["anthropic-dangerous-direct-browser-access"], "true")
            self.assertEqual(page.input_value("#aiKey"), "")              # key field cleared after connecting
            self.assertIsNone(page.evaluate("localStorage.getItem('ca.ai')"))  # not remembered unless asked

            # 3. Run on the real (fake) calendar
            open_step(page, "stepRun")
            page.click("#btnRun")
            page.wait_for_selector(".cd .cd-kpis .cd-kpi", timeout=30000)
            self.assertRegex(page.url, r"#/a/work-")
            api_calls = [g for g in self.google_requests if g[0] == "api"]
            self.assertTrue(all(c[2] == "Bearer fake-token" for c in api_calls))
            self.assertIn("timeMin=", [c for c in api_calls if "/events" in c[1]][0][1])
            self.assertIn("AI: anthropic · fake-model-a", page.text_content(".cd-sub"))

            # 4. The dashboard works by touch on a phone
            page.click('.cd-tab[data-view="timeline"]')
            page.wait_for_selector(".cd-view svg circle")
            width = page.evaluate("document.querySelector('.cd-view svg').getBoundingClientRect().right")
            self.assertLessEqual(width, 390, "chart overflows the phone screen")
            self.assertLessEqual(page.evaluate("document.documentElement.scrollWidth"), 390)
            page.locator(".cd-view svg circle").first.tap()
            page.wait_for_selector(".cd.sheet-open")
            self.assertIn("Fake purpose", page.text_content(".cd-sheet .body"))
            self.assertIn("A fictional organization", page.text_content(".cd-sheet .body"))
            page.tap(".cd-sheet header button")
            page.click('.cd-tab[data-view="notes"]')
            self.assertIn("Fake AI notes", page.text_content(".cd-view"))

            # 4b. Ask my AI app: a summary to share with the user's own AI app, without people's names
            page.click("text=Ask my AI app")
            page.wait_for_selector("#askModal:not([hidden])")
            shared = page.input_value("#askText")
            self.assertIn("# Meeting summary", shared)
            self.assertIn("| Organization |", shared)
            for private in ("Dana Fox", "@northwind.example", "fake-token", "sk-test-key"):
                self.assertNotIn(private, shared)
            page.click("#btnAskCopy")
            self.assertEqual(page.evaluate("navigator.clipboard.readText()"), shared)
            self.assertIn("Copied", page.text_content("#askMsg"))
            page.click("#btnAskClose")
            self.assertTrue(page.is_hidden("#askModal"))

            # 5. Only "Ask my AI app" and ⋮ are in the header; the rest is in the menu
            visible = [b.text_content().strip() for b in page.locator(".cd-actions button").all() if b.is_visible()]
            self.assertEqual(visible, ["✨ Ask my AI app", "⋮"])
            page.click(".cd-menubtn")
            items = page.locator(".cd-menu [role=menuitem] b").all_text_contents()
            self.assertEqual(items, ["Add calendars", "Save snapshot", "Download data (.zip)", "Delete this analysis"])
            box = page.locator(".cd-menu").bounding_box()                    # fully on screen at 390px
            self.assertGreaterEqual(box["x"], 0)
            self.assertLessEqual(box["x"] + box["width"], 390)
            page.keyboard.press("Escape")
            self.assertTrue(page.is_hidden(".cd-menu"))
            page.click(".cd-menubtn")
            page.click(".cd h1")                                              # tapping elsewhere closes it
            self.assertTrue(page.is_hidden(".cd-menu"))

            # 6. Save snapshot: one offline file with the dashboard
            with page.expect_download() as dl:
                menu(page, "Save snapshot")
            self.assertTrue(dl.value.suggested_filename.endswith("-snapshot.html"), dl.value.suggested_filename)
            with open(dl.value.path(), encoding="utf-8") as f:
                exported = f.read()
            self.assertIn("CalendarDashboard.mount", exported)
            self.assertNotIn("sk-test-key", exported)
            self.assertNotIn("fake-token", exported)

            # 7. Download data: one zip with all the tables and notes
            with page.expect_download() as dl:
                menu(page, "Download data")
            self.assertTrue(dl.value.suggested_filename.endswith("-data.zip"), dl.value.suggested_filename)
            with zipfile.ZipFile(dl.value.path()) as z:
                self.assertIsNone(z.testzip())
                names = set(z.namelist())
                self.assertTrue({"meetings.csv", "organizations.csv", "personas.csv", "notes.md", "metadata.json"} <= names, names)
                self.assertTrue(z.read("meetings.csv").decode().startswith("timestamp,"))
                self.assertIn("Fake AI notes", z.read("notes.md").decode())
                self.assertNotIn(b"sk-test-key", b"".join(z.read(n) for n in names))

            # 8. Back home: the analysis is saved on the device, and survives a reload
            page.click("#btnBack")
            page.reload()
            page.wait_for_selector("#past .past")
            self.assertIn("Work", page.text_content("#past"))

            # 9. Delete it from the dashboard's menu (after confirming)
            page.click("#past [data-open]")
            page.wait_for_selector(".cd .cd-kpi")
            page.once("dialog", lambda d: d.dismiss())                     # "Cancel" keeps it
            menu(page, "Delete this analysis")
            self.assertTrue(page.is_visible(".cd .cd-kpi"))
            page.once("dialog", lambda d: d.accept())
            menu(page, "Delete this analysis")
            page.wait_for_selector("#home:not([hidden])")
            self.assertTrue(page.is_hidden("#pastWrap"))
            self.assertEqual(self.errors, [])
        finally:
            ctx.close()

    def sign_in(self, page):
        page.goto(self.base + "?gcid=" + CLIENT_ID)
        page.click("#btnSignIn")
        page.wait_for_selector(".cal.sel")

    def test_phone_several_calendars_together(self):
        ctx, page = self.context(**PHONE)
        try:
            self.sign_in(page)
            self.assertEqual(page.locator(".cal.sel").count(), 1)               # primary picked by default
            self.assertIn("1 calendar selected", page.text_content("#calCount"))
            page.locator('.cal:has-text("Other")').tap()
            self.assertEqual(page.locator(".cal.sel").count(), 2)
            self.assertIn("2 calendars selected", page.text_content("#calCount"))

            page.reload()                                                     # the choice is remembered
            page.wait_for_selector(".cal.sel")
            self.assertEqual(page.locator(".cal.sel").count(), 2)

            open_step(page, "stepRun")
            page.click("#btnRun")
            page.wait_for_selector(".cd .cd-kpis .cd-kpi", timeout=30000)
            fetched = [g[1] for g in self.google_requests if g[0] == "api" and "/events" in g[1]]
            self.assertTrue(any("/calendars/work%40example/events" in u for u in fetched))
            self.assertTrue(any("/calendars/other/events" in u for u in fetched))
            self.assertEqual(page.text_content(".cd h1"), "Work + Other")

            # calendar filter chips; the new organization only lives in "Other"
            page.click(".cd-morebtn")
            chips = page.locator('[data-chips="cals"] .cd-chip')
            self.assertEqual(chips.count(), 2)
            page.click('.cd-tab[data-view="organizations"]')
            self.assertIn("Freshorg", page.text_content(".cd-table"))
            page.locator('[data-chips="cals"] .cd-chip:has-text("Other")').tap()
            self.assertNotIn("Freshorg", page.text_content(".cd-table"))
            self.assertIn("Northwind", page.text_content(".cd-table"))          # also in Work, so it stays
            page.locator('[data-chips="cals"] .cd-chip:has-text("Other")').tap()

            # the meeting in both calendars is counted once and shows both calendars
            page.locator('.cd-table tr[data-org="Northwind"]').tap()
            page.wait_for_selector(".cd.sheet-open")
            whens = page.locator(".cd-sheet .mtg .when").all_text_contents()
            self.assertEqual(sum("Work, Other" in w for w in whens), 1)
            self.assertEqual(len(whens), len(set(whens)), "a meeting is listed twice")
            self.assertEqual(self.errors, [])
        finally:
            ctx.close()

    def test_phone_second_google_account(self):
        ctx, page = self.context(**PHONE)
        try:
            self.sign_in(page)
            self.assertEqual(page.locator(".cal").count(), 2)
            self.assertEqual(page.locator(".acct").count(), 0)                 # one account: no account headings
            add = page.locator("#btnAddAccount")
            self.assertTrue(add.is_visible())
            self.assertIn("quiet", add.get_attribute("class"))                  # subtle, not a main button

            self.next_account = "me@second.example"
            add.click()
            page.wait_for_selector(".acct >> nth=1")
            auths = [g[1] for g in self.google_requests if g[0] == "auth"]
            self.assertEqual(auths[-1]["prompt"], ["select_account"])           # Google asks which account
            self.assertEqual(auths[-1]["scope"], [SCOPE])
            self.assertEqual(page.locator(".acct .who").all_text_contents(), ["work@example", "me@second.example"])
            self.assertEqual(page.locator(".cal").count(), 4)
            self.assertIn("2 accounts", page.text_content("#gDone"))
            page.locator('.cal:has-text("Family")').tap()
            self.assertEqual(page.locator(".cal.sel").count(), 2)

            page.reload()                                                      # both accounts and the choice are remembered
            page.wait_for_selector(".acct >> nth=1")
            self.assertEqual(page.locator(".cal.sel").count(), 2)

            open_step(page, "stepRun")
            page.click("#btnRun")
            page.wait_for_selector(".cd .cd-kpis .cd-kpi", timeout=30000)
            events = {g[1].split("/calendars/")[1].split("/")[0]: g[2] for g in self.google_requests if g[0] == "api" and "/events" in g[1]}
            self.assertEqual(events, {"work%40example": "Bearer fake-token", "me%40second.example": "Bearer fake-token-2"})  # each with its own account
            self.assertEqual(page.text_content(".cd h1"), "Work + Family")

            page.click("#btnBack")
            open_step(page, "stepRun")
            page.locator('.acct:has-text("me@second.example") [data-remove]').click()
            page.wait_for_function("document.querySelectorAll('.cal').length === 2")
            self.assertEqual(page.locator(".acct").count(), 0)
            self.assertNotIn("fake-token-2", page.evaluate("JSON.stringify(sessionStorage) + JSON.stringify(localStorage)"))
            self.assertEqual(self.errors, [])
        finally:
            ctx.close()

    def test_phone_add_calendars_to_an_analysis(self):
        ctx, page = self.context(**PHONE)
        try:
            self.sign_in(page)
            page.evaluate("""sessionStorage.setItem('ca.ai', JSON.stringify({provider: 'anthropic', apiKey: 'sk-test-key', model: 'fake-model-a', baseUrl: ''}))""")
            page.reload()
            page.wait_for_selector(".cal.sel")
            open_step(page, "stepRun")
            page.click("#btnRun")
            page.wait_for_selector(".cd .cd-kpis .cd-kpi", timeout=30000)
            first_url = page.url
            self.assertEqual(page.text_content(".cd h1"), "Work")
            asked_before = len([p for p in self.ai_prompts if "--- EVENT" in p])
            self.assertGreater(asked_before, 0)

            # Cancel leaves everything as it was
            menu(page, "Add calendars")
            page.wait_for_selector("#addBanner:not([hidden])")
            self.assertIn("Work", page.text_content("#addBanner"))
            page.click("#btnAddCancel")
            self.assertTrue(page.is_hidden("#addBanner"))
            self.assertEqual(page.locator(".cal.inc").count(), 0)
            self.assertFalse(page.is_disabled("#from"))

            page.goto(first_url)
            page.wait_for_selector(".cd .cd-kpis .cd-kpi")
            menu(page, "Add calendars")
            page.wait_for_selector("#addBanner:not([hidden])")
            self.assertTrue(page.locator("#stepRun").evaluate("e => e.open"))
            work = page.locator('.cal:has-text("Work")')
            self.assertIn("inc", work.get_attribute("class"))                  # already in the analysis
            self.assertIn("Already in this analysis", work.text_content())
            self.assertEqual(work.get_attribute("aria-disabled"), "true")
            work.tap(force=True)
            self.assertIn("inc", work.get_attribute("class"))                  # can't be unticked
            self.assertTrue(page.is_disabled("#from") and page.is_disabled("#to"))   # same period as the analysis
            self.assertTrue(page.is_hidden("[data-sample]"))
            self.assertEqual(page.text_content("#btnRun").strip(), "Add to analysis")
            page.locator('.cal:has-text("Other")').tap()
            self.assertIn("1 calendar to add", page.text_content("#calCount"))

            self.google_requests.clear()
            prompts_before = len(self.ai_prompts)
            page.click("#btnRun")
            page.wait_for_function("document.querySelector('.cd h1') && document.querySelector('.cd h1').textContent === 'Work + Other'", timeout=30000)
            self.assertEqual(page.url, first_url)                               # the same analysis, updated
            fetched = [g[1] for g in self.google_requests if g[0] == "api" and "/events" in g[1]]
            self.assertTrue(fetched and all("/calendars/other/events" in u for u in fetched), fetched)   # only the new calendar
            new_prompts = [p for p in self.ai_prompts[prompts_before:] if "--- EVENT" in p]
            sent = re.findall(r"^Title: (.*)$", "\n".join(new_prompts), re.M)
            self.assertEqual(sorted(sent), ["Freshorg intro 1", "Freshorg intro 2"])    # only the new meetings go to the AI
            page.click('.cd-tab[data-view="organizations"]')
            self.assertIn("Freshorg", page.text_content(".cd-table"))

            page.click("#btnBack")
            page.wait_for_selector("#past .past")
            self.assertEqual(page.locator("#past .past").count(), 1)
            self.assertTrue(page.is_hidden("#addBanner"))                      # back to normal
            self.assertFalse(page.is_disabled("#from"))
            self.assertEqual(page.text_content("#btnRun").strip(), "Analyze")
            self.assertEqual(self.errors, [])
        finally:
            ctx.close()

    def test_phone_gemini_free_key_one_tap(self):
        ctx, page = self.context(**PHONE)
        try:
            page.goto(self.base)
            open_step(page, "stepAI")
            self.assertEqual(page.input_value("#aiProvider"), "gemini")         # the free option comes first
            self.assertIn("human reviewers may read", page.text_content("#geminiNote"))
            with page.expect_popup() as pop:
                page.click("#btnGetKey")
            self.assertTrue(pop.value.url.startswith("https://aistudio.google.com/apikey"))
            pop.value.close()
            page.evaluate("navigator.clipboard.writeText('  AIza-test-key  ')")
            page.click("#btnPaste")
            page.wait_for_selector("#aiDone:not([hidden])")
            self.assertIn("gemini · gemini-9-flash", page.text_content("#chipAI"))   # a stable Flash model picked
            post = [r for r in self.ai_requests if r[0] == "POST"][0]
            self.assertEqual(post[2]["x-goog-api-key"], "AIza-test-key")         # trimmed, sent in a header
            self.assertNotIn("key=", post[1])
            open_step(page, "stepRun")
            page.click('button:has-text("Analyze sample data")')
            page.wait_for_selector(".cd .cd-kpi", timeout=30000)
            self.assertIn("AI: gemini · gemini-9-flash", page.text_content(".cd-sub"))
            self.assertEqual(self.errors, [])
        finally:
            ctx.close()

    def test_paste_falls_back_to_typing_when_the_clipboard_is_unavailable(self):
        ctx, page = self.context(clipboard=False, **PHONE)
        try:
            page.goto(self.base)
            open_step(page, "stepAI")
            page.click("#btnPaste")
            page.wait_for_selector("#aiMsg.err", timeout=12000)        # gives up after a few seconds, never hangs
            self.assertIn("Couldn't read the clipboard", page.text_content("#aiMsg"))
            self.assertTrue(page.is_visible("#aiKey"))                           # manual entry opened
            self.assertEqual(page.evaluate("document.activeElement.id"), "aiKey")
        finally:
            ctx.close()

    def test_an_unanswered_clipboard_prompt_does_not_freeze_paste(self):
        ctx, page = self.context(**PHONE)
        try:
            # like a phone whose "Allow paste?" prompt is never answered
            page.add_init_script("navigator.clipboard.readText = () => new Promise(() => {});")
            page.goto(self.base)
            open_step(page, "stepAI")
            page.click("#btnPaste")
            page.wait_for_selector("#aiMsg.err", timeout=15000)
            self.assertIn("Couldn't read the clipboard", page.text_content("#aiMsg"))
            self.assertFalse(page.is_disabled("#btnPaste"))
        finally:
            ctx.close()

    def test_exported_dashboard_works_offline_from_disk(self):
        ctx, page = self.context(**PHONE)
        try:
            page.goto(self.base)
            page.click("text=Try it with fictional sample data")
            page.wait_for_selector(".cd .cd-kpi", timeout=30000)
            with page.expect_download() as dl:
                menu(page, "Save snapshot")
            tmp = tempfile.mkdtemp()
            path = os.path.join(tmp, dl.value.suggested_filename)
            dl.value.save_as(path)
            self.addCleanup(shutil.rmtree, tmp, True)
            offline = ctx.new_page()
            offline.on("pageerror", lambda e: self.errors.append(str(e)))
            offline.route("**/*", lambda r: r.continue_() if r.request.url.startswith("file:") else
                          (self.errors.append("network " + r.request.url), r.abort()))
            offline.goto(pathlib.Path(path).as_uri())
            for view in ("overview", "timeline", "engagement", "categories", "organizations", "people", "notes"):
                with self.subTest(view=view):
                    offline.click(f'.cd-tab[data-view="{view}"]', timeout=5000)
                    self.assertFalse(offline.is_visible(".cd-empty"), view)
            # the saved file has its own ⋮ menu, with the data download
            offline.click(".cd-menubtn")
            self.assertIn("Download meetings.csv", offline.text_content(".cd-menu"))
            self.assertEqual(self.errors, [])
        finally:
            ctx.close()

    def test_status_pills_are_the_same_size(self):
        # the "not set up" warning colour must not bring the warning box's padding and margin with it
        ctx, page = self.context(**PHONE)
        try:
            page.goto(self.base)
            page.wait_for_selector("#chipGoogle.warn")
            g, a = page.locator("#chipGoogle").bounding_box(), page.locator("#chipAI").bounding_box()
            self.assertEqual((g["y"], g["height"]), (a["y"], a["height"]))
            self.assertLess(g["height"], 30)
        finally:
            ctx.close()

    def test_desktop_filters_change_every_view(self):
        ctx, page = self.context(**DESKTOP)
        try:
            page.goto(self.base)
            page.click("text=Try it with fictional sample data")
            page.wait_for_selector(".cd .cd-kpi", timeout=30000)
            total = page.text_content(".cd-kpi .v")
            page.fill('.cd input[type=search]', "Northwind")
            page.wait_for_timeout(150)
            self.assertNotEqual(page.text_content(".cd-kpi .v"), total)
            page.click('.cd-tab[data-view="organizations"]')
            rows = page.locator(".cd-table tbody tr")
            self.assertEqual(rows.count(), 1)
            self.assertIn("Northwind", rows.first.text_content())
            # the app's own styles don't leak into the dashboard: number cells stay ordinary table cells
            for cell in (".cd-table tbody td.num", ".cd-table thead th.num"):
                style = page.locator(cell).first.evaluate("e => { const s = getComputedStyle(e); return [s.display, s.borderRadius]; }")
                self.assertEqual(style, ["table-cell", "0px"], cell)
            page.fill('.cd input[type=search]', "")
            page.click('.cd-chip:has-text("Clients")')                   # hide a category
            page.wait_for_timeout(150)
            self.assertNotIn("Quillworks", page.text_content(".cd-table"))
            self.assertEqual(self.errors, [])
        finally:
            ctx.close()

    def test_google_error_and_state_mismatch_are_reported(self):
        ctx, page = self.context(**PHONE)
        try:
            page.goto(self.base + "#access_token=x&scope=" + urllib.parse.quote(SCOPE) + "&state=forged")
            self.assertIn("doesn't match", page.text_content("#gMsg"))
            self.assertNotIn("access_token", page.url)
            self.assertIn("not set up", page.text_content("#chipGoogle"))
        finally:
            ctx.close()

    def test_client_id_from_shared_link(self):
        ctx, page = self.context(**PHONE)
        try:
            page.goto(self.base + "?gcid=" + CLIENT_ID)
            self.assertTrue(page.is_visible("#btnSignIn"))
            self.assertNotIn("gcid", page.url)
        finally:
            ctx.close()


if __name__ == "__main__":
    unittest.main()
