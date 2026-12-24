"""TechinHOT's outbound-only WeKnora connector. No arbitrary destination or URL."""
import hmac
import http.client
import json
import os
import re
import secrets
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

API = "/api/v1/"
CHANNEL = "/internal/techinhot/knowledge"
RULES = {
    "GET": r"knowledge-bases/[\w-]+/knowledge\?source=manual&keyword=THK[a-f0-9]{32}",
    "POST": r"knowledge-bases/[\w-]+/(hybrid-search|knowledge/manual)",
    "PUT": r"knowledge/manual/[\w-]+",
    "DELETE": r"knowledge/[\w-]+",
}


def allowed(method, path):
    return method in RULES and re.fullmatch(API + RULES[method], path, re.ASCII) is not None


UNCLAIMED = object()


def local_backup(doc, timeout):
    # Optional pre-existing WeKnora loopback listener, never a caller-provided URL.
    conn = http.client.HTTPConnection("127.0.0.1", 18780, timeout=timeout)
    try:
        conn.request(doc["method"], doc["path"], body=doc["body"].encode(),
                     headers={"X-API-Key": doc["key"], "Content-Type": "application/json"})
        reply = conn.getresponse()
        text = reply.read(2000001)
        if len(text) <= 2000000 and not 300 <= reply.status < 400:
            return dict(status=reply.status, text=text.decode())
    except (OSError, ValueError, http.client.HTTPException):
        pass
    finally:
        conn.close()
    return None


def dispatch(inbox, doc, backup=None):
    search = doc["path"].endswith("/hybrid-search")
    safe = search or doc["method"] == "GET"
    timeout = (8 if search else 5) if backup and safe else (18 if search else 10)
    reply = inbox.submit(doc, timeout)
    if reply is UNCLAIMED or (safe and not reply):
        if backup:
            print("using standby knowledge transport", flush=True)
            return backup(doc, (15 if search else 9) if reply is UNCLAIMED else (8 if search else 5))
        return None
    return reply


