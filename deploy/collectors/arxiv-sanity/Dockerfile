# syntax=docker/dockerfile:1
FROM python:3.11-slim AS upstream
ADD https://github.com/karpathy/arxiv-sanity-lite.git#d7a303b410b0246fbd19087e37f1885f7ca8a9dc /upstream

FROM python:3.11-slim
WORKDIR /app
COPY --from=upstream /upstream/aslite ./aslite
COPY --from=upstream /upstream/LICENSE ./LICENSE.arxiv-sanity-lite
RUN pip install --no-cache-dir feedparser==6.0.11 sqlitedict==2.1.0 scikit-learn==1.6.1
COPY scripts/feeders/arxiv-feeder.py scripts/feeders/alphaxiv.py ./
ENV TZ=UTC PYTHONUNBUFFERED=1
CMD ["python", "arxiv-feeder.py"]
