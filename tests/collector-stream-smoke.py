"""Exercise the optional broker and HTTP consumer against an isolated local ingest receiver."""
import http.server
import json
import os
import secrets
import subprocess
import threading
import time
from pathlib import Path

received = threading.Event()
token = secrets.token_hex(20)
batch = {"sourceId": "miniflux-17", "items": [{"title": "stream smoke", "url": "https://example.org/news"}]}


class Ingest(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        if self.path != "/api/ingest/items" or self.headers.get("Authorization") != "Bearer " + token:
            self.send_error(403)
            return
        data = self.rfile.read(int(self.headers["Content-Length"]))
        if json.loads(data) != batch:
            self.send_error(400)
            return
        self.send_response(200)
        self.end_headers()
        received.set()


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[1]
    server = http.server.ThreadingHTTPServer(("0.0.0.0", 0), Ingest)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    env = dict(os.environ, TECHINHOT_API_URL=f"http://host.docker.internal:{server.server_port}", INGEST_TOKEN=token)
    command = ["docker", "compose", "-p", "techinhot-stream-test", "-f", str(root / "deploy/collectors/docker-compose.yml"), "--profile", "stream"]

    def compose(*args, **kwargs):
        return subprocess.run(command + list(args), env=env, check=True, **kwargs)

    try:
        compose("up", "-d", "redpanda", "stream-ingest")
        compose("exec", "-T", "redpanda", "rpk", "topic", "produce", "techinhot.ingest", "-X", "brokers=localhost:9092",
                input=json.dumps(batch) + "\n", text=True, timeout=60)
        if not received.wait(90):
            compose("logs", "--tail=20", "stream-ingest")
            raise RuntimeError("consumer did not deliver the broker record")
    finally:
        compose("down", "-v")
        server.shutdown()