class Inbox:
    """Only live, waiting callers may receive a reply. Never replay an ambiguous write."""
    def __init__(self):
        self.lock = threading.Condition()
        self.pending = {}
        self.last_poll = 0.0

    def submit(self, payload, timeout):
        key = secrets.token_hex(20)
        item = {"id": key, "payload": payload}
        with self.lock:
            if time.monotonic() - self.last_poll > 10 or len(self.pending) >= 24:
                return UNCLAIMED
            self.pending[key] = item
            self.lock.notify_all()
            try:
                start = time.monotonic()
                if not self.lock.wait_for(lambda: "payload" not in item, min(2, timeout)):
                    return UNCLAIMED
                self.lock.wait_for(lambda: "reply" in item, max(0, timeout - time.monotonic() + start))
                return item.get("reply")
            finally:
                del self.pending[key]

    def take(self, seconds):
        with self.lock:
            self.last_poll = time.monotonic()
            def next_item():
                return next((i for i in self.pending.values() if "payload" in i), None)
            item = self.lock.wait_for(next_item, seconds)
            if not item:
                return {}
            payload = item.pop("payload")
            self.lock.notify_all()
            return {"id": item["id"], "payload": payload}

    def finish(self, key, reply):
        with self.lock:
            item = self.pending.get(key)
            if item and "payload" not in item and "reply" not in item:
                item["reply"] = reply
                self.lock.notify_all()
                return True
            return False


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass  # request paths and headers are private

    def send_result(self, code, data):
        body = data.encode() if isinstance(data, str) else json.dumps(data, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def handle_call(self):
        self.connection.settimeout(30)
        size = int(self.headers.get("Content-Length", 0))
        if self.headers.get("Transfer-Encoding") or not 0 <= size <= 4000000:
            self.close_connection = True
            return self.send_result(413, {})
        if self.server.server_port == 18881:
            token = self.headers.get("Authorization", "")
            if self.command != "POST" or not hmac.compare_digest(token, self.server.auth):
                self.close_connection = True
                return self.send_result(403, {})
            msg = json.loads(self.rfile.read(size))
            if self.path == CHANNEL + "/next":
                return self.send_result(200, self.server.inbox.take(4 + secrets.randbelow(3)))
            if self.path == CHANNEL + "/finish" and 200 <= msg["status"] <= 599:
                if not isinstance(msg["text"], str) or len(msg["text"].encode()) > 2000000:
                    return self.send_result(413, {})
                ok = self.server.inbox.finish(msg["id"], msg)
                return self.send_result(200 if ok else 410, {})
            return self.send_result(404, {})
        self.close_connection = True
        key = self.headers.get("X-API-Key")
        if not key or not allowed(self.command, self.path):
            return self.send_result(403, {})
        doc = dict(method=self.command, path=self.path, key=key, body=self.rfile.read(size).decode())
        reply = dispatch(self.server.inbox, doc, self.server.backup)
        if not reply:
            return self.send_result(503, {})
        return self.send_result(reply["status"], reply["text"])

    def do_POST(self):
        try:
            self.handle_call()
        except (OSError, ValueError, TypeError, KeyError):
            self.close_connection = True
            try:
                self.send_result(400, {})
            except OSError:
                pass

    do_GET = do_DELETE = do_PUT = do_POST


def serve(auth):
    inbox = Inbox()
    servers = [ThreadingHTTPServer(("127.0.0.1", port), Handler) for port in (18880, 18881)]
    for server in servers:
        server.auth, server.inbox = auth, inbox
        server.backup = local_backup if os.getenv("TECHIN_LINK_STANDBY") == "1" else None
    threading.Thread(target=servers[0].serve_forever, daemon=True).start()
    servers[1].serve_forever()


def search_payload(raw):
    # WeKnora can return full parent documents, embedding metadata and repeats.
    # The worker only consumes these fields and the first 600 excerpt characters.
    parsed = json.loads(raw)
    if parsed.get("success") is not True or not isinstance(parsed.get("data"), list):
        return raw
    keys = ("knowledge_title", "knowledge_id", "id", "chunk_index")
    rows = []
    for row in parsed["data"][:60]:
        item = {k: row[k] for k in keys if k in row}
        item["content"] = row["content"][:600]
        rows.append(item)
    return json.dumps(dict(success=True, data=rows), ensure_ascii=False, separators=(",", ":"))


def consume(auth, origin):
    import requests
    cloud = requests.Session()
    cloud.trust_env = False
    cloud.headers.update(Authorization=auth)
    local = requests.Session()
    local.trust_env = False
    delay = 1
    while True:
        try:
            phase = "poll"
            r = cloud.post(origin + CHANNEL + "/next", json={}, timeout=(5, 26), allow_redirects=False)
            if r.status_code != 200:
                raise ValueError()
            data = r.json()
            delay = 1
            if not data:
                continue
            body = data["payload"]
            method, path = body["method"], body["path"]
            if not allowed(method, path):
                raise ValueError()
            result = dict(id=data["id"], status=502, text="{}")
            started = time.monotonic()
            try:
                response = local.request(method, "http://127.0.0.1:18780" + path,
                    headers={"X-API-Key": body["key"], "Content-Type": "application/json"},
                    data=body["body"].encode(), timeout=(2, 15), allow_redirects=False)
                if len(response.content) <= 2000000 and not 300 <= response.status_code < 400:
                    text = response.content.decode()
                    if response.status_code == 200 and path.endswith("/hybrid-search"):
                        text = search_payload(text)
                    result.update(status=response.status_code, text=text)
            except (requests.RequestException, ValueError, TypeError, KeyError, AttributeError):
                pass
            # Retry delivery of the same response only. Re-running a manual write
            # after losing its acknowledgement could create duplicate documents.
            phase = "finish"
            wire = json.dumps(result, ensure_ascii=False).encode()
            for attempt in range(2):
                try:
                    done = cloud.post(origin + CHANNEL + "/finish", data=wire,
                        headers={"Content-Type": "application/json"}, timeout=(2, 4), allow_redirects=False)
                    if done.status_code in (200, 410):
                        break
                    print("reply rejected", done.status_code, flush=True)
                except requests.RequestException as error:
                    print("reply error", type(error).__name__, flush=True)
            elapsed = time.monotonic() - started
            if elapsed > 3 or result["status"] >= 500:
                print("knowledge delivery", result["status"], len(wire), round(elapsed, 2), flush=True)
        except (requests.RequestException, ValueError, KeyError, TypeError) as error:
            print(phase, type(error).__name__, flush=True)
            time.sleep(delay)
            delay = min(20, delay * 2)


if __name__ == "__main__":
    secret = os.environ["TECHIN_LINK_TOKEN"]
    if not re.fullmatch("[a-f0-9]{64}", secret):
        sys.exit(2)
    auth = "Bearer " + secret
    if sys.argv[1:] == ["serve"]:
        serve(auth)
    elif sys.argv[1:] == ["consume"]:
        origin = os.environ["TECHIN_ORIGIN"]
        if not re.fullmatch(r"https://[a-z0-9.-]+", origin):
            sys.exit(2)
        for _ in range(3):
            threading.Thread(target=consume, args=(auth, origin), daemon=True).start()
        consume(auth, origin)
    else:
        sys.exit(2)
