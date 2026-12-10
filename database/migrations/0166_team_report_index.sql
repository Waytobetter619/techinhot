CREATE INDEX CONCURRENTLY IF NOT EXISTS team_reports_recent ON research_reports(team_id,created_at DESC,id);
