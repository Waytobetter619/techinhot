"""Merge a private JSON import on the edge. Does not access the provider."""
from pathlib import Path
import json
import os
import re
import sys
import tempfile
import fcntl


def read(path):
    keys = json.loads(path.read_bytes())
    if not isinstance(keys, list) or not keys or not all(
            isinstance(k, str) and re.fullmatch(r"fc-[a-zA-Z0-9_-]{32}", k) for k in keys):
        raise ValueError()
    return keys


def main(root):
    if root.stat().st_mode & 0o077 or root.stat().st_uid != os.getuid():
        raise ValueError()
    batch = root / "incoming"
    path = root / "runtime" / "registry.json"
    with (root / "install.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        old = read(path) if path.exists() else []
        keys = list(dict.fromkeys(old + read(batch)))
        if old != keys:
            fd, tmp = tempfile.mkstemp(dir=root)
            try:
                with os.fdopen(fd, "w") as out:
                    json.dump(keys, out)
                    out.flush()
                    os.fsync(out.fileno())
                    os.fchmod(out.fileno(), 0o400)
                    os.fchown(out.fileno(), (root / "runtime").stat().st_uid, -1)
                os.replace(tmp, path)
            finally:
                if os.path.exists(tmp):
                    os.unlink(tmp)
        if read(path) != keys:
            raise ValueError()
        batch.unlink()
        print(json.dumps({"added":len(keys)-len(old),"total":len(keys)}))


if __name__ == "__main__":
    os.umask(0o077)
    try:
        main(Path(sys.argv[1]))
    except Exception:
        sys.exit("Firecrawl import failed. Check staging directory, registry and permissions.")
