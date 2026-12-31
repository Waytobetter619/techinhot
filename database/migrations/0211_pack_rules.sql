ALTER TABLE member_source_packs ADD COLUMN IF NOT EXISTS settings jsonb NOT NULL DEFAULT '{}';
