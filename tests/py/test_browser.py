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
        out.append({"id": e["event_id"], "summary": e["title"], "status": e["status"], "location": e["location"],
                    "hangoutLink": e["hangout_link"], "start": {"dateTime": e["start"]}, "end": {"dateTime": e["end"]},
                    "attendees": [{"email": a["email"], "displayName": a["name"], "self": a["self"],
                                   "responseStatus": a["response"]} for a in e["attendees"]]})
    return out


def fake_ai_text(user):
    blocks = re.split(r"--- EVENT (\d+) ---", user)
    if len(blocks) > 1:
        return json.dumps([{"index": int(i), "purpose": f"Fake purpose {i}", "confidence": "high"} for i in blocks[1::2]])
    if user.startswith("Organization:"):
        return json.dumps({"summary": "A fictional organization", "size": "unknown"})
    if "statistical summary" in user:
        return "## Fake AI notes\n- something worth attention"
    return "ok"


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

    def context(self, **kw):
        ctx = self.browser.new_context(accept_downloads=True, **kw)
        self.ai_requests, self.google_requests, self.errors = [], [], []

        def auth(route):
            q = urllib.parse.parse_qs(urllib.parse.urlparse(route.request.url).query)
            self.google_requests.append(("auth", q))
            frag = urllib.parse.urlencode({"access_token": "fake-token", "expires_in": "3600", "token_type": "Bearer",
                                           "scope": SCOPE, "state": q["state"][0]})
            route.fulfill(status=302, headers={"Location": q["redirect_uri"][0] + "#" + frag})

        def calendar(route):
            url = route.request.url
            self.google_requests.append(("api", url, route.request.headers.get("authorization")))
            if url.endswith("/users/me/calendarList"):
                body = {"items": [{"id": "work@example", "summary": "Work", "primary": True}, {"id": "other", "summary": "Other"}]}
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
            text = fake_ai_text(body["messages"][0]["content"])
            route.fulfill(status=200, content_type="application/json", headers=cors,
                          body=json.dumps({"content": [{"type": "text", "text": text}]}))

        ctx.route("https://accounts.google.com/o/oauth2/v2/auth**", auth)
        ctx.route("https://www.googleapis.com/calendar/v3/**", calendar)
        ctx.route("https://api.anthropic.com/**", anthropic)
        # nothing else may leave the device
        ctx.route(re.compile(r"^https?://(?!127\.0\.0\.1|localhost|accounts\.google\.com|www\.googleapis\.com|api\.anthropic\.com).*"),
                  lambda route: (self.errors.append("unexpected request " + route.request.url), route.abort()))
        page = ctx.new_page()
        page.on("pageerror", lambda e: self.errors.append(str(e)))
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
            page.fill("#aiKey", "sk-test-key")
            page.click("#btnModels")
            page.wait_for_selector("#aiModelPick:not([hidden])")
            page.select_option("#aiModelPick", "fake-model-a")
            self.assertEqual(page.input_value("#aiModel"), "fake-model-a")
            page.click("#btnConnect")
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

            # 5. Export a single-file dashboard
            with page.expect_download() as dl:
                page.click("text=Save dashboard file")
            path = dl.value.path()
            self.assertTrue(dl.value.suggested_filename.endswith("-dashboard.html"))
            with open(path, encoding="utf-8") as f:
                exported = f.read()
            self.assertIn("CalendarDashboard.mount", exported)
            self.assertNotIn("sk-test-key", exported)
            self.assertNotIn("fake-token", exported)

            # 6. Back home: the analysis is saved on the device, and survives a reload
            page.click("#btnBack")
            page.reload()
            page.wait_for_selector("#past .past")
            self.assertIn("Work", page.text_content("#past"))
            self.assertEqual(self.errors, [])
        finally:
            ctx.close()

    def test_exported_dashboard_works_offline_from_disk(self):
        ctx, page = self.context(**PHONE)
        try:
            page.goto(self.base)
            page.click("text=Try it with fictional sample data")
            page.wait_for_selector(".cd .cd-kpi", timeout=30000)
            with page.expect_download() as dl:
                page.click("text=Save dashboard file")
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
            self.assertEqual(self.errors, [])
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
