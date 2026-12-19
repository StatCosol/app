import {
  PrecheckContext,
  PrecheckFindingDraft,
  PrecheckRow,
  PrecheckSeverity,
} from './precheck.types';

/**
 * Deterministic pre-release rules. Pure functions of the normalised rows —
 * no database, no AI — so each rule is unit-testable with plain figures and
 * runs identically for employee runs and contractor versions.
 *
 * Rules only REPORT. They never change computed pay.
 */

const inr = (n: number) =>
  `₹${(Math.round(n * 100) / 100).toLocaleString('en-IN', {
    maximumFractionDigits: 2,
  })}`;
const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function periodBounds(year: number, month: number) {
  const mm = String(month).padStart(2, '0');
  return {
    start: `${year}-${mm}-01`,
    end: `${year}-${mm}-${String(daysInMonth(year, month)).padStart(2, '0')}`,
  };
}

const isoDate = (v: string | null | undefined): string | null => {
  if (!v) return null;
  const s = String(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};

function finding(
  row: PrecheckRow | null,
  ruleCode: string,
  severity: PrecheckSeverity,
  message: string,
  details: Record<string, unknown>,
  signatureParts: unknown[],
  subject = '',
): PrecheckFindingDraft {
  return {
    ruleCode,
    severity,
    source: 'RULE',
    employeeCode: row?.employeeCode ?? null,
    employeeName: row?.employeeName ?? null,
    message,
    details,
    fingerprint: `${ruleCode}|${row?.employeeCode ?? '*'}|${subject}`,
    signature: signatureParts
      .map((p) =>
        typeof p === 'number'
          ? r2(p).toFixed(2)
          : p == null
            ? ''
            : JSON.stringify(p),
      )
      .join('|'),
  };
}

// ── Per-employee rules ─────────────────────────────────────────────────

export function checkMinimumWage(
  row: PrecheckRow,
  ctx: PrecheckContext,
): PrecheckFindingDraft[] {
  const mw = row.minWage;
  if (!mw || mw.required <= 0 || row.paidDays <= 0) return [];
  const shortfall = mw.required - mw.paid;
  if (shortfall <= ctx.settings.amountTolerance) return [];
  return [
    finding(
      row,
      'MIN_WAGE_SHORTFALL',
      'HIGH',
      `Paid ${inr(mw.paid)} for ${row.paidDays} day(s); applicable minimum wage due is ${inr(mw.required)} (${mw.rateLabel}). Short by ${inr(shortfall)}.`,
      {
        paid: r2(mw.paid),
        required: r2(mw.required),
        shortfall: r2(shortfall),
        paidDays: row.paidDays,
        rate: mw.rateLabel,
      },
      [mw.paid, mw.required],
    ),
  ];
}

export function checkPaidDays(
  row: PrecheckRow,
  ctx: PrecheckContext,
): PrecheckFindingDraft[] {
  const out: PrecheckFindingDraft[] = [];
  const dim = daysInMonth(ctx.periodYear, ctx.periodMonth);
  if (row.paidDays > dim + 0.001) {
    out.push(
      finding(
        row,
        'DAYS_EXCEED_MONTH',
        'HIGH',
        `Paid for ${row.paidDays} days but the month has only ${dim}.`,
        { paidDays: row.paidDays, daysInMonth: dim },
        [row.paidDays, dim],
      ),
    );
  }
  if (
    row.attendancePayableDays != null &&
    row.paidDays > row.attendancePayableDays + ctx.settings.daysTolerance
  ) {
    out.push(
      finding(
        row,
        'DAYS_EXCEED_ATTENDANCE',
        'HIGH',
        `Paid for ${row.paidDays} days but total days minus loss of pay gives ${row.attendancePayableDays}. Verify the attendance source.`,
        {
          paidDays: row.paidDays,
          attendancePayableDays: row.attendancePayableDays,
        },
        [row.paidDays, row.attendancePayableDays],
      ),
    );
  }
  return out;
}

export function checkNetPay(row: PrecheckRow): PrecheckFindingDraft[] {
  if (row.net < 0) {
    return [
      finding(
        row,
        'NET_PAY_NEGATIVE',
        'HIGH',
        `Net pay is negative (${inr(row.net)}): deductions exceed earnings of ${inr(row.gross)}.`,
        { net: row.net, gross: row.gross },
        [row.net, row.gross],
      ),
    ];
  }
  if (row.net === 0 && row.gross > 0) {
    return [
      finding(
        row,
        'NET_PAY_ZERO',
        'HIGH',
        `Net pay is ₹0 although gross is ${inr(row.gross)}.`,
        { net: 0, gross: row.gross },
        [row.gross],
      ),
    ];
  }
  if (row.net === 0 && row.gross === 0) {
    // A zero PAYABLE_DAYS component can mask days recorded on the run.
    // Changing attendance must also invalidate an earlier no-pay acknowledgement.
    const unpaidAttendance =
      row.paidDays <= 0 && (row.attendancePayableDays ?? 0) > 0;
    return [
      finding(
        row,
        'NET_PAY_ZERO',
        row.paidDays > 0 || unpaidAttendance ? 'HIGH' : 'MEDIUM',
        row.paidDays > 0
          ? `Included with ${row.paidDays} payable day(s) but no earnings. Review the salary structure and calculation errors before release.`
          : unpaidAttendance
            ? `Total days minus loss of pay gives ${row.attendancePayableDays} day(s), but saved payable days and earnings are zero. Verify the attendance source before recalculating.`
            : 'Included in the run with no pay at all (gross and net ₹0).',
        {
          net: 0,
          gross: 0,
          paidDays: row.paidDays,
          attendancePayableDays: row.attendancePayableDays,
        },
        unpaidAttendance
          ? [0, row.paidDays, row.attendancePayableDays]
          : [0, row.paidDays],
      ),
    ];
  }
  return [];
}

export function checkOvertime(
  row: PrecheckRow,
  ctx: PrecheckContext,
): PrecheckFindingDraft[] {
  const out: PrecheckFindingDraft[] = [];
  const paidHours = row.otHoursPaid ?? 0;
  if (row.otAmount > ctx.settings.amountTolerance && paidHours <= 0) {
    out.push(
      finding(
        row,
        'OT_PAID_WITHOUT_HOURS',
        'HIGH',
        `OT of ${inr(row.otAmount)} is paid but no OT hours are recorded.`,
        { otAmount: row.otAmount, otHoursPaid: paidHours },
        [row.otAmount],
      ),
    );
  }
  if (
    row.otHoursPaid != null &&
    row.otHoursAttendance != null &&
    Math.abs(row.otHoursPaid - row.otHoursAttendance) >
      ctx.settings.otHoursTolerance
  ) {
    out.push(
      finding(
        row,
        'OT_HOURS_MISMATCH',
        'HIGH',
        `OT paid for ${row.otHoursPaid} h but attendance shows ${row.otHoursAttendance} h.`,
        {
          otHoursPaid: row.otHoursPaid,
          otHoursAttendance: row.otHoursAttendance,
          otAmount: row.otAmount,
        },
        [row.otHoursPaid, row.otHoursAttendance],
      ),
    );
  }
  if (paidHours > 0 && row.otAmount <= 0) {
    out.push(
      finding(
        row,
        'OT_HOURS_UNPAID',
        'MEDIUM',
        `${paidHours} OT hour(s) recorded but no OT amount is paid.`,
        { otHoursPaid: paidHours },
        [paidHours],
      ),
    );
  }
  return out;
}

/** Joined or left during (or outside) the period → paid days must be pro-rata. */
export function joinerLeaverStatus(
  row: PrecheckRow,
  ctx: PrecheckContext,
): { joiner: boolean; leaver: boolean } {
  const { start, end } = periodBounds(ctx.periodYear, ctx.periodMonth);
  const doj = isoDate(row.dateOfJoining);
  const doe = isoDate(row.dateOfExit);
  return {
    joiner: !!doj && doj >= start,
    leaver: !!doe && doe <= end,
  };
}

export function checkJoinerLeaver(
  row: PrecheckRow,
  ctx: PrecheckContext,
): PrecheckFindingDraft[] {
  const out: PrecheckFindingDraft[] = [];
  const { start, end } = periodBounds(ctx.periodYear, ctx.periodMonth);
  const dim = daysInMonth(ctx.periodYear, ctx.periodMonth);
  const tol = ctx.settings.daysTolerance;
  const doj = isoDate(row.dateOfJoining);
  const doe = isoDate(row.dateOfExit);
  if (row.paidDays <= 0) return out;

  if (doj && doj > end) {
    out.push(
      finding(
        row,
        'JOINER_PAID_BEFORE_JOINING',
        'HIGH',
        `Joins on ${doj}, after this pay period, but is paid for ${row.paidDays} day(s).`,
        { dateOfJoining: doj, paidDays: row.paidDays },
        [doj, row.paidDays],
      ),
    );
  } else if (doj && doj >= start) {
    const eligible = dim - Number(doj.slice(8, 10)) + 1;
    if (row.paidDays > eligible + tol) {
      out.push(
        finding(
          row,
          'JOINER_NOT_PRORATED',
          'HIGH',
          `New joiner (joined ${doj}): at most ${eligible} day(s) are payable this month, but ${row.paidDays} are paid.`,
          {
            dateOfJoining: doj,
            eligibleDays: eligible,
            paidDays: row.paidDays,
          },
          [doj, row.paidDays],
        ),
      );
    }
  }

  if (doe && doe < start) {
    out.push(
      finding(
        row,
        'LEAVER_PAID_AFTER_EXIT',
        'HIGH',
        `Left on ${doe}, before this pay period, but is paid for ${row.paidDays} day(s).`,
        { dateOfExit: doe, paidDays: row.paidDays },
        [doe, row.paidDays],
      ),
    );
  } else if (doe && doe <= end) {
    const lastDay = Number(doe.slice(8, 10));
    const firstDay = doj && doj >= start ? Number(doj.slice(8, 10)) : 1;
    const eligible = Math.max(0, lastDay - firstDay + 1);
    if (row.paidDays > eligible + tol) {
      out.push(
        finding(
          row,
          'LEAVER_NOT_PRORATED',
          'HIGH',
          `Leaver (exit ${doe}): at most ${eligible} day(s) are payable this month, but ${row.paidDays} are paid.`,
          { dateOfExit: doe, eligibleDays: eligible, paidDays: row.paidDays },
          [doe, row.paidDays],
        ),
      );
    }
  }
  return out;
}

export function checkMonthOnMonth(
  row: PrecheckRow,
  ctx: PrecheckContext,
): PrecheckFindingDraft[] {
  const prev = row.previousGross;
  if (prev == null || prev <= 0 || row.gross <= 0) return [];
  const { joiner, leaver } = joinerLeaverStatus(row, ctx);
  if (joiner || leaver) return []; // pro-rata explains the movement
  const pct = ((row.gross - prev) / prev) * 100;
  if (Math.abs(pct) <= ctx.settings.momEmployeePct) return [];
  return [
    finding(
      row,
      'MOM_EMPLOYEE_CHANGE',
      'MEDIUM',
      `Gross ${pct > 0 ? 'rose' : 'fell'} ${Math.abs(r2(pct))}% from ${inr(prev)} last month to ${inr(row.gross)} (limit ±${ctx.settings.momEmployeePct}%).`,
      {
        previousGross: prev,
        gross: row.gross,
        changePct: r2(pct),
        limitPct: ctx.settings.momEmployeePct,
      },
      [prev, row.gross],
    ),
  ];
}

export function checkBankDetails(
  row: PrecheckRow,
  ctx: PrecheckContext,
): PrecheckFindingDraft[] {
  const account = normaliseAccount(row.bankAccount);
  if (!account) {
    return [
      finding(
        row,
        'BANK_ACCOUNT_MISSING',
        ctx.settings.missingBankSeverity,
        'No bank account on record — salary cannot be credited.',
        {},
        ['missing'],
      ),
    ];
  }
  if (!row.ifscTracked) return [];
  const ifsc = String(row.ifsc ?? '')
    .trim()
    .toUpperCase();
  if (!ifsc) {
    return [
      finding(
        row,
        'BANK_IFSC_MISSING',
        'MEDIUM',
        'Bank account is recorded without an IFSC.',
        {},
        [account],
      ),
    ];
  }
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) {
    return [
      finding(
        row,
        'BANK_IFSC_INVALID',
        'MEDIUM',
        `IFSC "${ifsc}" is not in the 11-character format (e.g. SBIN0001234).`,
        { ifsc },
        [ifsc],
      ),
    ];
  }
  return [];
}

