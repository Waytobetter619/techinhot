# Optional private connectors

TechinHOT accepts an administrator-operated relay for source previews and read-only WeKnora retrieval. This feature is disabled by default. No network changes or access to other teams are granted by enabling a connector.

- Set MONITOR_RELAY_MODEL and MONITOR_RELAY_KEY on the worker to route personal monitoring plans and extraction rules. Keep the existing model for normal editorial work. Do not publish credentials or machine-specific settings.
- WEKNORA_TEAM_BINDINGS maps an authorized team ID to an origin, a knowledge base ID (kb), and a read-only key. Use the literal relay as the origin for the private transport. Existing HTTPS origins still use the public address checks. Limit the WeKnora token to retrieval from the designated knowledge base.
- Apply separate per-request ceilings and team monthly budgets. Test against a non-sensitive document and check keyword and vector results separately. Local inference and knowledge retrieval require an active worker and a healthy transport. When the relay is offline, monitor previews can use deterministic rules.
- Keep deployment-specific overrides, host settings and access material in private operations storage. The application does not follow redirects on the private transport.

## Outbound HTTPS transport for a private knowledge host

The application keeps its Unix socket. On the site host, the socket proxy points to
loopback 18880. Include link.inc only inside the site's TLS server. Port 18881
accepts the authenticated consumer protocol on loopback. Do not expose either port.
The private host initiates outbound HTTPS requests and talks only to its loopback
WeKnora API on 18780. It needs Python 3.8+ and the distribution requests package.
No workstation session, public knowledge endpoint, model access or inbound SSH is required for this transport.

1. Run python3 -B deploy/weknora/check.py. Place link.py and link.inc in
   /opt/techinhot-link, install techinhot-link@.service in /etc/systemd/system,
   and provision a root-only /etc/techinhot-link.env from .env.link.example on each host. Set TECHIN_ORIGIN
   to the site's HTTPS origin and TECHIN_LINK_TOKEN to the same fresh 64 hex
   digits. Treat that token as sensitive as both knowledge keys. Never log bodies
   or headers. Allow only the consumer host to access this credential.
2. Start techinhot-link@serve on the site host and techinhot-link@consume on
   the knowledge host. Test Nginx before reload. Verify anonymous next is
   denied and a scoped hybrid lookup through loopback 18880 succeeds.
3. For a systemd-socket-proxyd installation, add 90-direct.conf to the
   knowledge proxy service drop-in directory. Reload systemd and restart
   the proxy when idle. Keep the socket and old target for rollback.
   Revert by removing only this drop-in, reloading systemd and restarting
   the proxy. Confirm team and public searches and a disposable sync cycle.
4. Requests expire in memory. An optional TECHIN_LINK_STANDBY=1 on the site host
   permits the existing trusted loopback WeKnora listener on 18780 as a backup.
   Leave disabled unless this listener is protected and points to the same instance.
   If no consumer claims a request in two seconds it is withdrawn from the queue.
   A read can also fall back on missing acknowledgement. Claimed writes are
   never replayed. HTTP errors including permission failures are returned directly.
   Lost replies for writes are reconciled by the existing document marker.
   Search responses carry document and chunk IDs, title and up to 600 excerpt
   characters per candidate. The worker still verifies visibility and digest.
   Short exact titles use at most six ready documents. A zero-hit scoped lookup
   can make one separately accounted broad request.

## Original model and Wiki checks

Run node deploy/weknora/check-model.mjs --catalog-only in the worker to check the
exact configured identifier on GET /v1/models without generating text. Omit
--catalog-only to also test a fixed JSON prompt and verify the response model.
The monitor connector requires this OpenAI-compatible catalog. On a missing
model, invalid response, refused credential or transport failure it skips
sending monitoring content and keeps the rule-based preview. A catalog change
does not grant permission to switch models. This guard is specific to the
TechinHOT worker. WeKnora uses its own model settings. A successful
search or embedding is independent of this generation check. Also verify the
original endpoint from the knowledge host. Never send private inputs to a
different provider for diagnosis. Run wiki-health.sql through psql on the
WeKnora 0.9.1 database to distinguish active source failures from withdrawn
documents. Do not retry deleted sources. A passing generation check still
requires a fresh source-linked page to validate automatic Wiki generation.
Keep bulk public indexing separate from private Wiki generation.

## Optional Wiki adapter for WeKnora 0.9.1

Use this only for the existing OpenAI-compatible private model with a working
GET /v1/models and streaming chat API. The stock Wiki requests on our intranet
sometimes closed before the first HTTP response. The adapter uses smaller
extraction, citation and summary prompts and collects complete streaming
answers for these tasks and page edits. WeKnora still owns chunk selection,
ID resolution, page updates and retraction. Streaming clients, custom
instructions and ordinary chat retain their original payload. Verify the
template checks again before upgrading WeKnora.

1. Run `python3 -B deploy/weknora/check.py`. The unit assumes the existing
   techin-wk.service and techin-wk-link@out.service and a network namespace
   with the authorized model endpoint on loopback port 11440. Adjust the
   dependency names for your deployment. Never expose these ports publicly.
2. Install wiki-chat.py in /opt/techinhot-link and techinhot-wiki.service in
   /etc/systemd/system. Set ENGINE (absolute Docker executable path),
   NET_CONTAINER (network namespace owner) and MODEL (exact approved ID)
   in root-owned /etc/techinhot-wiki.env. No API key goes into this file.
   The service enters the namespace and drops privileges before listening.
3. Reload systemd and enable --now techinhot-wiki.service. Verify unauthenticated
   POST /v1/chat/completions on 127.0.0.1:11448 returns 403. Keep the same model
   record and credential in WeKnora and change its base URL from
   http://127.0.0.1:11440/v1 to http://127.0.0.1:11448/v1. A catalog mismatch
   blocks the chat before source text is sent. There is no provider fallback.
4. Test generation, ingest a temporary public sample, and verify published
   source_refs plus entity/concept chunk_refs against live chunks in the same
   document. Withdraw only the sample through the normal document API.
   Monitor wiki-health.sql. Earlier failed attempts can remain in dead letters.
5. To roll back, return the model base URL to the previous loopback port,
   verify ordinary chat, then disable --now techinhot-wiki.service.
   This adapter does not provide network connectivity to the inference host.
