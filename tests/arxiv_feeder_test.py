"""Run with the academic collector dependencies and upstream aslite on PYTHONPATH."""
import importlib.util
import io
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from contextlib import chdir
from datetime import datetime, timezone
from unittest.mock import patch
from urllib.error import HTTPError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts/feeders"))
import alphaxiv

spec = importlib.util.spec_from_file_location("academic_feeder", Path(__file__).resolve().parents[1] / "scripts/feeders/arxiv-feeder.py")
feeder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(feeder)


class AcademicFeederTest(unittest.TestCase):
    def test_alpha_offline_hot_ranking_and_retries(self):
        now = datetime.now(timezone.utc).isoformat()
        xml = f"""<feed xmlns="http://www.w3.org/2005/Atom"><entry>
          <id>https://arxiv.org/abs/2601.00001v1</id><title>Chip architecture</title>
          <published>{now}</published><updated>{now}</updated><summary>Example abstract</summary>
          <author><name>Example</name></author><category term="cs.AR"/></entry></feed>""".encode()
        calls, pushes = [], []
        def post(req, timeout):
            self.assertEqual(req.full_url, alphaxiv.ENDPOINT)
            self.assertEqual(req.get_header("Authorization"), "Bearer fixture")
            payload = json.loads(req.data)
            name = payload.get("params", {}).get("name", payload["method"])
            calls.append(name)
            if name == "initialize":
                result = {"protocolVersion": alphaxiv.PROTOCOL}
            elif name == "notifications/initialized":
                return io.BytesIO()
            elif name == "get_hot_feed":
                ids = ["2601.00001v2", "2601.00001", "blog", "../invalid"]
                result = {"content":[{"type":"text","text":json.dumps({"papers":[{"universal_paper_id": x} for x in ids]})}]}
            else:
                self.assertEqual(name, "get_paper_code")
                result = {"content":[{"type":"text","text":"github_url: https://github.com/Example/Paper.git\nopenresearch_replications: none available"}]}
            frame = json.dumps({"jsonrpc":"2.0","id":payload["id"],"result":result})
            return io.BytesIO((frame if name=="initialize" else ": ping\n\nevent: message\ndata: "+frame+"\n\n").encode())

        def ingest(req, timeout):
            pushes.append(json.loads(req.data))
            return io.BytesIO(b'{"ok":false}' if len(pushes)==1 else b'{"ok":true}')
        env={"ALPHAXIV_ENABLED":"true","ALPHAXIV_API_KEY":"fixture","ALPHAXIV_CODE_ENABLED":"true","INGEST_TOKEN":"local"}
        with tempfile.TemporaryDirectory() as directory, chdir(directory), patch.dict(os.environ, env), \
            patch.object(alphaxiv,"build_opener") as opener, patch.object(feeder,"urlopen",side_effect=lambda *a,**k:io.BytesIO(xml)) as read, \
            patch.object(feeder.ingest_client,"open",ingest):
            opener.return_value.open.side_effect=post
            os.environ["ALPHAXIV_ENABLED"]="false"
            feeder.alpha_run()
            self.assertFalse(calls)
            os.environ["ALPHAXIV_ENABLED"]="true"
            with self.assertRaises(ValueError):
                feeder.alpha_run()
            feeder.alpha_run()
            feeder.alpha_run()
            self.assertEqual(calls.count("get_hot_feed"),3)
            self.assertEqual(read.call_count,2)
            self.assertEqual(len(pushes),2)
            self.assertEqual(len(pushes[1]["items"]),1)
            item = pushes[1]["items"][0]
            self.assertEqual(item["url"],"https://arxiv.org/abs/2601.00001")
            self.assertEqual(item["raw"]["alphaxiv"]["repository"],"example/paper")
            self.assertEqual(item["raw"]["arxiv"]["code"],[])
            self.assertEqual(item["raw"]["alphaxiv"]["rank"],1)

    def test_alpha_reentry_and_lookup_failure(self):
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.execute("CREATE TABLE alpha_seen(id TEXT PRIMARY KEY, rank INTEGER, code_status TEXT)")
        db.execute("INSERT INTO alpha_seen VALUES ('2601.00001',1,'found')")
        hot = {"papers":[{"universal_paper_id":"2601.00001"}]}
        receipts = []
        env = {"ALPHAXIV_ENABLED":"true","ALPHAXIV_API_KEY":"fixture","ALPHAXIV_CODE_ENABLED":"true"}
        with patch.dict(os.environ, env), patch.object(alphaxiv, "Client") as client:
            client.return_value.call.side_effect = [{"papers":[]}, hot, TimeoutError()]
            for _ in range(2):
                alphaxiv.collect(db, lambda ids: [{"_id":i} for i in ids], lambda rows, info: receipts.append(info))
        self.assertEqual(len(receipts), 1)
        self.assertEqual(receipts[0]["2601.00001"]["codeStatus"], "unavailable")
        self.assertIsNone(receipts[0]["2601.00001"]["repository"])

    def test_alpha_malformed_and_third_party(self):
        for payload in [b'{"id":2,"result":{}}',b'{"id":1,"result":{"isError":true}}',b'{"id":1,"error":{"code":-1}}']:
            with self.assertRaises(ValueError):
                alphaxiv.decode(payload,1)
        with self.assertRaises(ValueError):
            alphaxiv.code_repo({"github_url":"https://github.com.evil.test/example/paper"})
        self.assertIsNone(alphaxiv.code_repo("github_url: none available\nopenresearch_replications: https://github.com/community/code"))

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
