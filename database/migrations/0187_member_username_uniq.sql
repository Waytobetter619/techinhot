CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS team_members_username_uniq
  ON team_members (lower(username))
  WHERE username IS NOT NULL;
