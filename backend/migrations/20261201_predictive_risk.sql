-- Predictive compliance risk: one row per subject (branch, or contractor at a branch) per IST day.
-- Mirrors backend/src/predictive-risk/predictive-risk.schema.ts (also applied as a boot patch).
CREATE TABLE IF NOT EXISTS predictive_risk_predictions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_type varchar(20) NOT NULL,
  subject_key text NOT NULL,
  client_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  contractor_user_id uuid NULL,
  as_of_date date NOT NULL,
  target_month varchar(7) NOT NULL,
  score integer NOT NULL,
  probability numeric(5,3) NOT NULL,
  band varchar(10) NOT NULL,
  calibrated boolean NOT NULL DEFAULT false,
  limited_history boolean NOT NULL DEFAULT false,
  reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  actions jsonb NOT NULL DEFAULT '[]'::jsonb,
  features jsonb NOT NULL DEFAULT '{}'::jsonb,
  summary text NULL,
  ai_summary text NULL,
  model_version varchar(20) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_predictive_risk_subject_day UNIQUE (subject_key, as_of_date),
  CONSTRAINT predictive_risk_band_valid CHECK (band IN ('LOW','MEDIUM','HIGH')),
  CONSTRAINT predictive_risk_subject_valid CHECK (subject_type IN ('BRANCH','CONTRACTOR'))
);
CREATE INDEX IF NOT EXISTS idx_predictive_risk_client_asof ON predictive_risk_predictions (client_id, as_of_date DESC);
CREATE INDEX IF NOT EXISTS idx_predictive_risk_branch_asof ON predictive_risk_predictions (branch_id, as_of_date DESC);
CREATE TABLE IF NOT EXISTS predictive_risk_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  as_of_date date NOT NULL UNIQUE,
  target_month varchar(7) NOT NULL,
  model_version varchar(20) NOT NULL,
  predictions integer NOT NULL DEFAULT 0,
  calibration jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
