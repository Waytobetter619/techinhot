# Optional private connectors

TechinHOT accepts an administrator-operated relay for source previews and read-only WeKnora retrieval. This feature is disabled by default. No network changes or access to other teams are granted by enabling a connector.

- Set MONITOR_RELAY_MODEL and MONITOR_RELAY_KEY on the worker to route personal monitoring plans and extraction rules. Keep the existing model for normal editorial work. Do not publish credentials or machine-specific settings.
- WEKNORA_TEAM_BINDINGS maps an authorized team ID to an origin, a knowledge base ID (kb), and a read-only key. Use the literal relay as the origin for the private transport. Existing HTTPS origins still use the public address checks. Limit the WeKnora token to retrieval from the designated knowledge base.
- Apply separate per-request ceilings and team monthly budgets. Test against a non-sensitive document and check keyword and vector results separately. Local inference and knowledge retrieval require an active worker and a healthy transport. When the relay is offline, monitor previews can use deterministic rules.
- Keep deployment-specific service units, host settings and access material in private operations storage. The application does not follow redirects on the private transport.
