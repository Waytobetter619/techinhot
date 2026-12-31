# Split deployment

The private host owns Web, API, Worker, the only writable PostgreSQL database,
file storage, knowledge services and all scheduling decisions. The public host
terminates TLS and runs two restricted functions.

- The collector receives authenticated, anonymous-source GET/HEAD jobs on an exact
  path and returns the bounded response without a database or persistent data
  volume. The existing HTTP guard checks DNS, redirects and connection addresses on
  that machine. Private feeds, direct providers and authenticated API requests stay
  on their original routes. The primary site parses and commits returned records.
- The web origin connector accepts outgoing TLS connections from the private
  host. The only target is the web service at 127.0.0.1:13100. The public site
  proxies requests to 127.0.0.1:13101. The connector never exposes SQL or a
  generic forwarding destination.

## Installation

Use a separate production network and secrets for each service. Generate two
independent random 32-byte credentials as hex, one each for ORIGIN_TOKEN and
EDGE_KEY. Do not log request headers or bodies. Set individual file permissions
to 0600 and install no database or knowledge credentials on the collector.

1. Run node deploy/split/collector.ts from the application image on the public
   host. Supply only EDGE_KEY and the public SITE_URL. Bind the published port
   13103 on loopback, use a read-only container and apply resource limits. Leave
   COLLECTION_EDGE_URL and ALLOW_PRIVATE_NETWORK_FETCH unset on this service.
2. Install bridge.py at /opt/techinhot-origin/bridge.py and the systemd unit
   techinhot-origin@.service on both hosts. Put ORIGIN_TOKEN in
   /etc/techinhot-origin.env on each. On the private side add ORIGIN_HOST
   matching the certificate and optionally ORIGIN_IP to pin the route. TLS
   hostname and CA validation remain mandatory. Enable the edge instance on
   the public host and the origin instance on the private one.
3. Include edge.inc inside the site's existing TLS server. Validate Nginx
   before reload. A credential-free POST to the collector must return 403.
   Configure the private API and Worker with EDGE_KEY and COLLECTION_EDGE_URL
   pointing at the HTTPS origin followed by /internal/techinhot/collect.
4. Restore a PostgreSQL 17 dump and the application files into an isolated
   directory on the verified data volume. Validate row counts and run all
   new migrations. Keep the rehearsal worker off. Bind private Web on loopback
   13100, API on its own loopback port and configure API_BASE_URL accordingly.
   Only the private worker needs access to knowledge.sock and model.sock.
5. Verify the site smoke suite, collection counts, source-pack previews, auth
   boundaries and the public host's loopback 13101 before stopping the old
   writers. Freeze writes, take a consistent final backup and repeat restoration
   in a new directory. Ensure the rehearsal service is stopped and no test
   accounts, instances or initial issues are carried into production.
6. After verifying origin health, change only this TLS site's upstream to
   127.0.0.1:13101. Keep response and request buffering off. Start one Worker,
   monitor ingestion, scheduler errors, and database, knowledge and origin health.
   Keep the previous database offline. Once there have been new writes, reconcile
   the delta before any rollback to that database.

## Pack history and monitoring

Migrations 0211–0219 add pack preferences, version records, private source lists,
requests, monitoring schedules and immutable edition membership. Saving a pack
does not create a scheduled delivery. Rollback is a new optimistic update that
rechecks ownership and source eligibility. The initial issue has no unread alert.
Subsequent issues use the last successful cutoff and ignore batch backfills.
The issue retains a reference and revision; its detail page resolves visibility
again and omits withdrawn articles. Only in-app alerts are supported in this
path. External notification channels remain separate work.

Migrations 0220–0226 add references to other publications covering the same fact,
update indicators, silent review editions and the unread counter. The default
lookback is seven days. A new fact on a known story can generate an update.
Repeated facts only add citations. When a fact is unknown, matching uses the
URL with arXiv version normalization. Do not infer a semantic match from this
fallback. Reading a regular edition resets the unread streak. After at least
three consecutive unread regular editions and seven days from the first,
the scheduler pauses the monitor. Resuming resets the cutoff and the schedule.
An optional review covers the paused interval without creating an unread alert.
