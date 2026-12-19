import { BadRequestException } from '@nestjs/common';

export type MinimumWageRateType = 'UNSPECIFIED' | 'BASIC_ONLY' | 'TOTAL';
export interface WageClassification {
  zone?: string | null;
  occupation?: string | null;
  rateType?: MinimumWageRateType;
}

export function normalizeWageClassification(input: WageClassification) {
  const text = (value: unknown, field: string, max: number) => {
    if (value == null || value === '') return null;
    if (typeof value !== 'string' || value.trim().length > max)
      throw new BadRequestException(
        `${field} must be text of at most ${max} characters`,
      );
    const normalized = value.trim();
    return normalized.toUpperCase() === 'ALL' ? 'ALL' : normalized || null;
  };
  const rateType = input.rateType ?? 'UNSPECIFIED';
  if (!['UNSPECIFIED', 'BASIC_ONLY', 'TOTAL'].includes(rateType))
    throw new BadRequestException(
      'rateType must be UNSPECIFIED, BASIC_ONLY or TOTAL',
    );
  return {
    zone: text(input.zone, 'zone', 80),
    occupation: text(input.occupation, 'occupation', 160),
    rateType,
  };
}

/** Only legacy unclassified rows retain automatic fallback. New rates require a published CRM application. */
export const GENERIC_WAGE_CLASSIFICATION_SQL = `
  AND (zone IS NULL OR UPPER(zone) = 'ALL')
  AND (occupation IS NULL OR UPPER(occupation) = 'ALL')
  AND rate_type = 'UNSPECIFIED' AND zone IS NULL AND occupation IS NULL
  AND publication_required = false
  AND COALESCE(notes,'') !~* 'BASIC_ONLY|VDA.{0,20}(unverified|pending)|unverified.{0,20}VDA'
`;

export function exactWageDimension(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.trim().toUpperCase() !== 'ALL'
  );
}

export function validateNotifiedWage(
  row: WageClassification & {
    skillCategory: string;
    scheduledEmployment?: string | null;
    source?: string | null;
    effectiveFrom: string;
    effectiveTo?: string | null;
    monthlyWage: number;
    dailyWage?: number | null;
  },
) {
  if (row.skillCategory !== 'NOTIFIED_CATEGORY') return;
  if (
    ![row.scheduledEmployment, row.zone, row.occupation].every(
      exactWageDimension,
    )
  )
    throw new BadRequestException(
      'Notified grades require an exact schedule, zone and occupation',
    );
  if (
    !['BASIC_ONLY', 'TOTAL'].includes(row.rateType || '') ||
    typeof row.source !== 'string' ||
    !row.source.trim()
  )
    throw new BadRequestException(
      'Notified grades require an official source and explicit rate basis',
    );
  const isDate = (d: string) =>
    typeof d === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(d) &&
    Number.isFinite(Date.parse(d)) &&
    new Date(d).toISOString().slice(0, 10) === d;
  if (
    !isDate(row.effectiveFrom) ||
    (row.effectiveTo != null &&
      (!isDate(row.effectiveTo) || row.effectiveTo < row.effectiveFrom))
  )
    throw new BadRequestException('Invalid notified rate dates');
  for (const amount of [
    row.monthlyWage,
    ...(row.dailyWage == null ? [] : [row.dailyWage]),
  ]) {
    if (
      !Number.isFinite(Number(amount)) ||
      Number(amount) <= 0 ||
      Number(Number(amount).toFixed(2)) !== Number(amount)
    )
      throw new BadRequestException(
        'Notified wages must be positive with at most two decimal places',
      );
  }
}