/**
 * PF: amounts are checked against the wage; coverage is checked against
 * EITHER standing registration OR the master's applicability flag — never
 * both ANDed (registration survives a wage rise past the ceiling).
 */
export function checkPf(
  row: PrecheckRow,
  ctx: PrecheckContext,
): PrecheckFindingDraft[] {
  const out: PrecheckFindingDraft[] = [];
  const { pf } = row;
  const tol = ctx.settings.amountTolerance;
  const ceiling = ctx.settings.pfWageCeiling;
  if (pf.wage != null && pf.wage > 0) {
    const maxDue = Math.round(pf.wage * 0.12);
    const minDue = Math.round(Math.min(pf.wage, ceiling) * 0.12);
    if (pf.employee > maxDue + tol) {
      out.push(
        finding(
          row,
          'PF_OVER_DEDUCTED',
          'HIGH',
          `Employee PF ${inr(pf.employee)} is more than 12% of the PF wage ${inr(pf.wage)} (${inr(maxDue)}).`,
          { pfWage: pf.wage, pfEmployee: pf.employee, maxDue },
          [pf.wage, pf.employee],
        ),
      );
    } else if (pf.employee > 0 && pf.employee + tol < minDue) {
      out.push(
        finding(
          row,
          'PF_UNDER_DEDUCTED',
          'HIGH',
          `Employee PF ${inr(pf.employee)} is below 12% of ${inr(Math.min(pf.wage, ceiling))} (${inr(minDue)}).`,
          { pfWage: pf.wage, pfEmployee: pf.employee, minDue },
          [pf.wage, pf.employee],
        ),
      );
    }
    if (pf.employee <= 0) {
      const covered = pf.registered === true || pf.applicable === true;
      if (covered) {
        out.push(
          finding(
            row,
            'PF_NOT_DEDUCTED',
            'HIGH',
            `${pf.applicable === false ? 'PF applicability is No while PF registration is Yes' : pf.registered ? 'PF member' : 'Marked PF-applicable'} but no PF deducted on PF wage ${inr(pf.wage)}.`,
            {
              pfWage: pf.wage,
              registered: pf.registered,
              applicable: pf.applicable,
            },
            [pf.wage],
          ),
        );
      } else if (
        (ctx.kind !== 'EMPLOYEE_RUN' || pf.applicable !== false) &&
        pf.wage <= ceiling
      ) {
        out.push(
          finding(
            row,
            'PF_NOT_DEDUCTED',
            'MEDIUM',
            `PF wage ${inr(pf.wage)} is within the ${inr(ceiling)} ceiling but no PF is deducted — confirm the exemption.`,
            { pfWage: pf.wage, ceiling },
            [pf.wage],
          ),
        );
      }
    }
  }
  if (pf.employee > 0 && !String(pf.uan ?? '').trim()) {
    out.push(
      finding(
        row,
        'PF_WITHOUT_UAN',
        'MEDIUM',
        `PF of ${inr(pf.employee)} deducted but no UAN on record — cannot be filed in the ECR.`,
        { pfEmployee: pf.employee },
        [pf.employee],
      ),
    );
  }
  return out;
}

