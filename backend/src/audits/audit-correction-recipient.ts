type Db = { query(sql: string, params?: any[]): Promise<any> };

/**
 * Who at the client corrects a branch finding: a user mapped to that branch,
 * otherwise a client user without branch restrictions. One rule for document
 * rejections, approval reversals, the statutory checklist and CRM queries.
 *
 * Contractors are mapped to branches too, so the role is always checked: a
 * branch finding must never be addressed to a contractor working there.
 */
export async function branchCorrectionRecipient(
  db: Db,
  clientId: string,
  branchId: string | null | undefined,
): Promise<string | null> {
  const [recipient] = await db.query(
    `SELECT u.id FROM users u
       JOIN roles r ON r.id = u.role_id
       LEFT JOIN user_branches ub ON ub.user_id = u.id AND ub.branch_id = $2::uuid
      WHERE u.client_id = $1 AND r.code = 'CLIENT'
        AND u.is_active = true AND u.deleted_at IS NULL
        AND (ub.user_id IS NOT NULL
             OR NOT EXISTS (SELECT 1 FROM user_branches any_branch WHERE any_branch.user_id = u.id))
      ORDER BY (ub.user_id IS NOT NULL) DESC, u.created_at, u.id
      LIMIT 1`,
    [clientId, branchId || null],
  );
  return recipient?.id || null;
}
