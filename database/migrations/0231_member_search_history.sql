CREATE TABLE member_search_history (
  member_id uuid PRIMARY KEY REFERENCES team_members(id) ON DELETE CASCADE,
  terms text[] NOT NULL CHECK (cardinality(terms) <= 10)
);
