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


class WikiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from pathlib import Path
        import runpy
        cls.wiki = runpy.run_path(str(Path(__file__).with_name("wiki-chat.py")))

    def request(self):
        text = (
            "You are a knowledge extraction system. Analyze the following document\n"
            "<document><content>原文 SQLite</content></document>\n"
            "<previous_slugs>entity/sqlite</previous_slugs>\n"
            "Write ALL names, descriptions, and details in 中文**.\n"
            "If the <content> block is empty\n### Extraction Scope (Granularity: focused)\n"
            "### Slug Continuity Rules\n### Deduplication Rules\n{}")
        return dict(messages=[dict(role="user", content=text)], temperature=0.3,
                    max_completion_tokens=32768)

    def test_catalog_identity(self):
        from unittest.mock import Mock, patch
        conn = Mock()
        reply = conn.getresponse.return_value
        reply.status = 200
        reply.read.return_value = b'{"data":[{"id":"local"}]}'
        fn = self.wiki["available"]
        with patch.dict(fn.__globals__, connection=lambda: conn):
            self.assertTrue(fn("local", "test"))
            self.assertFalse(fn("local-2", "test"))
            reply.status = 401
            self.assertFalse(fn("local", "test"))
        self.assertEqual(conn.close.call_count, 3)

    def test_source_handles(self):
        body = self.request()
        body["messages"][0]["content"] = (
            "You are a precise citation system. Your job is to scan a batch of document chunks\n"
            "Write in Chinese**.\n<candidate_slugs> <candidate_slugs> <candidate_slugs> <chunks> <chunks>\n"
            "<candidate_slugs>entity/db</candidate_slugs>\n"
            '<chunks><c id="c000">资料</c></chunks>\n'
            "Now apply the instructions above to the chunks and output ONLY the JSON.")
        self.assertEqual(self.wiki["adapt_wiki"](body), "citations")
        self.assertEqual(json.loads(body["messages"][1]["content"]),
                         dict(chunks='<c id="c000">资料</c>', candidates="entity/db"))

    def test_preserve_evidence(self):
        body = self.request()
        self.assertEqual(self.wiki["adapt_wiki"](body), "extraction")
        self.assertEqual(json.loads(body["messages"][1]["content"]),
                         dict(document="原文 SQLite", previous_slugs="entity/sqlite"))
        self.assertIn("核心主题", body["messages"][0]["content"])

    def test_skip_unrelated_inputs(self):
        for patch in ({"stream": True}, {"tools": [{"type":"function"}]},
                      {"temperature": 0.8}, {"messages": [{"role":"user","content":"hello"}]}):
            body = {**self.request(), **patch}
            before = json.dumps(body)
            self.assertIsNone(self.wiki["adapt_wiki"](body))
            self.assertEqual(json.dumps(body), before)
        for addition in ("<wiki_extraction_business_instructions>{}", "<document>{}"):
            body = self.request()
            body["messages"][0]["content"] += addition
            self.assertIsNone(self.wiki["adapt_wiki"](body))

    def test_strict_stream(self):
        def events(model="local", reason="stop"):
            item = dict(model=model, choices=[dict(index=0, finish_reason=reason,
                                                   delta=dict(content="资料"))])
            return [b"data: " + json.dumps(item).encode(), b"data: [DONE]"]
        assemble = self.wiki["assemble"]
        self.assertEqual(assemble(events(), "local")["choices"][0]["message"]["content"], "资料")
        for batch in (events("other"), events(reason="length"), events()[:-1], [b"data: [DONE]"]):
            with self.assertRaises(ValueError):
                assemble(batch, "local")

    def test_structured_text(self):
        doc = dict(entities=[dict(details=["事实一", "事实二"], aliases="别称")], concepts=[])
        msg = dict(content=json.dumps(doc))
        self.wiki["normalize_extract"](dict(choices=[dict(message=msg)]))
        row = json.loads(msg["content"])["entities"][0]
        self.assertEqual(row["details"], "事实一 事实二")
        self.assertEqual(row["aliases"], ["别称"])


if __name__ == "__main__":
    unittest.main()
