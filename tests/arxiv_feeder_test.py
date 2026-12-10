"""Run with the academic collector dependencies and upstream aslite on PYTHONPATH."""
import importlib.util
import io
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from contextlib import chdir
from datetime import datetime, timezone
from unittest.mock import patch
from urllib.error import HTTPError

spec = importlib.util.spec_from_file_location("academic_feeder", Path(__file__).resolve().parents[1] / "scripts/feeders/arxiv-feeder.py")
feeder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(feeder)


class AcademicFeederTest(unittest.TestCase):
    def test_svm_uses_both_classes(self):
        examples = [{"text": "chip architecture accelerator", "relevant": True},
                    {"text": "ocean tide salinity", "relevant": False}]
        papers = [{"_id": str(i), "title": row["text"], "summary": ""} for i, row in enumerate(examples)]
        with patch.dict(os.environ, {"ARXIV_TRAINING_JSON": json.dumps(examples)}):
            self.assertEqual([p["_id"] for _, p, _, _ in feeder.shortlist(papers, "ocean", 2)], ["0"])
        with patch.dict(os.environ, {"ARXIV_TRAINING_JSON": json.dumps(examples[:1])}):
            with self.assertRaisesRegex(ValueError, "positive and negative"):
                feeder.shortlist(papers, "chip", 2)

    def test_parse_rank_delivery_and_retry(self):
        now = datetime.now(timezone.utc).isoformat()
        xml = f"""<feed xmlns="http://www.w3.org/2005/Atom"><entry>
          <id>https://arxiv.org/abs/2601.00001v1</id><title>Chip architecture</title>
          <published>{now}</published><updated>{now}</updated><summary>OpenAI chip architecture https://github.com/test/paper</summary>
          <author><name>Example</name></author><category term="cs.AR"/></entry></feed>""".encode()
        pushed = []
        def request(target, timeout):
            if isinstance(target, str):
                return io.BytesIO(xml)
            pushed.append(json.loads(target.data))
            if len(pushed) == 1:
                raise HTTPError(target.full_url, 503, "fixture", {}, None)
            return io.BytesIO(b'{"ok":true,"created":1}')

        env = {"TECHINHOT_API_URL": "http://localhost:3001", "INGEST_TOKEN": "", "ARXIV_SEED_QUERIES": "chip architecture"}
        with tempfile.TemporaryDirectory() as directory, chdir(directory), patch.dict(os.environ, env), patch.object(feeder, "urlopen", request), patch.object(feeder.ingest_client, "open", request):
            feeder.run()
            with sqlite3.connect("data/arxiv-deliveries.db") as state:
                self.assertEqual(state.execute("SELECT count(*) FROM delivered").fetchone()[0], 0)
            os.environ["INGEST_TOKEN"] = "test-fixture"
            with self.assertRaises(HTTPError):
                feeder.run()
            feeder.run()
            feeder.run()
            self.assertEqual(len(pushed), 2)
            self.assertEqual(pushed[0], pushed[1])
            self.assertEqual(pushed[0]["sourceId"], "arxiv-sanity")
            item = pushed[0]["items"][0]
            self.assertEqual(item["author"], "Example")
            self.assertIn("https://github.com/test/paper", item["raw"]["arxiv"]["code"])
            self.assertEqual(item["raw"]["arxiv"]["categories"], ["cs.AR"])


if __name__ == "__main__":
    unittest.main()