// Match only the engine's April/October exclusion for this run. A later
// master change must not suppress a finding for an earlier period.
function currentEsiExclusion(
  esi: PrecheckRow['esi'],
  ctx: PrecheckContext,
): boolean {
  if (
    ctx.kind !== 'EMPLOYEE_RUN' ||
    esi.applicable !== false ||
    !esi.ceilingExcludedOn
  )
    return false;
  const { periodYear: year, periodMonth: month } = ctx;
  const startYear = month < 4 ? year - 1 : year;
  const startMonth = month >= 4 && month < 10 ? '04' : '10';
  return esi.ceilingExcludedOn === `${startYear}-${startMonth}-01`;
}

/**
 * ESI: applicability is this month's wage test (≤ ceiling). A registered
 * person above the ceiling may legitimately continue to the end of the
 * contribution period, so that case is a warning, not a block.
 */
export function checkEsi(
  row: PrecheckRow,
  ctx: PrecheckContext,
): PrecheckFindingDraft[] {
  const out: PrecheckFindingDraft[] = [];
  const { esi } = row;
  const tol = ctx.settings.amountTolerance;
  const ceiling = ctx.settings.esiWageCeiling;
  const wage = esi.wage;
  if (wage != null && wage > 0) {
    if (esi.employee > 0 && wage > ceiling) {
      out.push(
        finding(
          row,
          'ESI_ABOVE_CEILING',
          esi.registered ? 'MEDIUM' : 'HIGH',
          esi.registered
            ? `ESI deducted on ${inr(wage)}, above the ${inr(ceiling)} ceiling — valid only to the end of the current contribution period.`
            : `ESI deducted on ${inr(wage)}, above the ${inr(ceiling)} ceiling, for someone not registered with ESIC.`,
          { esiWage: wage, esiEmployee: esi.employee, ceiling },
          [wage, esi.employee],
        ),
      );
    }
    if (esi.employee > 0 && wage <= ceiling) {
      const due = Math.ceil(wage * 0.0075);
      if (Math.abs(esi.employee - due) > tol) {
        out.push(
          finding(
            row,
            'ESI_AMOUNT_MISMATCH',
            'HIGH',
            `Employee ESI ${inr(esi.employee)} should be 0.75% of ${inr(wage)} = ${inr(due)}.`,
            { esiWage: wage, esiEmployee: esi.employee, due },
            [wage, esi.employee],
          ),
        );
      }
    }
    const dailyAvg = row.paidDays > 0 ? wage / row.paidDays : wage;
    if (
      esi.employee <= 0 &&
      !currentEsiExclusion(esi, ctx) &&
      (ctx.kind !== 'EMPLOYEE_RUN' ||
        esi.applicable !== false ||
        esi.registered === true) &&
      wage <= ceiling &&
      dailyAvg > ctx.settings.esiExemptDailyWage
    ) {
      const covered = esi.registered === true || esi.applicable === true;
      out.push(
        finding(
          row,
          'ESI_NOT_DEDUCTED',
          covered ? 'HIGH' : 'MEDIUM',
          esi.applicable === false && esi.registered
            ? `ESI applicability is No while ESI registration is Yes. Verify coverage before release. No ESI deducted on ${inr(wage)}.`
            : covered
              ? `ESI wage ${inr(wage)} is within the ${inr(ceiling)} ceiling and the person is ESI-${esi.registered ? 'registered' : 'applicable'}, but no ESI is deducted.`
              : `ESI wage ${inr(wage)} is within the ${inr(ceiling)} ceiling but no ESI is deducted — confirm coverage.`,
          {
            esiWage: wage,
            ceiling,
            registered: esi.registered,
            applicable: esi.applicable,
          },
          [wage],
        ),
      );
    }
  }
  if (esi.employee > 0 && !String(esi.number ?? '').trim()) {
    out.push(
      finding(
        row,
        'ESI_WITHOUT_NUMBER',
        'MEDIUM',
        `ESI of ${inr(esi.employee)} deducted but no ESIC IP number on record.`,
        { esiEmployee: esi.employee },
        [esi.employee],
      ),
    );
  }
  return out;
}

