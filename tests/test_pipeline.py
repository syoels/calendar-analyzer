"""Offline tests: python -m unittest   (no Google account, no AI key, no network)."""
import csv
import json
import os
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from lib import heuristics, pipeline
from lib.ai_client import AIClient, AIError, parse_json_reply
from lib.config import load_config

SAMPLE = os.path.join(ROOT, "samples", "sample_events.json")
SAMPLE_CFG = os.path.join(ROOT, "samples", "sample_config.json")


def events():
    with open(SAMPLE, encoding="utf-8") as f:
        return json.load(f)["events"]


class Rules(unittest.TestCase):
    def setUp(self):
        self.cfg = load_config(ROOT, SAMPLE_CFG)
        self.rows = heuristics.analyze_events(events(), self.cfg)

    def test_org_from_domain(self):
        orgs = {r["organization"] for r in self.rows if r["org_source"] == "domain"}
        self.assertIn("Northwind", orgs)
        self.assertIn("Silverline Labs", orgs)

    def test_internal_and_solo(self):
        sync = [r for r in self.rows if r["title"] == "Weekly sync"]
        self.assertTrue(sync and all(r["is_internal"] and r["category"] == "Internal" for r in sync))
        focus = [r for r in self.rows if r["title"] == "Focus time"]
        self.assertTrue(focus and all(r["category"] == "Solo" for r in focus))

    def test_prep_blocks(self):
        prep = [r for r in self.rows if r["is_prep_block"]]
        self.assertTrue(prep)
        self.assertTrue(all(not r["personas"] and len(r["title"].split()) <= 2 for r in prep))

    def test_personal_email_is_individual(self):
        pat = [r for r in self.rows if r["title"] == "Coffee with Pat"][0]
        self.assertEqual(pat["organization"], "Individual")

    def test_categories_from_config(self):
        cats = {r["category"] for r in self.rows}
        self.assertTrue({"Clients", "Partners", "Suppliers"} <= cats)

    def test_domain_to_name(self):
        cfg = load_config(ROOT, SAMPLE_CFG)
        self.assertEqual(heuristics.domain_to_name("mail.acme-labs.co.uk", cfg), "Acme Labs")


class Pipeline(unittest.TestCase):
    def test_full_run_without_ai(self):
        with tempfile.TemporaryDirectory() as out:
            meta = pipeline.run(events(), load_config(ROOT, SAMPLE_CFG), out)
            self.assertIsNone(meta["ai"])
            self.assertEqual(len(meta["visualizations"]), 4)
            with open(os.path.join(out, "meetings.csv"), encoding="utf-8") as f:
                rows = list(csv.DictReader(f))
            self.assertGreater(len(rows), 50)
            with open(os.path.join(out, "vis", "1-relationship-timeline", "index.html"), encoding="utf-8") as f:
                html = f.read()
            self.assertNotIn("@@", html)
            self.assertIn("const FALLBACK_CSV", html)


class AI(unittest.TestCase):
    def test_requires_token_and_model(self):
        with self.assertRaises(AIError):
            AIClient("anthropic", "some-model", "")
        with self.assertRaises(AIError):
            AIClient("openai", "", "key")
        with self.assertRaises(AIError):
            AIClient("openai-compatible", "m", "")  # needs base url

    def test_from_env_off_by_default(self):
        old = os.environ.pop("AI_PROVIDER", None)
        try:
            self.assertIsNone(AIClient.from_env())
        finally:
            if old is not None:
                os.environ["AI_PROVIDER"] = old

    def test_parse_json_reply(self):
        self.assertEqual(parse_json_reply('```json\n[{"a":1}]\n```'), [{"a": 1}])
        self.assertEqual(parse_json_reply('Sure! {"a": 2} hope that helps'), {"a": 2})


if __name__ == "__main__":
    unittest.main()
