/**
 * True for a copy made by carryForwardAuditDocuments (audit-document-carry-forward.ts).
 * Its review note says so only until the next review, so the copy is recognised by
 * its stored file instead. Either:
 * - it shares that file with an earlier document of the same contractor in another
 *   audit, including a file that document held before it was re-uploaded (the old
 *   path is kept in its EVIDENCE_RESUBMITTED audit log); or
 * - its file is a corrected file copied for this audit, stored as
 *   contractor-documents/<this audit id>-<a correction (audit_resubmissions) id of
 *   another audit>.<ext>.
 */
export const carriedForwardDocumentSql = (alias: string) => {
  const d = alias;
  const prefix = `'contractor-documents/' || ${d}.audit_id::text || '-'`;
  return `(${d}.audit_id IS NOT NULL AND (
    EXISTS (SELECT 1 FROM contractor_documents origin
      WHERE origin.contractor_user_id=${d}.contractor_user_id
        AND origin.audit_id IS DISTINCT FROM ${d}.audit_id AND origin.created_at<${d}.created_at
        AND (origin.file_path=${d}.file_path OR EXISTS (SELECT 1 FROM audit_logs replaced
          WHERE replaced.entity_type='CONTRACTOR_DOCUMENT' AND replaced.action='EVIDENCE_RESUBMITTED'
            AND replaced.entity_id=origin.id AND replaced.snapshot->'previous'->>'filePath'=${d}.file_path)))
    OR (left(replace(${d}.file_path, '\\', '/'), length(${prefix})) = ${prefix}
      AND EXISTS (SELECT 1 FROM audit_resubmissions correction
        WHERE correction.audit_id IS DISTINCT FROM ${d}.audit_id
          AND correction.id::text = substr(replace(${d}.file_path, '\\', '/'), length(${prefix}) + 1, 36)))))`;
};