// ── Whole-run rules ────────────────────────────────────────────────────

function normaliseAccount(v: string | null | undefined): string {
  return String(v ?? '')
    .replace(/[^0-9A-Za-z]/g, '')
    .toUpperCase();
}

export function checkDuplicates(rows: PrecheckRow[]): PrecheckFindingDraft[] {
  const out: PrecheckFindingDraft[] = [];
  const groups = (
    rule: string,
    label: string,
    pick: (r: PrecheckRow) => string,
  ) => {
    const byValue = new Map<string, PrecheckRow[]>();
    for (const r of rows) {
      const v = pick(r);
      if (!v) continue;
      byValue.set(v, [...(byValue.get(v) ?? []), r]);
    }
    for (const [value, members] of byValue) {
      if (members.length < 2) continue;
      const masked = value.length > 4 ? `…${value.slice(-4)}` : value;
      for (const r of members) {
        const others = members
          .filter((m) => m !== r)
          .map((m) => `${m.employeeCode} ${m.employeeName}`.trim());
        out.push(
          finding(
            r,
            rule,
            'HIGH',
            `${label} ${masked} is also used by ${others.join(', ')}.`,
            { sharedWith: others, valueEndsWith: value.slice(-4) },
            [value, members.length],
            value,
          ),
        );
      }
    }
  };
  groups('DUPLICATE_BANK_ACCOUNT', 'Bank account', (r) =>
    normaliseAccount(r.bankAccount),
  );
  groups('DUPLICATE_UAN', 'UAN', (r) =>
    String(r.pf.uan ?? '')
      .replace(/\s/g, '')
      .toUpperCase(),
  );
  return out;
}

