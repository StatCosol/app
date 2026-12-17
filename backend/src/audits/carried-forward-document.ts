/**
 * True for a copy made by carryForwardAuditDocuments (audit-document-carry-forward.ts).
 * Its review note says so only until the next review, so the copy is recognised by
 * its stored file instead. Any one of:
 * - it shares that file with an earlier document of the same contractor in another
 *   audit (looked up through the file_path index);
 * - that earlier document has since been re-uploaded: its EVIDENCE_RESUBMITTED audit
 *   log keeps the old file. A copy keeps the client, contractor, document type and
 *   month, so only those documents are checked, each through the audit log entity index;
 * - its file is a corrected file copied for this audit, stored as
 *   contractor-documents/<this audit id>-<a correction (audit_resubmissions) id of
 *   another audit>.<ext> (looked up by the correction's primary key).
 * The three are separate EXISTS clauses so each can use its own index.
 */
const UUID = `'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'`;

export const carriedForwardDocumentSql = (alias: string) => {
  const d = alias;
  const stored = `replace(${d}.file_path, '\\', '/')`;
  const prefix = `'contractor-documents/' || ${d}.audit_id::text || '-'`;
  const correctionId = `substr(${stored}, length(${prefix}) + 1, 36)`;
  const earlier = (o: string) =>
    `${o}.contractor_user_id=${d}.contractor_user_id AND ${o}.audit_id IS DISTINCT FROM ${d}.audit_id AND ${o}.created_at<${d}.created_at`;
  return `(${d}.audit_id IS NOT NULL AND (
    EXISTS (SELECT 1 FROM contractor_documents origin
      WHERE origin.file_path=${d}.file_path AND ${earlier('origin')})
    OR EXISTS (SELECT 1 FROM contractor_documents origin
      WHERE origin.client_id=${d}.client_id AND origin.doc_type=${d}.doc_type
        AND origin.doc_month IS NOT DISTINCT FROM ${d}.doc_month AND ${earlier('origin')}
        AND EXISTS (SELECT 1 FROM audit_logs replaced
          WHERE replaced.entity_type='CONTRACTOR_DOCUMENT' AND replaced.entity_id=origin.id
            AND replaced.action='EVIDENCE_RESUBMITTED' AND replaced.snapshot->'previous'->>'filePath'=${d}.file_path))
    OR (left(${stored}, length(${prefix})) = ${prefix}
      AND EXISTS (SELECT 1 FROM audit_resubmissions correction
        WHERE correction.id = (CASE WHEN ${correctionId} ~ ${UUID} THEN ${correctionId} END)::uuid
          AND correction.audit_id IS DISTINCT FROM ${d}.audit_id))))`;
};
