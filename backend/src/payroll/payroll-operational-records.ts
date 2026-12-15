/** Same explicit run markers as the operational-list SQL predicate below. */
export function isTestPayrollRecord(
  ...values: (string | null | undefined)[]
): boolean {
  return values.some((value) =>
    /^\s*(?:(?:SYNTHETIC TEST ONLY|TEST ONLY)(?:[\s:_-]|$)|TEST[_-])/i.test(
      value ?? '',
    ),
  );
}

/** Employee names need an explicit marker. Neither "Test" alone nor a
 * TEST-prefixed employee code proves that a worker is synthetic. */
export function isTestOnlyEmployee(name?: string | null): boolean {
  return /^\s*(?:SYNTHETIC[ _-]TEST[ _-]ONLY|TEST[ _-]ONLY)(?:[\s:._-]|$)/i.test(
    name ?? '',
  );
}

/** Apply only to fixed application-owned column expressions, never request input. */
export function excludeTestPayrollRecords(
  qb: { andWhere: (sql: string, params?: any) => any },
  columns: readonly string[],
): void {
  const marker =
    '^[[:space:]]*(SYNTHETIC TEST ONLY|TEST ONLY)([[:space:]:_-]|$)|^[[:space:]]*TEST[_-]';
  qb.andWhere(
    `NOT (${columns.map((column) => `COALESCE(${column}, '') ~* :payrollTestMarker`).join(' OR ')})`,
    { payrollTestMarker: marker },
  );
}
