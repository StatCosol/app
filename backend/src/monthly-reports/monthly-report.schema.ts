import { DataSource } from 'typeorm';

/**
 * Boot patch for migrations/20261201_monthly_reports.sql. Migrations are not
 * auto-applied in this deployment, so the same idempotent SQL runs on boot.
 */
export const MONTHLY_REPORT_SCHEMA_SQL = `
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
`;

export const MONTHLY_REPORT_POLICY_SQL = `
DO $$ BEGIN
  IF to_regclass('public.client_communication_policies') IS NOT NULL THEN
    ALTER TABLE client_communication_policies
      DROP CONSTRAINT IF EXISTS client_communication_policies_comm_type_check;
    ALTER TABLE client_communication_policies
      ADD CONSTRAINT client_communication_policies_comm_type_check
      CHECK (comm_type IN ('PAYROLL_INPUT_REQUEST','MCD_REQUEST','MONTHLY_REPORT'));
  END IF;
END $$;
`;

export async function ensureMonthlyReportSchema(ds: DataSource): Promise<void> {
  await ds.query(MONTHLY_REPORT_SCHEMA_SQL);
  await ds.query(MONTHLY_REPORT_POLICY_SQL);
}
