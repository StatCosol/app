/**
 * Schema for no-code automation rules. Applied on every boot by main.ts
 * (idempotent) and recorded in migrations/20261201_automation_rules.sql,
 * which must stay identical (rule-schema.spec.ts checks).
 */
export const AUTOMATION_RULES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS automation_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NULL REFERENCES clients(id),
  name varchar(160) NOT NULL,
  description text NULL,
  trigger jsonb NOT NULL,
  conditions jsonb NOT NULL DEFAULT '{}'::jsonb,
  steps jsonb NOT NULL,
  run_at varchar(5) NOT NULL DEFAULT '09:00' CHECK (run_at ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  max_actions_per_run int NOT NULL DEFAULT 100 CHECK (max_actions_per_run BETWEEN 1 AND 500),
  enabled boolean NOT NULL DEFAULT false,
  owner_role varchar(10) NOT NULL CHECK (owner_role IN ('ADMIN','CRM','CLIENT')),
  template_key varchar(60) NULL,
  version int NOT NULL DEFAULT 1,
  created_by uuid NULL REFERENCES users(id),
  updated_by uuid NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_run_at timestamptz NULL,
  deleted_at timestamptz NULL,
  CHECK (client_id IS NOT NULL OR owner_role = 'ADMIN')
);
CREATE INDEX IF NOT EXISTS idx_automation_rules_client ON automation_rules (client_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_automation_rules_due ON automation_rules (run_at) WHERE enabled = true AND deleted_at IS NULL;
CREATE TABLE IF NOT EXISTS automation_rule_subjects (
  rule_id uuid NOT NULL REFERENCES automation_rules(id) ON DELETE CASCADE,
  subject_key text NOT NULL,
  first_matched_on date NOT NULL,
  last_matched_on date NOT NULL,
  PRIMARY KEY (rule_id, subject_key)
);
CREATE TABLE IF NOT EXISTS automation_rule_firings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_id uuid NOT NULL REFERENCES automation_rules(id) ON DELETE CASCADE,
  step_index int NOT NULL,
  subject_key text NOT NULL,
  subject_type varchar(40) NOT NULL,
  subject_id text NOT NULL,
  client_id uuid NULL,
  branch_id uuid NULL,
  run_id uuid NULL REFERENCES automation_runs(id),
  outcome jsonb NULL,
  fired_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rule_id, step_index, subject_key)
);
CREATE INDEX IF NOT EXISTS idx_automation_rule_firings_recent ON automation_rule_firings (rule_id, fired_at DESC);
`;
