-- Preserve existing rows and restrict new notified grades to exact classifications.
ALTER TABLE minimum_wages
  DROP CONSTRAINT IF EXISTS chk_mw_skill,
  ADD CONSTRAINT chk_mw_skill CHECK (
    skill_category IN ('UNSKILLED','SEMI_SKILLED','SKILLED','HIGHLY_SKILLED')
    OR (skill_category = 'NOTIFIED_CATEGORY'
      AND publication_required IS TRUE
      AND rate_type IN ('TOTAL','BASIC_ONLY')
      AND UPPER(BTRIM(COALESCE(scheduled_employment,''))) NOT IN ('','ALL')
      AND UPPER(BTRIM(COALESCE(zone,''))) NOT IN ('','ALL')
      AND UPPER(BTRIM(COALESCE(occupation,''))) NOT IN ('','ALL')
      AND BTRIM(COALESCE(source,'')) <> ''
      AND (effective_to IS NULL OR effective_to >= effective_from))
  );

CREATE UNIQUE INDEX IF NOT EXISTS uq_mw_notified_period
  ON minimum_wages (UPPER(state_code), LOWER(scheduled_employment), LOWER(zone),
    LOWER(occupation), rate_type, effective_from)
  WHERE skill_category = 'NOTIFIED_CATEGORY';
