/**
 * The filings table also holds registers and working papers (muster rolls, OT
 * registers, wage sheets) that nobody reviews as a filing. Their categories hold
 * real filings as well, such as the ESI challan and the Factories Act annual
 * return, so within those categories the name decides.
 */
const REGISTER_CATEGORIES = ['FACTORY', 'LABOUR', 'SAFETY', 'ATTENDANCE_WAGE'];
const FILING_NAME = '(challan|return|renewal|progress report)';

/** SQL that is true for a filing to review; a type without a master counts as one. */
export const isFilingSql = (category: string, name: string): string =>
  `(${category} IS NULL OR ${category} NOT IN (${REGISTER_CATEGORIES.map((c) => `'${c}'`).join(',')}) OR ${name} ~* '${FILING_NAME}')`;

export const isFiling = (
  category: string | null | undefined,
  name: string,
): boolean =>
  !REGISTER_CATEGORIES.includes(category ?? '') ||
  new RegExp(FILING_NAME, 'i').test(name);
