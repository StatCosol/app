/**
 * Shared spreadsheet/CSV & statutory text sanitization utilities.
 *
 * Neutralizes CSV/Excel formula injection (CWE-1236) by prefixing cells whose
 * value starts with =, +, -, @, tab, or carriage return (even after leading
 * whitespace) with a single quote, and formats RFC-4180 CSV cells safely.
 */
const FORMULA_LEADING = /^[\s]*[=+\-@\t\r]/;

function toPlainString(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  if (value instanceof Date) return value.toISOString();
  return JSON.stringify(value);
}

export function sanitizeSpreadsheetText(value: unknown): string {
  const str = toPlainString(value);
  return FORMULA_LEADING.test(str) ? `'${str}` : str;
}

export function formatCsvCell(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  const safe = sanitizeSpreadsheetText(value);
  return `"${safe.replace(/"/g, '""')}"`;
}

/**
 * Strip EPFO ECR delimiter (`#~#`) and line breaks so employee names or UANs
 * cannot break ECR record structure.
 */
export function sanitizeEcrField(value: unknown): string {
  return toPlainString(value)
    .replace(/#~#/g, ' ')
    .replace(/[\r\n]+/g, ' ')
    .trim();
}
