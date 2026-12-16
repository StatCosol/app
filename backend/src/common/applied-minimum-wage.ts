import { exactWageDimension } from './minimum-wage-classification';

export interface AppliedWageScope {
  clientId?: string | null;
  branchId?: string | null;
  stateCode?: string | null;
  skillCategory?: string | null;
  scheduledEmployment?: string | null;
  zone?: string | null;
  occupation?: string | null;
  onDate: string;
}

/** Explicit CRM applications override automatic matching only in their own scope. */
export async function appliedMinimumWage(
  query: (sql: string, params: any[]) => Promise<any[]>,
  scope: AppliedWageScope,
): Promise<{
  monthly_wage: number;
  daily_wage: number | null;
  effective_from: string;
  source: string;
  scheduled_employment: string | null;
} | null> {
  if (!scope.clientId || !scope.stateCode || !scope.skillCategory) return null;
  if (
    scope.skillCategory.toUpperCase() === 'NOTIFIED_CATEGORY' &&
    ![scope.scheduledEmployment, scope.zone, scope.occupation].every(
      exactWageDimension,
    )
  )
    return null;
  const rows = await query(
    `SELECT (p.snapshot->>'monthly_wage')::numeric AS monthly_wage,
            (p.snapshot->>'daily_wage')::numeric AS daily_wage,
            a.effective_from::text, p.snapshot->>'source' AS source,
            p.snapshot->>'scheduled_employment' AS scheduled_employment
       FROM minimum_wage_applications a
       JOIN minimum_wage_publications p ON p.id=a.publication_id
      WHERE a.client_id=$1 AND (a.branch_id IS NULL OR a.branch_id=$2)
        AND a.effective_from <= $3::date
        AND (p.snapshot->>'effective_from')::date <= $3::date
        AND (NULLIF(p.snapshot->>'effective_to','') IS NULL OR (p.snapshot->>'effective_to')::date >= $3::date)
        AND UPPER(p.snapshot->>'state_code')=UPPER($4)
        AND p.snapshot->>'skill_category'=UPPER($5)
        AND (UPPER($5) <> 'NOTIFIED_CATEGORY' OR (
          p.snapshot->>'rate_type' = 'TOTAL'
          AND LOWER(p.snapshot->>'scheduled_employment')=LOWER($6)
          AND LOWER(p.snapshot->>'zone')=LOWER($7)
          AND LOWER(p.snapshot->>'occupation')=LOWER($8)))
        AND COALESCE(p.snapshot->>'rate_type','UNSPECIFIED') <> 'BASIC_ONLY'
        AND COALESCE(p.snapshot->>'notes','') !~* 'BASIC_ONLY|VDA.{0,20}(unverified|pending)|unverified.{0,20}VDA'
        AND (NULLIF(p.snapshot->>'zone','') IS NULL OR UPPER(p.snapshot->>'zone')='ALL'
          OR LOWER(p.snapshot->>'zone')=LOWER($7))
        AND (NULLIF(p.snapshot->>'occupation','') IS NULL OR UPPER(p.snapshot->>'occupation')='ALL'
          OR LOWER(p.snapshot->>'occupation')=LOWER($8))
        AND (NULLIF(p.snapshot->>'scheduled_employment','') IS NULL
          OR LOWER(p.snapshot->>'scheduled_employment')=LOWER($6))
      ORDER BY (a.branch_id IS NOT NULL) DESC,
        (NULLIF(p.snapshot->>'scheduled_employment','') IS NOT NULL) DESC,
        (NULLIF(p.snapshot->>'zone','') IS NOT NULL AND UPPER(p.snapshot->>'zone') <> 'ALL') DESC,
        (NULLIF(p.snapshot->>'occupation','') IS NOT NULL AND UPPER(p.snapshot->>'occupation') <> 'ALL') DESC,
        a.effective_from DESC, a.created_at DESC, a.id DESC LIMIT 1`,
    [
      scope.clientId,
      scope.branchId || null,
      scope.onDate,
      scope.stateCode,
      scope.skillCategory,
      scope.scheduledEmployment?.trim() || null,
      scope.zone?.trim() || null,
      scope.occupation?.trim() || null,
    ],
  );
  return rows?.[0] || null;
}
