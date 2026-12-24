"""Offline checks for the private WeKnora connector. No API token or host required."""
import concurrent.futures
import json
import unittest
from link import Inbox, allowed, search_payload, UNCLAIMED, dispatch


class ConnectorTest(unittest.TestCase):
    def test_scope(self):
        kb = "/api/v1/knowledge-bases/kb/"
        self.assertTrue(allowed("POST", kb + "hybrid-search"))
        self.assertTrue(allowed("GET", kb + "knowledge?source=manual&keyword=THK" + "a" * 32))
        self.assertTrue(allowed("POST", kb + "knowledge/manual"))
        self.assertTrue(allowed("PUT", "/api/v1/knowledge/manual/doc"))
        self.assertTrue(allowed("DELETE", "/api/v1/knowledge/doc"))
        for path in (kb + "hybrid-search?url=x", kb + "../hybrid-search",
                     "https://example.org/", "/v1/chat/completions", "/api/v1/models"):
            self.assertFalse(allowed("POST", path))
        self.assertFalse(allowed("GET", kb + "knowledge"))
        self.assertFalse(allowed("DELETE", kb + "knowledge/manual"))

    def test_minimal_response(self):
        hit = dict(id="chunk", knowledge_id="doc", knowledge_title="title", content="词"*750,
                   metadata="unnecessary"*5000)
        result = json.loads(search_payload(json.dumps({"success": True, "data": [hit]})))
        self.assertEqual(result["data"], [dict(id="chunk", knowledge_id="doc",
                                              knowledge_title="title", content="词"*600)])

    def test_caller_isolation(self):
        box = Inbox()
        box.take(0)
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            jobs = {n: pool.submit(box.submit, n, 3) for n in ("one", "two")}
            batch = [box.take(1), box.take(1)]
            self.assertEqual(box.take(0), {})
            for item in reversed(batch):
                self.assertTrue(box.finish(item["id"], item["payload"]))
                self.assertFalse(box.finish(item["id"], "duplicate"))
            for n, job in jobs.items():
                self.assertEqual(job.result(), n)

    def test_backup_only_when_safe(self):
        class MockInbox:
            def submit(self, doc, timeout):
                return self.reply
        inbox = MockInbox()
        write = dict(method="POST", path="/api/v1/knowledge-bases/k/knowledge/manual")
        read = dict(method="POST", path="/api/v1/knowledge-bases/k/hybrid-search")
        def standby(doc, timeout):
            return "standby"
        inbox.reply = UNCLAIMED
        self.assertEqual(dispatch(inbox, write, standby), "standby")
        inbox.reply = None  # claimed, no acknowledgement
        self.assertIsNone(dispatch(inbox, write, standby))
        self.assertEqual(dispatch(inbox, read, standby), "standby")
        inbox.reply = {"status": 403}
        self.assertEqual(dispatch(inbox, read, standby), inbox.reply)

    def test_no_replay_after_timeout(self):
        box = Inbox()
        box.take(0)
        self.assertIs(box.submit("expired", 0), UNCLAIMED)
        self.assertEqual(box.take(0), {})
        with concurrent.futures.ThreadPoolExecutor(1) as pool:
            job = pool.submit(box.submit, "delivered", 0.5)
            delivered = box.take(1)
            self.assertIsNone(job.result())
            self.assertFalse(box.finish(delivered["id"], "late"))
            self.assertEqual(box.take(0), {})


if __name__ == "__main__":
    unittest.main()
