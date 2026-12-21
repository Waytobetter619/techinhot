CREATE INDEX CONCURRENTLY IF NOT EXISTS team_sessions_member_idx
  ON team_sessions (member_id);