export function checkTotals(
  rows: PrecheckRow[],
  ctx: PrecheckContext,
): PrecheckFindingDraft[] {
  const prev = ctx.previousTotals;
  if (!prev) return [];
  const out: PrecheckFindingDraft[] = [];
  const gross = rows.reduce((s, r) => s + r.gross, 0);
  const net = rows.reduce((s, r) => s + r.net, 0);
  for (const [code, label, now, before] of [
    ['MOM_TOTAL_GROSS', 'Total gross', gross, prev.gross],
    ['MOM_TOTAL_NET', 'Total net pay', net, prev.net],
  ] as const) {
    if (before <= 0) continue;
    const pct = ((now - before) / before) * 100;
    if (Math.abs(pct) <= ctx.settings.momTotalPct) continue;
    out.push(
      finding(
        null,
        code,
        'MEDIUM',
        `${label} ${pct > 0 ? 'rose' : 'fell'} ${Math.abs(r2(pct))}% from ${inr(before)} to ${inr(now)} (limit ±${ctx.settings.momTotalPct}%). Headcount ${prev.headcount} → ${rows.length}.`,
        {
          previous: r2(before),
          current: r2(now),
          changePct: r2(pct),
          limitPct: ctx.settings.momTotalPct,
          previousHeadcount: prev.headcount,
          headcount: rows.length,
        },
        [before, now],
      ),
    );
  }
  return out;
}

