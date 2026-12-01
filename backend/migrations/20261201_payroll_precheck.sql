-- Payroll pre-release check: results, findings, acknowledgements, per-client thresholds.
-- Applies to employee payroll runs (payroll_runs) and contractor payroll versions
-- (contractor_payroll_versions). Findings never change computed pay.
CREATE TABLE IF NOT EXISTS payroll_precheck_settings (
  client_id uuid PRIMARY KEY,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS payroll_precheck_results (
  run_kind varchar(20) NOT NULL CHECK (run_kind IN ('EMPLOYEE_RUN','CONTRACTOR_VERSION')),
  run_id uuid NOT NULL,
  client_id uuid NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now(),
  checked_by uuid,
  trigger varchar(20) NOT NULL,
  ai_status varchar(20),
  ai_message text,
  employees_checked integer NOT NULL DEFAULT 0,
  PRIMARY KEY (run_kind, run_id)
);
CREATE TABLE IF NOT EXISTS payroll_precheck_findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_kind varchar(20) NOT NULL CHECK (run_kind IN ('EMPLOYEE_RUN','CONTRACTOR_VERSION')),
  run_id uuid NOT NULL,
  client_id uuid NOT NULL,
  fingerprint varchar(300) NOT NULL,
  signature varchar(300) NOT NULL,
  rule_code varchar(80) NOT NULL,
  severity varchar(10) NOT NULL CHECK (severity IN ('HIGH','MEDIUM','LOW')),
  source varchar(10) NOT NULL CHECK (source IN ('RULE','AI')),
  employee_code varchar(80),
  employee_name varchar(250),
  message text NOT NULL,
  explanation text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_payroll_precheck_findings_run
  ON payroll_precheck_findings (run_kind, run_id);
CREATE TABLE IF NOT EXISTS payroll_precheck_acks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_kind varchar(20) NOT NULL CHECK (run_kind IN ('EMPLOYEE_RUN','CONTRACTOR_VERSION')),
  run_id uuid NOT NULL,
  client_id uuid NOT NULL,
  fingerprint varchar(300) NOT NULL,
  signature varchar(300) NOT NULL,
  rule_code varchar(80) NOT NULL,
  severity varchar(10) NOT NULL,
  employee_code varchar(80),
  reason text NOT NULL CHECK (length(trim(reason)) >= 10),
  acknowledged_by uuid NOT NULL,
  acknowledged_by_role varchar(30),
  acknowledged_by_name varchar(250),
  acknowledged_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_kind, run_id, fingerprint)
);
