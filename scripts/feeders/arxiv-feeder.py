"""Collect arXiv papers with arxiv-sanity-lite and forward a locally ranked shortlist."""
import argparse
import json
import logging
import os
import re
import sqlite3
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener, urlopen

from aslite.arxiv import parse_response
from aslite.db import get_metas_db, get_papers_db
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.svm import LinearSVC

CODE = re.compile(r"https?://(?:www\.)?(?:github\.com|huggingface\.co)/[\w.-]+/[\w.-]+", re.I)
LAB = re.compile(r"\b(?:OpenAI|DeepMind|NVIDIA|DeepSeek|Stanford|Tsinghua|MIT|Microsoft Research|Meta AI)\b", re.I)


class IngestRedirectPolicy(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


ingest_client = build_opener(IngestRedirectPolicy())


def sync_papers(cutoff, categories):
    query = categories.replace("+", " ")
    offset = 0
    with get_papers_db(flag="c") as papers, get_metas_db(flag="c") as metas:
        while True:
            args = urlencode(dict(search_query=query, start=offset, max_results=100,
                                  sortBy="lastUpdatedDate", sortOrder="descending"))
            with urlopen("https://export.arxiv.org/api/query?" + args, timeout=30) as response:
                batch = parse_response(response.read())
            for paper in batch:
                if paper["_time"] >= cutoff:
                    papers[paper["_id"]] = paper
                    metas[paper["_id"]] = {"_time": paper["_time"]}
            if len(batch) < 100 or batch[-1]["_time"] < cutoff:
                return
            offset += len(batch)
            time.sleep(3)


def shortlist(papers, seeds, limit):
    if not papers:
        return []
    texts = [p["title"] + " " + p["summary"] for p in papers]
    matrix = TfidfVectorizer(stop_words="english", ngram_range=(1, 2)).fit_transform(texts + [seeds])
    similarities = (matrix[:-1] @ matrix[-1].T).toarray().ravel()
    training = json.loads(os.getenv("ARXIV_TRAINING_JSON", "[]"))
    if training:
        if not isinstance(training, list) or not all(isinstance(row, dict) and isinstance(row.get("text"), str)
                and row["text"].strip() and type(row.get("relevant")) is bool for row in training):
            raise ValueError("ARXIV_TRAINING_JSON requires text and boolean relevant labels")
        labels = [row["relevant"] for row in training]
        if len(set(labels)) != 2:
            raise ValueError("arXiv training needs both positive and negative examples")
        vectorizer = TfidfVectorizer(stop_words="english", ngram_range=(1, 2))
        features = vectorizer.fit_transform([row["text"] for row in training])
        classifier = LinearSVC(class_weight="balanced", random_state=0).fit(features, labels)
        similarities = classifier.decision_function(vectorizer.transform(texts))
    ranked = []
    for p, text, similarity in zip(papers, texts, similarities):
        code = CODE.findall(text)
        labs = LAB.findall(text + " " + " ".join(a.get("arxiv_affiliation", "") for a in p.get("authors", [])))
        score = float(similarity) + 0.18 * bool(code) + 0.12 * bool(labs)
        if score > 0:
            ranked.append((score, p, code, labs))
    return sorted(ranked, key=lambda item: (-item[0], item[1]["_id"]))[:limit]


def deliver(ranked, state, api, token, alpha=None):
    items, ids = [], []
    for score, p, code, labs in ranked:
        pid = p["_id"]
        if not alpha and state.execute("SELECT 1 FROM delivered WHERE id=?", (pid,)).fetchone():
            continue
        ids.append(pid)
        items.append(dict(title=" ".join(p["title"].split()), url="https://arxiv.org/abs/" + pid,
                          author=", ".join(a.get("name", "") for a in p.get("authors", [])),
                          publishedAt=p["published"], content=p["summary"],
                          raw={"arxiv": dict(id=pid, version=p["_version"], updated=p["updated"],
                                             pdf="https://arxiv.org/pdf/" + pid, score=round(score, 5),
                                             categories=[t["term"] for t in p.get("tags", [])],
                                             authors=p.get("authors", []), code=code, labs=labs)}))
        if alpha:
            items[-1]["raw"]["alphaxiv"] = alpha[pid]
            items[-1]["raw"]["arxiv"].pop("score")
    if not items or not token:
        logging.info("待推论文 %d；%s", len(items), "已配置推送" if token else "预览模式")
        return
    for start in range(0, len(items), 50):
        payload = dict(sourceId="arxiv-sanity", sourceName="arXiv 学术雷达", items=items[start:start+50])
        request = Request(api.rstrip("/") + "/api/ingest/items", data=json.dumps(payload).encode(),
                          headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"})
        with ingest_client.open(request, timeout=30) as response:
            if json.load(response).get("ok") is not True:
                raise ValueError("TechinHOT 未确认接收")
        with state:
            if alpha:
                state.executemany("INSERT OR REPLACE INTO alpha_seen(id,rank,code_status) VALUES (?,?,?)",
                                  [(i, alpha[i]["rank"], alpha[i]["codeStatus"]) for i in ids[start:start+50]])
            state.executemany("INSERT OR IGNORE INTO delivered(id) VALUES (?)", [(i,) for i in ids[start:start+50]])


def alpha_run():
    import alphaxiv

    def resolve(ids):
        args = urlencode({"id_list": ",".join(ids), "max_results": len(ids)})
        with urlopen("https://export.arxiv.org/api/query?" + args, timeout=30) as response:
            return parse_response(response.read())

    def forward(papers, info):
        rows = []
        for p in papers:
            text = p["title"] + " " + p["summary"]
            rows.append((0, p, CODE.findall(text), LAB.findall(text)))
        deliver(rows, state, os.getenv("TECHINHOT_API_URL", "http://localhost:3001"),
                os.getenv("INGEST_TOKEN", ""), info)

    Path("data").mkdir(exist_ok=True)
    state = sqlite3.connect("data/arxiv-deliveries.db")
    try:
        state.execute("CREATE TABLE IF NOT EXISTS delivered(id TEXT PRIMARY KEY)")
        alphaxiv.collect(state, resolve, forward)
    finally:
        state.close()


def run():
    cutoff = (datetime.now(timezone.utc) - timedelta(hours=int(os.getenv("ARXIV_LOOKBACK_HOURS", "48")))).timestamp()
    Path("data").mkdir(exist_ok=True)
    sync_papers(cutoff, os.getenv("ARXIV_CATEGORIES", "cat:cs.AI OR cat:cs.CL OR cat:cs.LG OR cat:cs.AR"))
    with get_metas_db() as metas, get_papers_db() as papers:
        recent = [papers[pid] for pid, m in metas.items() if m["_time"] >= cutoff]
    seeds = os.getenv("ARXIV_SEED_QUERIES", "large language model,chip architecture,sparse attention,embodied AI")
    limit = int(os.getenv("ARXIV_TOP_K", "15"))
    if limit < 1:
        raise ValueError("ARXIV_TOP_K must be positive")
    ranked = shortlist(recent, seeds, limit)
    state = sqlite3.connect("data/arxiv-deliveries.db")
    try:
        state.execute("CREATE TABLE IF NOT EXISTS delivered(id TEXT PRIMARY KEY)")
        deliver(ranked, state, os.getenv("TECHINHOT_API_URL", "http://localhost:3001"), os.getenv("INGEST_TOKEN", ""))
    finally:
        state.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--once", action="store_true")
    once = parser.parse_args().once
    logging.basicConfig(level=logging.INFO)
    while True:
        try:
            run()
        except Exception:
            if once:
                raise
            logging.exception("本轮采集失败")
        if os.getenv("ALPHAXIV_ENABLED") == "true":
            try:
                time.sleep(3)  # Space requests to the arXiv export API.
                alpha_run()
            except Exception as exc:
                logging.error("alphaXiv 本轮失败，未确认记录保留下次重试 (%s)", type(exc).__name__)
                if once:
                    raise SystemExit(1)
        if once:
            break
        time.sleep(max(60, int(os.getenv("ARXIV_SYNC_INTERVAL_SEC", "21600"))))
