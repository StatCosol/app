/**
 * How far an audit is from the client's side. An audit stays SUBMITTED after its
 * report is published, until someone closes it, so the status alone never tells the
 * client that it is finished. The score is the one issued with the report, not the
 * auditor's working score, which changes while a revision is being prepared.
 */
export const ISSUED_REPORT_JOIN = `LEFT JOIN LATERAL (
  SELECT r.id, p.report_id AS archived_report_id, p.assessment_score
  FROM audit_reports r
  LEFT JOIN audit_report_publications p ON p.report_id = r.id
  WHERE r.audit_id = a.id AND r.status = 'PUBLISHED'
    AND r.held_at IS NULL AND r.report_type = 'CLIENT'
  ORDER BY r.version_no DESC, r.created_at DESC LIMIT 1
) issued ON TRUE`;

/** Both need ISSUED_REPORT_JOIN in the same query, with the audit aliased `a`. */
export const CLIENT_AUDIT_FINISHED = `(a.status IN ('COMPLETED','CLOSED') OR (a.status = 'SUBMITTED' AND issued.id IS NOT NULL))`;
/**
 * Only a score issued with a report: an audit closed on an approved but unpublished
 * report has none for the client. A report can be issued without a score (no point
 * applied), so an archived empty score stays empty. Only reports published before
 * archiving began use the audit's own score.
 */
export const CLIENT_AUDIT_SCORE = `CASE WHEN NOT ${CLIENT_AUDIT_FINISHED} OR issued.id IS NULL THEN NULL
  WHEN issued.archived_report_id IS NOT NULL THEN issued.assessment_score
  ELSE a.score END`;

export function isClientAuditFinished(audit: {
  status: string;
  publishedReportAvailable?: boolean;
}): boolean {
  return (
    ['COMPLETED', 'CLOSED'].includes(audit.status) ||
    (audit.status === 'SUBMITTED' && !!audit.publishedReportAvailable)
  );
}

/**
 * Whether a client, branch or contractor login may see the observation aliased `o`
 * of the audit aliased `a`. Findings reach them only once the auditor publishes them:
 * the preliminary publication that also releases corrections
 * (audits.preliminary_published_at), or the issued client report. Once a report is
 * issued it decides: only the observations it carries are shown, and a report with no
 * selection carries them all, as the issued PDF does (issued-report.ts). The later of the
 * two wins only while a revision is open (a newer client report version not yet
 * issued): a preliminary publication made after the issue then releases every current
 * observation, as it releases the revision's corrections. Without an open revision the
 * issued selection stands, even if the auditor publishes again.
 * Auditor, CRM, CCO, admin and CEO views never use this.
 */
export function publishedObservationSql(o = 'ao', a = 'a'): string {
  return `COALESCE((
    SELECT CASE
             WHEN ${a}.preliminary_published_at >
                  COALESCE(p.archived_at, (r.published_date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
              AND EXISTS (
                SELECT 1 FROM audit_reports rev
                 WHERE rev.audit_id = r.audit_id AND rev.report_type = 'CLIENT'
                   AND rev.version_no > r.version_no AND rev.status <> 'PUBLISHED'
              ) THEN TRUE
             WHEN jsonb_typeof(r.selected_observation_ids) IS DISTINCT FROM 'array' THEN TRUE
             WHEN jsonb_array_length(r.selected_observation_ids) = 0 THEN TRUE
             ELSE r.selected_observation_ids @> jsonb_build_array(${o}.id::text)
           END
      FROM audit_reports r
      LEFT JOIN audit_report_publications p ON p.report_id = r.id
     WHERE r.audit_id = ${a}.id AND r.status = 'PUBLISHED'
       AND r.held_at IS NULL AND r.report_type = 'CLIENT'
     ORDER BY r.version_no DESC, r.created_at DESC LIMIT 1
  ), ${a}.preliminary_published_at IS NOT NULL)`;
}

/** The internal roles that always see every observation; everyone else gets publishedObservationSql. */
export function seesUnpublishedObservations(roleCode?: string | null): boolean {
  return ['ADMIN', 'CEO', 'CCO', 'CRM', 'AUDITOR'].includes(
    String(roleCode || '').toUpperCase(),
  );
}
