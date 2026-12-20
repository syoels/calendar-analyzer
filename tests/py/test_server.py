"""app.py — the tiny local web server that serves web/ on this computer."""
import http.client
import os
import unittest
import urllib.error
import urllib.request

from tests.py.helpers import ROOT, serve
import app


class Server(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server, cls.base = serve()
        cls.port = cls.server.server_address[1]

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def get(self, path, method="GET"):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        conn.request(method, path)
        r = conn.getresponse()
        body = r.read()
        conn.close()
        return r.status, r.msg, body   # r.msg: case-insensitive headers

    def test_serves_the_app(self):
        code, headers, body = self.get("/")
        self.assertEqual(code, 200)
        self.assertIn(b"Calendar Analyzer", body)
        self.assertTrue(headers["Content-Type"].startswith("text/html"))
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertEqual(headers["X-Content-Type-Options"], "nosniff")

    def test_module_scripts_get_a_javascript_type(self):
        # browsers refuse ES modules served as text/plain (a Windows registry quirk)
        for path in ("/app.js", "/engine/pipeline.js", "/dashboard.js", "/vendor/d3.v7.min.js"):
            with self.subTest(path=path):
                code, headers, _ = self.get(path)
                self.assertEqual(code, 200)
                self.assertTrue(headers["Content-Type"].startswith("text/javascript"), headers["Content-Type"])
        self.assertEqual(self.get("/manifest.webmanifest")[1]["Content-Type"], "application/manifest+json")
        self.assertEqual(self.get("/icons/icon.svg")[1]["Content-Type"], "image/svg+xml")
        self.assertTrue(self.get("/samples/sample_events.json")[1]["Content-Type"].startswith("application/json"))

    def test_only_the_web_folder_is_served(self):
        for path in ("/../app.py", "/%2e%2e/app.py", "/..%2fapp.py", "/../README.md", "/engine/../../app.py"):
            with self.subTest(path=path):
                code, _, body = self.get(path)
                self.assertNotEqual(code, 200)
                self.assertNotIn(b"def main", body)

    def test_no_folder_listings_and_no_posts(self):
        self.assertEqual(self.get("/engine/")[0], 404)
        self.assertEqual(self.get("/", method="POST")[0], 405)
        self.assertEqual(self.get("/nope.html")[0], 404)

    def test_binds_to_this_computer_only(self):
        self.assertEqual(self.server.server_address[0], "127.0.0.1")

    def test_every_page_asset_exists(self):
        import re
        with open(os.path.join(ROOT, "web", "index.html"), encoding="utf-8") as f:
            html = f.read()
        for ref in re.findall(r'(?:src|href)="([^"#:]+)"', html):
            with self.subTest(ref=ref):
                self.assertEqual(self.get("/" + ref)[0], 200)

    def test_privacy_and_terms_pages_for_google_verification(self):
        # Google's app verification needs a privacy policy on the app's own domain, linked from the homepage
        code, _, index = self.get("/")
        for page in ("privacy.html", "terms.html"):
            with self.subTest(page=page):
                self.assertIn(f'href="{page}"'.encode(), index, f"homepage must link {page}")
                code, headers, body = self.get("/" + page)
                self.assertEqual(code, 200)
                self.assertTrue(headers["Content-Type"].startswith("text/html"))
        _, _, privacy = self.get("/privacy.html")
        text = privacy.decode()
        for must in ("calendar.readonly", "Limited Use", "Google API Services User Data Policy", "never",
                     "your device", "AI provider", "delete"):
            self.assertIn(must, text, must)
        self.assertNotRegex(text, r"[\w.+-]+@[\w-]+\.(?!example)[a-z]{2,}", "no personal email address in tracked pages")


if __name__ == "__main__":
    unittest.main()
