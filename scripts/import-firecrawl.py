"""Offline import of authorized credentials. No network calls, no secret output."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import sys
import tempfile


def check(value):
    if not isinstance(value, str) or not re.fullmatch(r"fc-[a-zA-Z0-9_-]{32}", value.strip()):
        raise ValueError("invalid key")
    return value.strip()


def read_keys(workbook):
    from openpyxl import load_workbook
    book = load_workbook(workbook, read_only=True, data_only=False, keep_links=False)
    result = []
    try:
        for sheet in book:
            if sheet.sheet_state != "visible":
                continue
            rows = sheet.iter_rows(values_only=True)
            header = next(rows, ())
            columns = [i for i, name in enumerate(header)
                       if str(name).strip().lower() in ("key_name", "api key")]
            if not columns:
                continue
            if len(columns) != 1:
                raise ValueError("ambiguous sheet")
            for row in rows:
                value = row[columns[0]]
                if value is not None and str(value).strip():
                    result.append(check(value))
    finally:
        book.close()
    if not result:
        raise ValueError("no credentials")
    return result


def write_private(path, data):
    fd, tmp = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "w") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(tmp, path)
    finally:
        Path(tmp).unlink(missing_ok=True)


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbook", type=Path)
    parser.add_argument("--store", type=Path, required=True)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    incoming = read_keys(args.workbook)
    directory = args.store.resolve()
    if any((d / ".git").exists() for d in [directory, *directory.parents]):
        raise ValueError("store must be outside Git")
    if args.check:
        print(json.dumps(dict(rows=len(incoming), unique=len(set(incoming)))))
        return
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if directory.stat().st_uid != os.getuid() or directory.stat().st_mode & 0o077:
        raise ValueError("private directory required")
    with (directory / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        path = directory / "registry.json"
        old = json.loads(path.read_text()) if path.exists() else []
        keys = list(dict.fromkeys([check(k) for k in old] + incoming))
        if old != keys:
            write_private(path, json.dumps(keys))
        print(json.dumps(dict(rows=len(incoming), unique=len(set(incoming)),
                              added=len(keys)-len(old), total=len(keys))))


if __name__ == "__main__":
    os.umask(0o077)
    try:
        run()
    except Exception:
        sys.exit("Import failed. Check XLSX headers, key format and private directory permissions.")
