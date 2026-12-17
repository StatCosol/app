/**
 * True for a copy made by carryForwardAuditDocuments (audit-document-carry-forward.ts). The copy shares its stored
 * file with an earlier document of another audit; its review note also says so,
 * but that note is replaced at the next review.
 */
export const carriedForwardDocumentSql = (alias: string) =>
  `(${alias}.audit_id IS NOT NULL AND EXISTS (SELECT 1 FROM contractor_documents origin
    WHERE origin.contractor_user_id=${alias}.contractor_user_id AND origin.file_path=${alias}.file_path
      AND origin.audit_id IS DISTINCT FROM ${alias}.audit_id AND origin.created_at<${alias}.created_at))`;
