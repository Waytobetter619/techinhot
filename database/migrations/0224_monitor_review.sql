ALTER TABLE monitor_editions ADD COLUMN IF NOT EXISTS review boolean NOT NULL DEFAULT false;
