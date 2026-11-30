-- Add metadata only. Do not infer classifications or rewrite historical rates/publications.
ALTER TABLE minimum_wages ADD COLUMN IF NOT EXISTS zone varchar(80);
ALTER TABLE minimum_wages ADD COLUMN IF NOT EXISTS occupation varchar(160);
ALTER TABLE minimum_wages ADD COLUMN IF NOT EXISTS rate_type varchar(20) NOT NULL DEFAULT 'UNSPECIFIED';
-- Preserve legacy fallback only for rows that already existed before this migration.
ALTER TABLE minimum_wages ADD COLUMN IF NOT EXISTS publication_required boolean NOT NULL DEFAULT false;
ALTER TABLE minimum_wages ALTER COLUMN publication_required SET DEFAULT true;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='minimum_wages'::regclass AND conname='minimum_wage_rate_type_valid') THEN
    ALTER TABLE minimum_wages ADD CONSTRAINT minimum_wage_rate_type_valid
      CHECK (rate_type IN ('UNSPECIFIED','BASIC_ONLY','TOTAL'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_mw_classified_lookup
  ON minimum_wages(state_code,skill_category,scheduled_employment,zone,occupation,rate_type,effective_from DESC);
