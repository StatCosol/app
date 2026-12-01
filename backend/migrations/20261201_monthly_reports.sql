-- AI-written monthly reports (client + CEO). Additive only.
-- Facts are computed in SQL and frozen in `facts`; AI/templated prose lives in
-- `narrative`. Only APPROVED reports are visible to clients, and only an explicit
-- send action emails them. Mirrored by ensureMonthlyReportSchema() in main.ts.
CREATE TABLE IF NOT EXISTS monthly_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind varchar(10) NOT NULL CHECK (kind IN ('CLIENT','CEO')),
  client_id uuid NULL REFERENCES clients(id),
  period_month date NOT NULL CHECK (EXTRACT(DAY FROM period_month) = 1),
  status varchar(12) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','APPROVED','SENT')),
  facts jsonb NOT NULL,
  narrative jsonb NOT NULL,
  narrative_source varchar(10) NOT NULL DEFAULT 'TEMPLATE' CHECK (narrative_source IN ('AI','TEMPLATE','EDITED')),
  ai_model varchar(80) NULL,
  ai_rejected jsonb NULL,
  revision integer NOT NULL DEFAULT 1,
  generated_at timestamptz NOT NULL DEFAULT now(),
  generated_by varchar(60) NOT NULL DEFAULT 'CRON',
  edited_by uuid NULL,
  edited_at timestamptz NULL,
  approved_by uuid NULL,
  approved_at timestamptz NULL,
  sent_by uuid NULL,
  sent_at timestamptz NULL,
  sent_to text NULL,
  send_status varchar(12) NULL,
  send_error text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'CLIENT') = (client_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_monthly_reports_client_period
  ON monthly_reports (client_id, period_month) WHERE kind = 'CLIENT';
CREATE UNIQUE INDEX IF NOT EXISTS ux_monthly_reports_ceo_period
  ON monthly_reports (period_month) WHERE kind = 'CEO';
CREATE INDEX IF NOT EXISTS ix_monthly_reports_status ON monthly_reports (status, period_month);

-- Clients may opt out of the monthly report email like the other monthly comms.
ALTER TABLE client_communication_policies
  DROP CONSTRAINT IF EXISTS client_communication_policies_comm_type_check;
ALTER TABLE client_communication_policies
  ADD CONSTRAINT client_communication_policies_comm_type_check
  CHECK (comm_type IN ('PAYROLL_INPUT_REQUEST','MCD_REQUEST','MONTHLY_REPORT'));
