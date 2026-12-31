ALTER TABLE monitor_entries ADD COLUMN IF NOT EXISTS is_update boolean NOT NULL DEFAULT false;
