import { Transform } from 'class-transformer';
import {
  Matches,
  ValidationArguments,
  registerDecorator,
} from 'class-validator';

/**
 * Period codes the app produces for an audit: a month (2025-01), a quarter
 * (2025-Q1), a half year (2025-H1) or a whole year (2025). Anything else used
 * to be saved as typed, so month 13 or "banana" became a real audit.
 */
export const AUDIT_PERIOD_CODE = /^\d{4}(-(0[1-9]|1[0-2]|Q[1-4]|H[12]))?$/;

const PERIOD_MESSAGE =
  'Period code must be a month (2025-01), a quarter (2025-Q1), a half year (2025-H1) or a year (2025)';

/** True only for YYYY-MM-DD that names a day on the calendar (no 2025-02-30). */
export function isCalendarDate(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === mo - 1 &&
    date.getUTCDate() === d
  );
}

/** Trims and upper-cases, so "2025-q1 " and "2025-Q1" are the same period. */
export function AuditPeriodCode(): PropertyDecorator {
  return (target, key) => {
    Transform(({ value }: { value: unknown }) =>
      typeof value === 'string' ? value.trim().toUpperCase() : value,
    )(target, key);
    Matches(AUDIT_PERIOD_CODE, { message: PERIOD_MESSAGE })(target, key);
    registerDecorator({
      name: 'periodCodeInPeriodYear',
      target: target.constructor,
      propertyName: key as string,
      options: { message: 'Period code must be in the selected period year' },
      validator: {
        validate(value: unknown, args: ValidationArguments) {
          const year = Number(
            (args.object as { periodYear?: unknown }).periodYear,
          );
          if (typeof value !== 'string' || !AUDIT_PERIOD_CODE.test(value))
            return true; // the shape message above already covers it
          if (!Number.isInteger(year)) return true; // periodYear reports itself
          return Number(value.slice(0, 4)) === year;
        },
      },
    });
  };
}

/**
 * A date in YYYY-MM-DD that must exist on the calendar; pair with @IsOptional
 * where null means "no date". Without it PostgreSQL answers 2025-13-25 with a
 * 500 and quietly accepts words such as "tomorrow".
 */
export function CalendarDate(label: string): PropertyDecorator {
  return (target, key) => {
    registerDecorator({
      name: 'isCalendarDate',
      target: target.constructor,
      propertyName: key as string,
      options: {
        message: `${label} must be a real date in the form YYYY-MM-DD, for example 2025-03-31`,
      },
      validator: { validate: (v: unknown) => isCalendarDate(v) },
    });
  };
}
