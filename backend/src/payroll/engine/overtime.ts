import { BadRequestException } from '@nestjs/common';
import type { PayrollClientSetupEntity } from '../entities/payroll-client-setup.entity';

type Settings = Partial<
  Pick<
    PayrollClientSetupEntity,
    'otMultiplier' | 'otDaysInMonth' | 'otHoursPerDay'
  >
>;

function setting(
  raw: string | undefined,
  fallback: number,
  max: number,
  label: string,
  min = 0.01,
) {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!/^\d+(?:\.\d{1,2})?$/.test(String(raw)) || value < min || value > max) {
    throw new BadRequestException(
      `${label} must be between ${min} and ${max} with at most two decimal places.`,
    );
  }
  return value;
}

// OT has its own divisor. Salary proration, paid days and month length do not enter it.
export function overtimeBasis(setup: Settings) {
  const days = setting(setup.otDaysInMonth, 26, 31, 'Overtime days');
  const hours = setting(setup.otHoursPerDay, 8, 24, 'Overtime hours per day');
  const multiplier = setting(
    setup.otMultiplier,
    2,
    3,
    'Overtime multiplier',
    1,
  );
  return { days, hours, multiplier };
}

export function calculateOvertime(
  setup: Settings,
  monthlyGross: number,
  overtimeHours: number,
) {
  const { days, hours, multiplier } = overtimeBasis(setup);
  // Keep decimal settings in hundredths and round only the final rupee amount.
  const divisor = Math.round(days * 100) * Math.round(hours * 100);
  const amount =
    monthlyGross > 0 && overtimeHours > 0
      ? Math.round(
          (monthlyGross * overtimeHours * Math.round(multiplier * 100) * 100) /
            divisor,
        )
      : 0;
  return { amount, days };
}