export const ROW_RULES = [
  checkMinimumWage,
  checkPaidDays,
  checkNetPay,
  checkOvertime,
  checkJoinerLeaver,
  checkMonthOnMonth,
  checkBankDetails,
  checkPf,
  checkEsi,
];

/** Run every deterministic rule over a run. */
export function runPrecheckRules(
  rows: PrecheckRow[],
  ctx: PrecheckContext,
): PrecheckFindingDraft[] {
  const out: PrecheckFindingDraft[] = [];
  for (const row of rows) {
    for (const rule of ROW_RULES) out.push(...rule(row, ctx));
  }
  out.push(...checkDuplicates(rows));
  out.push(...checkTotals(rows, ctx));
  return out;
}

/** Coerce stored settings (partial / stringly typed) onto defaults. */
export function mergeSettings(
  base: Record<string, unknown> | null | undefined,
  defaults: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...defaults };
  for (const [k, def] of Object.entries(defaults)) {
    const v = base?.[k];
    if (v === undefined || v === null) continue;
    if (typeof def === 'number') {
      const n = num(v);
      if (Number.isFinite(n) && n >= 0) out[k] = n;
    } else if (typeof def === 'boolean') out[k] = v === true || v === 'true';
    else out[k] = typeof v === 'string' ? v : JSON.stringify(v);
  }
  return out;
}
