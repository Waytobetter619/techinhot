"""Read-only alphaXiv MCP tools. Only arXiv metadata is authoritative for publication dates."""
import json
import logging
import os
import re
from datetime import datetime, timezone
from urllib.request import HTTPRedirectHandler, Request, build_opener

ENDPOINT = "https://api.alphaxiv.org/mcp/v1"
PROTOCOL = "2025-11-25"
MAX_BYTES = 2_000_000


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def decode(body, request_id):
    if len(body) > MAX_BYTES:
        raise ValueError("alphaXiv response too large")
    text = body.decode("utf-8-sig").strip().replace("\r\n", "\n")
    if text.startswith("{"):
        frames = [text]
    else:
        frames = ("\n".join(line[5:].lstrip(" ") for line in event.splitlines() if line.startswith("data:"))
                  for event in text.split("\n\n"))
    for frame in frames:
        if not frame or frame == "[DONE]":
            continue
        payload = json.loads(frame)
        if payload.get("id") != request_id:
            continue
        result = payload.get("result")
        if not isinstance(result, dict) or result.get("isError"):
            raise ValueError("alphaXiv request failed")
        return result
    raise ValueError("alphaXiv missing matching response")


class Client:
    def __init__(self, key):
        self.opener = build_opener(NoRedirect())
        self.headers = {"Authorization": "Bearer " + key, "Content-Type": "application/json",
                        "Accept": "application/json, text/event-stream"}
        self.counter = 0

    def request(self, method, params, notify=False):
        message = {"jsonrpc": "2.0", "method": method, "params": params}
        if not notify:
            self.counter += 1
            message["id"] = self.counter
        request = Request(ENDPOINT, data=json.dumps(message).encode(), headers=self.headers)
        with self.opener.open(request, timeout=18) as response:
            if not notify:
                return decode(response.read(MAX_BYTES + 1), self.counter)

    def initialize(self):
        result = self.request("initialize", {"protocolVersion": PROTOCOL, "capabilities": {},
                                             "clientInfo": {"name": "TechinHOT", "version": "1"}})
        version = result.get("protocolVersion")
        if version not in (PROTOCOL, "2025-06-18", "2025-03-26"):
            raise ValueError("unsupported protocol")
        self.headers["MCP-Protocol-Version"] = version
        self.request("notifications/initialized", {}, notify=True)

    def call(self, tool, **arguments):
        if tool not in ("get_hot_feed", "get_paper_code"):
            raise ValueError("tool not allowed")
        result = self.request("tools/call", {"name": tool, "arguments": arguments})
        if isinstance(result.get("structuredContent"), dict):
            return result["structuredContent"]
        text = "\n".join(c["text"] for c in result["content"] if c.get("type") == "text")
        if text.startswith("```"):
            text = "\n".join(text.splitlines()[1:-1])
        return json.loads(text) if text.lstrip().startswith("{") else text


def hot_ids(result, limit):
    if not isinstance(result, dict) or not isinstance(result.get("papers"), list):
        raise ValueError("invalid hot feed")
    ranks = {}
    for rank, row in enumerate(result["papers"][:limit], 1):
        value = row.get("universal_paper_id") if isinstance(row, dict) else None
        match = re.fullmatch(r"(\d{4}\.\d{4,5})(?:v\d+)?", value or "") if isinstance(value, str) else None
        if match:
            ranks.setdefault(match[1], rank)
    return ranks


def code_repo(result):
    # Community replications and dependency links are not necessarily the authors' repository.
    if isinstance(result, dict):
        value = result.get("github_url")
    else:
        field = re.search(r"(?im)^\s*[-*` ]*github_url[`* ]*:\s*([^\n]+)", str(result))
        if not field:
            raise ValueError("no github_url field")
        value = field[1]
    if not value or "none available" in str(value).lower():
        return None
    match = re.fullmatch(r"(?:\[.*?\]\()?<?https://github\.com/([a-z0-9][a-z0-9-]{0,38}/[a-z0-9_.-]{1,100})/?>?\)?",
                         str(value).strip(" `"), re.I)
    if not match:
        raise ValueError("invalid repository")
    repo = match[1].lower().removesuffix(".git")
    if repo.split("/")[1] in ("", ".", "..") or repo.split("/")[0] in ("orgs", "users", "topics", "settings", "search", "apps", "features", "marketplace", "collections", "sponsors", "login", "events", "about", "site", "enterprise", "explore"):
        raise ValueError("invalid repository")
    return repo


def collect(state, read_papers, deliver):
    if os.getenv("ALPHAXIV_ENABLED") != "true":
        return
    key = os.getenv("ALPHAXIV_API_KEY", "").strip()
    if not key:
        raise ValueError("ALPHAXIV_API_KEY missing")
    limit = int(os.getenv("ALPHAXIV_HOT_LIMIT", "20"))
    if not 1 <= limit <= 100:
        raise ValueError("invalid alphaXiv limit")
    client = Client(key)
    client.initialize()
    ranks = hot_ids(client.call("get_hot_feed", limit=limit), limit)
    observed = datetime.now(timezone.utc).isoformat()
    state.execute("CREATE TABLE IF NOT EXISTS alpha_seen(id TEXT PRIMARY KEY, rank INTEGER, code_status TEXT)")
    previous = {pid: (rank, status) for pid, rank, status in state.execute("SELECT id,rank,code_status FROM alpha_seen")}
    lookup = os.getenv("ALPHAXIV_CODE_ENABLED") == "true"
    needed = [pid for pid, rank in ranks.items() if pid not in previous or previous[pid][0] != rank
              or (lookup and previous[pid][1] in ("unchecked", "unavailable"))]
    # Remove only departed IDs from the ranking cache so re-entry at the same rank is observable.
    with state:
        state.executemany("DELETE FROM alpha_seen WHERE id=?", [(pid,) for pid in previous if pid not in ranks])
    if not needed:
        logging.info("alphaXiv 已匹配 %d 个编号，无变更", len(ranks))
        return
    ranked, info = [], {}
    for p in read_papers(needed):
        pid = p["_id"]
        if pid not in needed or pid in info:
            continue
        repo, status = None, "unchecked"
        if lookup:
            try:
                repo = code_repo(client.call("get_paper_code", url="https://arxiv.org/abs/" + pid))
                status = "found" if repo else "none"
            except Exception as exc:
                logging.warning("alphaXiv 代码关联未确认 %s %s", pid, type(exc).__name__)
                status = "unavailable"
        info[pid] = dict(id=pid, rank=ranks[pid], observedAt=observed, repository=repo, codeStatus=status)
        ranked.append(p)
    logging.info("alphaXiv 榜单有效编号 %d，变更 %d，arXiv 核实 %d", len(ranks), len(needed), len(ranked))
    if ranked:
        deliver(ranked, info)
