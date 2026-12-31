ALTER TABLE pack_monitors ADD COLUMN IF NOT EXISTS unread_streak integer NOT NULL DEFAULT 0;
