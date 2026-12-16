/**
 * How far an audit is from the client's side. An audit stays SUBMITTED after its
 * report is published, until someone closes it, so the status alone never tells the
 * client that it is finished. The score is the one issued with the report, not the
 * auditor's working score, which changes while a revision is being prepared.
 */
export const ISSUED_REPORT_JOIN = `LEFT JOIN LATERAL (
  SELECT r.id, p.assessment_score
  FROM audit_reports r
  LEFT JOIN audit_report_publications p ON p.report_id = r.id
  WHERE r.audit_id = a.id AND r.status = 'PUBLISHED'
    AND r.held_at IS NULL AND r.report_type = 'CLIENT'
  ORDER BY r.version_no DESC, r.created_at DESC LIMIT 1
) issued ON TRUE`;

/** Both need ISSUED_REPORT_JOIN in the same query, with the audit aliased `a`. */
export const CLIENT_AUDIT_FINISHED = `(a.status IN ('COMPLETED','CLOSED') OR (a.status = 'SUBMITTED' AND issued.id IS NOT NULL))`;
export const CLIENT_AUDIT_SCORE = `CASE WHEN ${CLIENT_AUDIT_FINISHED} THEN COALESCE(issued.assessment_score, a.score) END`;

export function isClientAuditFinished(audit: {
  status: string;
  publishedReportAvailable?: boolean;
}): boolean {
  return (
    ['COMPLETED', 'CLOSED'].includes(audit.status) ||
    (audit.status === 'SUBMITTED' && !!audit.publishedReportAvailable)
  );
}
