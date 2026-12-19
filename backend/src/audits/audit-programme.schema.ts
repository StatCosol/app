/** Explicit programme membership; never infer a schedule from a shared month. */
export const AUDIT_PROGRAMME_DDL = [
  `CREATE TABLE IF NOT EXISTS audit_programmes (
    id uuid PRIMARY KEY, client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    title varchar(160) NOT NULL, period_code varchar(20) NOT NULL,
    is_test boolean NOT NULL DEFAULT false, created_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS audit_programme_members (
    audit_id uuid PRIMARY KEY REFERENCES audits(id) ON DELETE CASCADE,
    programme_id uuid NOT NULL REFERENCES audit_programmes(id) ON DELETE CASCADE,
    added_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_audit_programme_members_parent ON audit_programme_members(programme_id)`,
];
