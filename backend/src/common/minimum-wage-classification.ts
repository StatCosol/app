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
