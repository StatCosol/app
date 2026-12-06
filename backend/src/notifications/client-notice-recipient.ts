/**
 * The client-portal user a notice about a company should be delivered to.
 *
 * users.client_id is also set on contractor and time-office accounts, so a
 * lookup by client_id alone can pick someone who is not the client at all.
 * This takes an active account with the CLIENT role: a company-level user
 * first, otherwise a branch user of the branch the notice is about. A branch
 * user of a different branch is never chosen.
 */
export async function findClientNoticeRecipient(
  db: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
  clientId: string | null | undefined,
  branchId?: string | null,
): Promise<{ id: string; email: string | null } | null> {
  if (!clientId) return null;
  const rows = (await db.query(
    `SELECT u.id, u.email
       FROM users u
       JOIN roles r ON r.id = u.role_id
      WHERE u.client_id = $1
        AND r.code = 'CLIENT'
        AND u.is_active = true
        AND u.deleted_at IS NULL
        AND (
          COALESCE(u.user_type, '') <> 'BRANCH'
          OR ($2::uuid IS NOT NULL AND EXISTS (
                SELECT 1 FROM user_branches ub
                 WHERE ub.user_id = u.id AND ub.branch_id = $2::uuid))
        )
      ORDER BY (COALESCE(u.user_type, '') = 'BRANCH'), u.created_at ASC
      LIMIT 1`,
    [clientId, branchId ?? null],
  )) as Array<{ id: string; email: string | null }>;
  return rows?.[0] ?? null;
}
