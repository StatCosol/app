/**
 * Shared shapes for the payroll pre-release check.
 *
 * Both payroll paths (employee payroll runs and contractor payroll versions)
 * are normalised into `PrecheckRow`s, so every deterministic rule in
 * `precheck-rules.ts` is written once and runs the same way for both.
 */

export type PrecheckRunKind = 'EMPLOYEE_RUN' | 'CONTRACTOR_VERSION';
export type PrecheckSeverity = 'HIGH' | 'MEDIUM' | 'LOW';
export type PrecheckSource = 'RULE' | 'AI';
export type PrecheckTrigger =
  | 'COMPUTE'
  | 'MANUAL'
  | 'PRE_SUBMIT'
  | 'PRE_APPROVE'
  | 'PRE_RELEASE';

export interface PrecheckSettings {
  /** Flag an employee whose gross moved more than this % since last month. */
  momEmployeePct: number;
  /** Flag run totals (gross / net) that moved more than this %. */
  momTotalPct: number;
  /** EPF wage ceiling (₹15,000) — statutory minimum contribution base. */
  pfWageCeiling: number;
  /** ESI wage ceiling (₹21,000) — monthly applicability test. */
  esiWageCeiling: number;
  /** Average daily wage up to which the employee ESI share is exempt (₹176). */
  esiExemptDailyWage: number;
  /** Rupee tolerance for amount comparisons (rounding). */
  amountTolerance: number;
  /** Day tolerance for paid-days comparisons. */
  daysTolerance: number;
  /** Hour tolerance for OT comparisons. */
  otHoursTolerance: number;
  /** What the minimum wage is compared with: gross excluding OT, or Basic+DA. */
  minWageBasis: 'GROSS' | 'BASIC_DA';
  /** Severity of a missing bank account (cash-paid workforces may want MEDIUM). */
  missingBankSeverity: PrecheckSeverity;
  /** Also ask the AI anomaly service for outliers when AI is configured. */
  aiEnabled: boolean;
}

export const DEFAULT_PRECHECK_SETTINGS: PrecheckSettings = {
  momEmployeePct: 25,
  momTotalPct: 10,
  pfWageCeiling: 15000,
  esiWageCeiling: 21000,
  esiExemptDailyWage: 176,
  amountTolerance: 1,
  daysTolerance: 0.5,
  otHoursTolerance: 0.5,
  minWageBasis: 'GROSS',
  missingBankSeverity: 'HIGH',
  aiEnabled: true,
};

export interface PrecheckRow {
  /** Stable per-run key (run-employee id or snapshot row id/code). */
  key: string;
  employeeId?: string | null;
  employeeCode: string;
  employeeName: string;
  /** Days actually paid this month. */
  paidDays: number;
  /** Days the attendance supports paying, when attendance is known. */
  attendancePayableDays: number | null;
  dateOfJoining: string | null;
  dateOfExit: string | null;
  gross: number;
  net: number;
  /** Minimum wage due for the paid days vs the wage actually paid. */
  minWage: {
    required: number;
    paid: number;
    rateLabel: string;
  } | null;
  otHoursPaid: number | null;
  otHoursAttendance: number | null;
  otAmount: number;
  pf: {
    wage: number | null;
    employee: number;
    /** Standing EPFO membership (null = not tracked for this workforce). */
    registered: boolean | null;
    /** Employer's applicability flag on the master (null = not tracked). */
    applicable: boolean | null;
    uan: string | null;
  };
  esi: {
    wage: number | null;
    employee: number;
    registered: boolean | null;
    applicable: boolean | null;
    /** Engine-recorded start of the excluded contribution period. */
    ceilingExcludedOn?: string | null;
    number: string | null;
  };
  bankAccount: string | null;
  ifsc: string | null;
  /** IFSC is not captured for this workforce — skip IFSC rules. */
  ifscTracked: boolean;
  previousGross: number | null;
}

export interface PrecheckContext {
  kind: PrecheckRunKind;
  periodYear: number;
  periodMonth: number;
  settings: PrecheckSettings;
  previousTotals: { gross: number; net: number; headcount: number } | null;
}

export interface PrecheckFindingDraft {
  ruleCode: string;
  severity: PrecheckSeverity;
  source: PrecheckSource;
  employeeCode: string | null;
  employeeName: string | null;
  message: string;
  explanation?: string | null;
  details: Record<string, unknown>;
  /** Identity of the issue across re-checks: rule + employee + subject. */
  fingerprint: string;
  /** Key figures; an acknowledgement only holds while these are unchanged. */
  signature: string;
}

export interface PrecheckFinding extends PrecheckFindingDraft {
  id: string;
  acknowledged: boolean;
  acknowledgedBy: string | null;
  acknowledgedByName: string | null;
  acknowledgedAt: string | null;
  ackReason: string | null;
}

export interface PrecheckReport {
  runKind: PrecheckRunKind;
  runId: string;
  clientId: string;
  checkedAt: string | null;
  trigger: PrecheckTrigger | null;
  aiStatus: 'OFF' | 'OK' | 'ERROR' | 'NOT_APPLICABLE' | null;
  aiMessage: string | null;
  summary: {
    HIGH: number;
    MEDIUM: number;
    LOW: number;
    total: number;
    acknowledgedHigh: number;
    blockingHigh: number;
    employeesChecked: number;
  };
  releasable: boolean;
  settings: PrecheckSettings;
  findings: PrecheckFinding[];
}
