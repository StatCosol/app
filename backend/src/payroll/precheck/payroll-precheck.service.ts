import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import * as ExcelJS from 'exceljs';
import { ReqUser } from '../../access/access-scope.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { AiCoreService } from '../../ai/ai-core.service';
import { AiPayrollAnomalyService } from '../../ai/ai-payroll-anomaly.service';
import { appliedMinimumWage } from '../../common/applied-minimum-wage';
import { GENERIC_WAGE_CLASSIFICATION_SQL } from '../../common/minimum-wage-classification';
import { daysInMonth, mergeSettings, runPrecheckRules } from './precheck-rules';
import {
  DEFAULT_PRECHECK_SETTINGS,
  PrecheckContext,
  PrecheckFinding,
  PrecheckFindingDraft,
  PrecheckReport,
  PrecheckRow,
  PrecheckRunKind,
  PrecheckSettings,
  PrecheckTrigger,
} from './precheck.types';

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const numOrNull = (v: unknown): number | null =>
  v === null || v === undefined || v === '' ? null : num(v);

const COMPONENT_CODES = [
  'MIN_WAGE',
  'BASIC',
  'DA',
  'VDA',
  'GROSS',
  'NET_PAY',
  'PF_WAGE',
  'ESI_WAGE',
  'PF_WAGES',
  'ESI_WAGES',
  'PF_EMP',
  'ESI_EMP',
  'PF',
  'ESI',
  'OT_HOURS',
  'OT_AMOUNT',
  'HOLIDAY_DBL_AMOUNT',
  'PAYABLE_DAYS',
];

interface LoadedRun {
  clientId: string;
  ctx: PrecheckContext;
  rows: PrecheckRow[];
  /** Employee-id → code, so AI anomalies (keyed by employee id) can be named. */
  employeeIds: Map<string, { code: string; name: string }>;
  aiApplicable: boolean;
}

/**
 * Automatic pre-release check for payroll.
 *
 * Runs after a run is computed and again right before submit / approve /
 * release. Deterministic rules first (`precheck-rules.ts`), then — only when
 * AI is configured and enabled for the client — the existing payroll anomaly
 * service for extra outliers. Findings are stored per run; HIGH findings
 * block release until resolved (the rule stops firing after a recompute) or
 * acknowledged with a reason. Computed pay is never changed here.
 */
@Injectable()
export class PayrollPrecheckService {
  private readonly logger = new Logger(PayrollPrecheckService.name);

  constructor(
    private readonly ds: DataSource,
    private readonly audit: AuditLogsService,
    @Optional() private readonly aiCore?: AiCoreService,
    @Optional() private readonly anomalies?: AiPayrollAnomalyService,
  ) {}

  // ── Settings ─────────────────────────────────────────────────────────

  async getSettings(clientId: string): Promise<PrecheckSettings> {
    const [row] = await this.ds.query(
      'SELECT settings FROM payroll_precheck_settings WHERE client_id=$1',
      [clientId],
    );
    const merged = mergeSettings(
      row?.settings,
      DEFAULT_PRECHECK_SETTINGS as unknown as Record<string, unknown>,
    ) as unknown as PrecheckSettings;
    if (!['GROSS', 'BASIC_DA'].includes(merged.minWageBasis))
      merged.minWageBasis = DEFAULT_PRECHECK_SETTINGS.minWageBasis;
    if (!['HIGH', 'MEDIUM', 'LOW'].includes(merged.missingBankSeverity))
      merged.missingBankSeverity =
        DEFAULT_PRECHECK_SETTINGS.missingBankSeverity;
    return merged;
  }

  async saveSettings(
    clientId: string,
    patch: Partial<PrecheckSettings>,
    user: ReqUser,
  ): Promise<PrecheckSettings> {
    const before = await this.getSettings(clientId);
    const next = mergeSettings(
      { ...before, ...patch },
      DEFAULT_PRECHECK_SETTINGS as unknown as Record<string, unknown>,
    );
    await this.ds.query(
      `INSERT INTO payroll_precheck_settings (client_id, settings, updated_by, updated_at)
       VALUES ($1, $2::jsonb, $3, now())
       ON CONFLICT (client_id) DO UPDATE
         SET settings = EXCLUDED.settings, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [clientId, JSON.stringify(next), user.id],
    );
    await this.audit.log({
      entityType: 'CLIENT',
      entityId: clientId,
      action: 'PRECHECK_SETTINGS_UPDATED',
      performedBy: user.id,
      performedRole: user.roleCode,
      beforeJson: before as unknown as Record<string, unknown>,
      afterJson: next,
    });
    return this.getSettings(clientId);
  }

  // ── Running the check ────────────────────────────────────────────────

  /** Run the full check and store results. Returns the stored report. */
  async check(
    kind: PrecheckRunKind,
    runId: string,
    trigger: PrecheckTrigger,
    user?: ReqUser | null,
  ): Promise<PrecheckReport> {
    const loaded =
      kind === 'EMPLOYEE_RUN'
        ? await this.loadEmployeeRun(runId)
        : await this.loadContractorVersion(runId);

    const drafts = runPrecheckRules(loaded.rows, loaded.ctx);

    let aiStatus: PrecheckReport['aiStatus'] = 'NOT_APPLICABLE';
    let aiMessage: string | null = null;
    if (loaded.aiApplicable) {
      const ai = await this.aiFindings(loaded, runId);
      aiStatus = ai.status;
      aiMessage = ai.message;
      drafts.push(...ai.findings);
    }

    await this.ds.transaction(async (m) => {
      await m.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `payroll-precheck:${kind}:${runId}`,
      ]);
      await m.query(
        'DELETE FROM payroll_precheck_findings WHERE run_kind=$1 AND run_id=$2',
        [kind, runId],
      );
      await this.insertFindings(m, kind, runId, loaded.clientId, drafts);
      await m.query(
        `INSERT INTO payroll_precheck_results
           (run_kind, run_id, client_id, checked_at, checked_by, trigger, ai_status, ai_message, employees_checked)
         VALUES ($1,$2,$3,now(),$4,$5,$6,$7,$8)
         ON CONFLICT (run_kind, run_id) DO UPDATE SET
           client_id=EXCLUDED.client_id, checked_at=now(), checked_by=EXCLUDED.checked_by,
           trigger=EXCLUDED.trigger, ai_status=EXCLUDED.ai_status,
           ai_message=EXCLUDED.ai_message, employees_checked=EXCLUDED.employees_checked`,
        [
          kind,
          runId,
          loaded.clientId,
          user?.id ?? null,
          trigger,
          aiStatus,
          aiMessage,
          loaded.rows.length,
        ],
      );
    });
    return this.getReport(kind, runId);
  }

  /** Best-effort check after compute: never fails the computation. */
  async checkQuietly(
    kind: PrecheckRunKind,
    runId: string,
    user?: ReqUser | null,
  ): Promise<void> {
    try {
      await this.check(kind, runId, 'COMPUTE', user);
    } catch (err) {
      this.logger.warn(
        `Pre-release check after compute failed for ${kind} ${runId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * Release gate. Re-runs the check on current data and refuses while any
   * HIGH finding is neither resolved nor acknowledged. Fails closed: if the
   * check itself cannot run, release is refused with the reason.
   */
  async assertReleasable(
    kind: PrecheckRunKind,
    runId: string,
    trigger: PrecheckTrigger,
    user?: ReqUser | null,
  ): Promise<PrecheckReport> {
    let report: PrecheckReport;
    try {
      report = await this.check(kind, runId, trigger, user);
    } catch (err) {
      if (err instanceof NotFoundException) throw err;
      throw new ConflictException(
        `Pre-release check could not run, so release is blocked: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    if (report.summary.blockingHigh > 0) {
      const sample = report.findings
        .filter((f) => f.severity === 'HIGH' && !f.acknowledged)
        .slice(0, 5)
        // Named in words: this sentence is shown to the person releasing pay.
        .map(
          (f) =>
            `${f.employeeCode ?? 'whole run'}: ${String(f.ruleCode).replace(/^AI_/, 'AI ').replace(/_/g, ' ').toLowerCase()}`,
        )
        .join(', ');
      throw new ConflictException(
        `Pre-release check: ${report.summary.blockingHigh} unresolved HIGH finding(s) (${sample}${
          report.summary.blockingHigh > 5 ? ', …' : ''
        }). Fix and recompute, or acknowledge each with a reason in the Pre-release check panel, then try again.`,
      );
    }
    return report;
  }

  // ── Reading / acknowledging ──────────────────────────────────────────

  async getReport(
    kind: PrecheckRunKind,
    runId: string,
    clientIdHint?: string,
  ): Promise<PrecheckReport> {
    const [result] = await this.ds.query(
      `SELECT client_id, checked_at, trigger, ai_status, ai_message, employees_checked
         FROM payroll_precheck_results WHERE run_kind=$1 AND run_id=$2`,
      [kind, runId],
    );
    const rows: any[] = await this.ds.query(
      `SELECT f.*, a.reason AS ack_reason, a.acknowledged_by, a.acknowledged_at,
              a.acknowledged_by_name
         FROM payroll_precheck_findings f
         LEFT JOIN payroll_precheck_acks a
           ON a.run_kind=f.run_kind AND a.run_id=f.run_id
          AND a.fingerprint=f.fingerprint AND a.signature=f.signature
        WHERE f.run_kind=$1 AND f.run_id=$2
        ORDER BY CASE f.severity WHEN 'HIGH' THEN 0 WHEN 'MEDIUM' THEN 1 ELSE 2 END,
                 f.employee_code NULLS FIRST, f.rule_code`,
      [kind, runId],
    );
    const findings: PrecheckFinding[] = rows.map((r) => ({
      id: r.id,
      ruleCode: r.rule_code,
      severity: r.severity,
      source: r.source,
      employeeCode: r.employee_code,
      employeeName: r.employee_name,
      message: r.message,
      explanation: r.explanation,
      details: r.details ?? {},
      fingerprint: r.fingerprint,
      signature: r.signature,
      acknowledged: !!r.acknowledged_at,
      acknowledgedBy: r.acknowledged_by ?? null,
      acknowledgedByName: r.acknowledged_by_name ?? null,
      acknowledgedAt: r.acknowledged_at
        ? new Date(r.acknowledged_at).toISOString()
        : null,
      ackReason: r.ack_reason ?? null,
    }));
    const clientId = result?.client_id ?? clientIdHint ?? '';
    const count = (s: string) =>
      findings.filter((f) => f.severity === s).length;
    const blockingHigh = findings.filter(
      (f) => f.severity === 'HIGH' && !f.acknowledged,
    ).length;
    return {
      runKind: kind,
      runId,
      clientId,
      checkedAt: result?.checked_at
        ? new Date(result.checked_at).toISOString()
        : null,
      trigger: result?.trigger ?? null,
      aiStatus: result?.ai_status ?? null,
      aiMessage: result?.ai_message ?? null,
      summary: {
        HIGH: count('HIGH'),
        MEDIUM: count('MEDIUM'),
        LOW: count('LOW'),
        total: findings.length,
        acknowledgedHigh: count('HIGH') - blockingHigh,
        blockingHigh,
        employeesChecked: num(result?.employees_checked),
      },
      releasable: !!result && blockingHigh === 0,
      settings: clientId
        ? await this.getSettings(clientId)
        : { ...DEFAULT_PRECHECK_SETTINGS },
      findings,
    };
  }

  async acknowledge(
    kind: PrecheckRunKind,
    runId: string,
    findingId: string,
    reason: string,
    user: ReqUser,
    userName?: string | null,
  ): Promise<PrecheckReport> {
    return this.recordAcknowledgements(
      kind,
      runId,
      [findingId],
      reason,
      user,
      userName,
    );
  }

  async acknowledgeSelected(
    runId: string,
    clientId: string,
    findingIds: string[],
    reason: string,
    user: ReqUser,
  ): Promise<PrecheckReport> {
    return this.recordAcknowledgements(
      'EMPLOYEE_RUN',
      runId,
      findingIds,
      reason,
      user,
      null,
      clientId,
    );
  }

  private async recordAcknowledgements(
    kind: PrecheckRunKind,
    runId: string,
    findingIds: string[],
    reason: string,
    user: ReqUser,
    userName?: string | null,
    clientId?: string,
  ): Promise<PrecheckReport> {
    const text = String(reason ?? '').trim();
    if (text.length < 10 || text.length > 1000) {
      throw new BadRequestException('Give a reason of 10–1000 characters.');
    }
    if (
      !findingIds?.length ||
      findingIds.length > 500 ||
      new Set(findingIds).size !== findingIds.length
    ) {
      throw new BadRequestException('Select 1 to 500 distinct findings.');
    }
    await this.ds.transaction(async (m) => {
      // Rechecks replace all finding IDs under this same lock. Validate the
      // complete selection after acquiring it, including concurrent remarks.
      await m.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `payroll-precheck:${kind}:${runId}`,
      ]);
      const rows = await m.query(
        `SELECT f.* FROM payroll_precheck_findings f
          WHERE f.run_kind=$1 AND f.run_id=$2 AND f.id=ANY($3::uuid[])
            AND ($4::uuid IS NULL OR f.client_id=$4)
            AND NOT EXISTS (
              SELECT 1 FROM payroll_precheck_acks a
               WHERE a.run_kind=f.run_kind AND a.run_id=f.run_id
                 AND a.fingerprint=f.fingerprint AND a.signature=f.signature
            ) FOR UPDATE OF f`,
        [kind, runId, findingIds, clientId ?? null],
      );
      if (rows.length !== findingIds.length) {
        throw new ConflictException(
          'Findings changed or already acknowledged. Refresh the report and select open findings again.',
        );
      }
      for (const f of rows) {
        await m.query(
          `INSERT INTO payroll_precheck_acks
           (run_kind, run_id, client_id, fingerprint, signature, rule_code, severity,
            employee_code, reason, acknowledged_by, acknowledged_by_role,
            acknowledged_by_name, acknowledged_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,now())
         ON CONFLICT (run_kind, run_id, fingerprint) DO UPDATE SET
           signature=EXCLUDED.signature, severity=EXCLUDED.severity, reason=EXCLUDED.reason,
           acknowledged_by=EXCLUDED.acknowledged_by,
           acknowledged_by_role=EXCLUDED.acknowledged_by_role,
           acknowledged_by_name=EXCLUDED.acknowledged_by_name, acknowledged_at=now()`,
          [
            kind,
            runId,
            f.client_id,
            f.fingerprint,
            f.signature,
            f.rule_code,
            f.severity,
            f.employee_code,
            text,
            user.id,
            user.roleCode,
            userName ?? user.email ?? null,
          ],
        );
        await this.audit.log(
          {
            entityType:
              kind === 'EMPLOYEE_RUN' ? 'PAYROLL_RUN' : 'CONTRACTOR_PAYROLL',
            entityId: runId,
            action: 'PRECHECK_ACKNOWLEDGED',
            performedBy: user.id,
            performedRole: user.roleCode,
            performedName: userName ?? user.email ?? null,
            reason: text,
            meta: {
              findingId: f.id,
              ruleCode: f.rule_code,
              severity: f.severity,
              employeeCode: f.employee_code,
              message: f.message,
              signature: f.signature,
            },
          },
          m,
        );
      }
    });
    return this.getReport(kind, runId);
  }

  async exportXlsx(kind: PrecheckRunKind, runId: string): Promise<Buffer> {
    const report = await this.getReport(kind, runId);
    const wb = new ExcelJS.Workbook();
    const summary = wb.addWorksheet('Summary');
    summary.addRows([
      ['Payroll pre-release check', ''],
      [
        'Payroll',
        `${kind === 'EMPLOYEE_RUN' ? 'Employee run' : 'Contractor version'} ${runId}`,
      ],
      ['Checked at', report.checkedAt ?? 'never'],
      ['Trigger', report.trigger ?? ''],
      ['Employees checked', report.summary.employeesChecked],
      ['HIGH', report.summary.HIGH],
      ['  of which acknowledged', report.summary.acknowledgedHigh],
      ['  still blocking', report.summary.blockingHigh],
      ['MEDIUM', report.summary.MEDIUM],
      ['LOW', report.summary.LOW],
      ['AI check', `${report.aiStatus ?? ''} ${report.aiMessage ?? ''}`.trim()],
      ['Releasable', report.releasable ? 'Yes' : 'No'],
    ]);
    summary.columns = [{ width: 28 }, { width: 70 }];
    summary.getRow(1).font = { bold: true };
    const sheet = wb.addWorksheet('Findings');
    sheet.columns = [
      { header: 'Severity', key: 'severity', width: 10 },
      { header: 'Rule', key: 'ruleCode', width: 28 },
      { header: 'Source', key: 'source', width: 8 },
      { header: 'Employee code', key: 'employeeCode', width: 16 },
      { header: 'Employee name', key: 'employeeName', width: 26 },
      { header: 'Finding', key: 'message', width: 80 },
      { header: 'Explanation', key: 'explanation', width: 60 },
      { header: 'Acknowledged', key: 'ack', width: 13 },
      { header: 'Acknowledged by', key: 'by', width: 26 },
      { header: 'Acknowledged at', key: 'at', width: 22 },
      { header: 'Reason', key: 'reason', width: 60 },
    ];
    for (const f of report.findings) {
      sheet.addRow({
        ...f,
        explanation: f.explanation ?? '',
        ack: f.acknowledged ? 'Yes' : 'No',
        by: f.acknowledgedByName ?? '',
        at: f.acknowledgedAt ?? '',
        reason: f.ackReason ?? '',
      });
    }
    sheet.getRow(1).font = { bold: true };
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  // ── Loaders ──────────────────────────────────────────────────────────

  private async loadEmployeeRun(runId: string): Promise<LoadedRun> {
    const [run] = await this.ds.query(
      `SELECT id, client_id, branch_id, period_year, period_month, payroll_category
         FROM payroll_runs WHERE id=$1`,
      [runId],
    );
    if (!run) throw new NotFoundException('Payroll run not found');
    const clientId: string = run.client_id;
    const year = Number(run.period_year);
    const month = Number(run.period_month);
    const dim = daysInMonth(year, month);
    const periodEnd = `${year}-${String(month).padStart(2, '0')}-${dim}`;
    const settings = await this.getSettings(clientId);
    const isIntern = String(run.payroll_category).toUpperCase() === 'INTERN';

    const emps: any[] = await this.ds.query(
      `SELECT re.id, COALESCE(re.employee_id, e.id) AS employee_id, re.employee_code, re.employee_name, re.branch_id,
              re.state_code, re.uan AS run_uan, re.esic AS run_esic, re.total_days,
              re.lop_days, re.ot_hours, re.gross_earnings, re.net_pay,
              re.pf_employee, re.esi_employee,
              e.bank_account, e.ifsc,
              COALESCE(NULLIF(TRIM(e.uan), ''), NULLIF(TRIM(esd.pf_uan), '')) AS uan,
              COALESCE(NULLIF(TRIM(e.esic), ''), NULLIF(TRIM(esd.esi_ip_number), '')) AS esic,
              e.skill_category,
              e.date_of_joining::text AS doj, e.date_of_exit::text AS doe,
              e.pf_applicable, e.pf_registered, e.esi_applicable, e.esi_registered,
              e.esi_ceiling_excluded_on::text AS esi_ceiling_excluded_on,
              b.statecode AS branch_state
         FROM payroll_run_employees re
         LEFT JOIN employees e ON e.client_id = re.client_id
           AND (e.id = re.employee_id OR
             (re.employee_id IS NULL AND e.employee_code = re.employee_code))
         LEFT JOIN employee_statutory esd ON esd.employee_id = e.id AND esd.client_id = re.client_id
         LEFT JOIN client_branches b ON b.id = re.branch_id
        WHERE re.run_id = $1 AND re.client_id = $2
        ORDER BY re.employee_code`,
      [runId, clientId],
    );
    const compRows: any[] = await this.ds.query(
      `SELECT run_employee_id, component_code, amount
         FROM payroll_run_component_values
        WHERE run_id=$1 AND component_code = ANY($2)`,
      [runId, COMPONENT_CODES],
    );
    const comps = new Map<string, Record<string, number>>();
    for (const c of compRows) {
      const m = comps.get(c.run_employee_id) ?? {};
      m[c.component_code] = num(c.amount);
      comps.set(c.run_employee_id, m);
    }

    // Previous month: same client / branch / category, latest computed run.
    const prevIndex = year * 12 + month - 1;
    const [prevRun] = await this.ds.query(
      `SELECT id FROM payroll_runs
        WHERE client_id=$1 AND branch_id IS NOT DISTINCT FROM $2::uuid
          AND payroll_category=$3 AND (period_year*12 + period_month) = $4
          AND status IN ('APPROVED','SUBMITTED','PROCESSED')
        ORDER BY (status='APPROVED') DESC, updated_at DESC LIMIT 1`,
      [clientId, run.branch_id, run.payroll_category, prevIndex],
    );
    const prevGross = new Map<string, number>();
    let previousTotals: PrecheckContext['previousTotals'] = null;
    if (prevRun) {
      const prevRows: any[] = await this.ds.query(
        'SELECT employee_code, gross_earnings, net_pay FROM payroll_run_employees WHERE run_id=$1 AND client_id=$2',
        [prevRun.id, clientId],
      );
      previousTotals = { gross: 0, net: 0, headcount: prevRows.length };
      for (const p of prevRows) {
        prevGross.set(String(p.employee_code), num(p.gross_earnings));
        previousTotals.gross += num(p.gross_earnings);
        previousTotals.net += num(p.net_pay);
      }
    }

    const sched = await this.clientScheduledEmployment(clientId);
    const mwCache = new Map<
      string,
      Promise<{ rate: number; label: string } | null>
    >();
    const employeeIds = new Map<string, { code: string; name: string }>();
    const rows: PrecheckRow[] = [];
    for (const e of emps) {
      const c = comps.get(e.id) ?? {};
      const gross = c.GROSS ?? num(e.gross_earnings);
      const totalDays = num(e.total_days);
      const paidDays =
        c.PAYABLE_DAYS ?? (totalDays > 0 ? totalDays - num(e.lop_days) : 0);
      if (e.employee_id)
        employeeIds.set(e.employee_id, {
          code: e.employee_code,
          name: e.employee_name,
        });

      let minWage: PrecheckRow['minWage'] = null;
      if (!isIntern) {
        const state = String(e.branch_state || e.state_code || '')
          .trim()
          .toUpperCase();
        const skill = String(e.skill_category || 'UNSKILLED').toUpperCase();
        const key = `${state}|${skill}|${e.branch_id ?? ''}`;
        if (!mwCache.has(key))
          mwCache.set(
            key,
            this.lookupMinWage(
              clientId,
              e.branch_id,
              state,
              skill,
              sched,
              periodEnd,
            ),
          );
        let mw = await mwCache.get(key)!;
        if (!mw && c.MIN_WAGE && c.MIN_WAGE > 0)
          mw = { rate: c.MIN_WAGE, label: 'engine MIN_WAGE' };
        if (mw && mw.rate > 0) {
          const grossBasis =
            gross - (c.OT_AMOUNT ?? 0) - (c.HOLIDAY_DBL_AMOUNT ?? 0);
          const paid =
            settings.minWageBasis === 'BASIC_DA' && c.BASIC !== undefined
              ? (c.BASIC ?? 0) + (c.DA ?? 0) + (c.VDA ?? 0)
              : grossBasis;
          minWage = {
            required: (mw.rate * paidDays) / dim,
            paid,
            rateLabel: `${mw.label} ₹${mw.rate}/month`,
          };
        }
      }

      rows.push({
        key: e.id,
        employeeId: e.employee_id,
        employeeCode: e.employee_code,
        employeeName: e.employee_name,
        paidDays,
        attendancePayableDays:
          totalDays > 0 ? totalDays - num(e.lop_days) : null,
        dateOfJoining: e.doj ?? null,
        dateOfExit: e.doe ?? null,
        gross,
        net: c.NET_PAY ?? num(e.net_pay),
        minWage,
        otHoursPaid: numOrNull(c.OT_HOURS),
        otHoursAttendance: numOrNull(e.ot_hours),
        otAmount: c.OT_AMOUNT ?? 0,
        pf: {
          wage: isIntern ? null : numOrNull(c.PF_WAGE ?? c.PF_WAGES),
          employee: c.PF_EMP ?? c.PF ?? num(e.pf_employee),
          registered: e.pf_registered ?? null,
          applicable: e.pf_applicable ?? null,
          uan: e.run_uan?.trim() || e.uan || null,
        },
        esi: {
          wage: isIntern ? null : numOrNull(c.ESI_WAGE ?? c.ESI_WAGES),
          employee: c.ESI_EMP ?? c.ESI ?? num(e.esi_employee),
          registered: e.esi_registered ?? null,
          applicable: e.esi_applicable ?? null,
          ceilingExcludedOn: e.esi_ceiling_excluded_on ?? null,
          number: e.run_esic?.trim() || e.esic || null,
        },
        bankAccount: e.bank_account ?? null,
        ifsc: e.ifsc ?? null,
        ifscTracked: true,
        previousGross: prevGross.get(String(e.employee_code)) ?? null,
      });
    }
    return {
      clientId,
      ctx: {
        kind: 'EMPLOYEE_RUN',
        periodYear: year,
        periodMonth: month,
        settings,
        previousTotals,
      },
      rows,
      employeeIds,
      aiApplicable: settings.aiEnabled,
    };
  }

  private async loadContractorVersion(versionId: string): Promise<LoadedRun> {
    const [v] = await this.ds.query(
      'SELECT * FROM contractor_payroll_versions WHERE id=$1',
      [versionId],
    );
    if (!v) throw new NotFoundException('Payroll version not found');
    const clientId: string = v.client_id;
    const [year, month] = String(v.period_month).split('-').map(Number);
    const settings = await this.getSettings(clientId);
    const snapshot: any[] = Array.isArray(v.rows_snapshot)
      ? v.rows_snapshot
      : [];
    const codes = snapshot.map((r) => r.employeeCode).filter(Boolean);
    const masters: any[] = codes.length
      ? await this.ds.query(
          `SELECT employee_code, bank_account, uan, esic, pf_applicable, esi_applicable,
                  date_of_joining::text AS doj, date_of_exit::text AS doe, status
             FROM contractor_employees
            WHERE client_id=$1 AND contractor_user_id=$2 AND employee_code = ANY($3)
            ORDER BY (status='ACTIVE') DESC`,
          [clientId, v.contractor_user_id, codes],
        )
      : [];
    const master = new Map<string, any>();
    for (const m of masters)
      if (!master.has(m.employee_code)) master.set(m.employee_code, m);

    const prevMonth =
      month === 1
        ? `${year - 1}-12`
        : `${year}-${String(month - 1).padStart(2, '0')}`;
    const [prev] = await this.ds.query(
      `SELECT rows_snapshot FROM contractor_payroll_versions
        WHERE client_id=$1 AND contractor_user_id=$2
          AND branch_id IS NOT DISTINCT FROM $3::uuid AND period_month=$4 AND is_current`,
      [clientId, v.contractor_user_id, v.branch_id, prevMonth],
    );
    const prevGross = new Map<string, number>();
    let previousTotals: PrecheckContext['previousTotals'] = null;
    if (prev && Array.isArray(prev.rows_snapshot)) {
      previousTotals = {
        gross: 0,
        net: 0,
        headcount: prev.rows_snapshot.length,
      };
      for (const p of prev.rows_snapshot) {
        if (p.employeeCode) prevGross.set(p.employeeCode, num(p.grossWage));
        previousTotals.gross += num(p.grossWage);
        previousTotals.net += num(p.netSalary);
      }
    }

    const rows: PrecheckRow[] = snapshot.map((r, i) => {
      const m = master.get(r.employeeCode) ?? {};
      const snap = r.calculationSnapshot ?? {};
      const days = num(r.daysWorked);
      const minDaily = num(r.minimumDailyWage);
      const payDaily = num(r.payableDailyWage);
      return {
        key: r.id ?? `${r.employeeCode ?? 'row'}-${i}`,
        employeeCode: r.employeeCode ?? `row ${r.rowNumber ?? i + 1}`,
        employeeName: r.employeeName ?? '',
        paidDays: days,
        // Contractor days come from the approved attendance batch itself.
        attendancePayableDays: null,
        dateOfJoining: m.doj ?? null,
        dateOfExit: m.doe ?? null,
        gross: num(r.grossWage),
        net: num(r.netSalary),
        minWage:
          minDaily > 0
            ? {
                required: minDaily * days,
                paid: payDaily * days,
                rateLabel: `${r.skillCategory ?? ''} ₹${minDaily}/day`.trim(),
              }
            : null,
        otHoursPaid: null,
        otHoursAttendance: null,
        otAmount: 0,
        pf: {
          wage: numOrNull(r.pfWage),
          employee: num(r.pfDeduction),
          registered: null,
          applicable: m.pf_applicable ?? null,
          uan: snap.uan || m.uan || null,
        },
        esi: {
          wage: numOrNull(snap?.result?.bases?.ESI_EMP ?? r.grossWage),
          employee: num(r.esiDeduction),
          registered: null,
          applicable: m.esi_applicable ?? null,
          number: snap.esic || m.esic || null,
        },
        bankAccount: m.bank_account ?? null,
        ifsc: null,
        ifscTracked: false,
        previousGross: r.employeeCode
          ? (prevGross.get(r.employeeCode) ?? null)
          : null,
      };
    });
    return {
      clientId,
      ctx: {
        kind: 'CONTRACTOR_VERSION',
        periodYear: year,
        periodMonth: month,
        settings,
        previousTotals,
      },
      rows,
      employeeIds: new Map(),
      // The anomaly service reads the employees master, not contractor workers.
      aiApplicable: false,
    };
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  private async aiFindings(
    loaded: LoadedRun,
    runId: string,
  ): Promise<{
    status: 'OFF' | 'OK' | 'ERROR';
    message: string | null;
    findings: PrecheckFindingDraft[];
  }> {
    try {
      const ready =
        !!this.aiCore && !!this.anomalies && (await this.aiCore.isReady());
      if (!ready)
        return {
          status: 'OFF',
          message: 'AI is not configured; deterministic rules only.',
          findings: [],
        };
      const list = await this.anomalies.detectAnomalies(
        loaded.clientId,
        runId,
        { persist: false },
      );
      const findings = list.map((a): PrecheckFindingDraft => {
        const emp = a.employeeId ? loaded.employeeIds.get(a.employeeId) : null;
        const sev = String(a.severity).toUpperCase();
        return {
          ruleCode: `AI_${a.anomalyType}`,
          // AI outliers advise; they never block release on their own.
          severity: ['HIGH', 'CRITICAL'].includes(sev) ? 'MEDIUM' : 'LOW',
          source: 'AI',
          employeeCode: emp?.code ?? null,
          employeeName: emp?.name ?? null,
          message: a.description,
          explanation: a.recommendation ?? null,
          details: (a.details as Record<string, unknown>) ?? {},
          fingerprint: `AI_${a.anomalyType}|${emp?.code ?? a.employeeId ?? '*'}|`,
          signature: JSON.stringify(a.details ?? {}).slice(0, 200),
        };
      });
      return { status: 'OK', message: null, findings };
    } catch (err) {
      return {
        status: 'ERROR',
        message: `AI anomaly check failed: ${err instanceof Error ? err.message : String(err)}`,
        findings: [],
      };
    }
  }

  private async insertFindings(
    m: EntityManager,
    kind: PrecheckRunKind,
    runId: string,
    clientId: string,
    drafts: PrecheckFindingDraft[],
  ) {
    // De-duplicate on fingerprint (same rule twice for one employee/subject).
    const seen = new Set<string>();
    const unique = drafts.filter((d) =>
      seen.has(d.fingerprint) ? false : (seen.add(d.fingerprint), true),
    );
    for (let i = 0; i < unique.length; i += 200) {
      const chunk = unique.slice(i, i + 200);
      const params: unknown[] = [];
      const values = chunk.map((d) => {
        const base = params.length;
        params.push(
          kind,
          runId,
          clientId,
          d.fingerprint.slice(0, 300),
          d.signature.slice(0, 300),
          d.ruleCode,
          d.severity,
          d.source,
          d.employeeCode,
          d.employeeName,
          d.message,
          d.explanation ?? null,
          JSON.stringify(d.details ?? {}),
        );
        const slots = Array.from({ length: 13 }, (_, j) => `$${base + j + 1}`);
        slots[12] += '::jsonb';
        return `(${slots.join(',')})`;
      });
      await m.query(
        `INSERT INTO payroll_precheck_findings
           (run_kind, run_id, client_id, fingerprint, signature, rule_code, severity, source,
            employee_code, employee_name, message, explanation, details)
         VALUES ${values.join(',')}`,
        params,
      );
    }
  }

  private async lookupMinWage(
    clientId: string,
    branchId: string | null,
    state: string,
    skill: string,
    sched: string | null,
    onDate: string,
  ): Promise<{ rate: number; label: string } | null> {
    if (!state) return null;
    const applied = await appliedMinimumWage(
      (sql, params) => this.ds.query(sql, params),
      {
        clientId,
        branchId,
        stateCode: state,
        skillCategory: skill,
        scheduledEmployment: sched,
        onDate,
      },
    );
    if (applied && num(applied.monthly_wage) > 0)
      return {
        rate: num(applied.monthly_wage),
        label: `${state} ${skill} (applied)`,
      };
    const [row] = await this.ds.query(
      `SELECT monthly_wage,
              CASE WHEN scheduled_employment IS NOT NULL AND $4::text IS NOT NULL
                        AND LOWER(scheduled_employment)=LOWER($4) THEN 0
                   WHEN scheduled_employment IS NULL THEN 1 ELSE 2 END AS rank
         FROM minimum_wages
        WHERE state_code=$1 AND skill_category=$2
          ${GENERIC_WAGE_CLASSIFICATION_SQL}
          AND effective_from <= $3 AND (effective_to IS NULL OR effective_to >= $3)
          AND (scheduled_employment IS NULL
               OR ($4::text IS NOT NULL AND LOWER(scheduled_employment)=LOWER($4)))
        ORDER BY rank ASC, effective_from DESC LIMIT 1`,
      [state, skill, onDate, sched],
    );
    if (row && num(row.monthly_wage) > 0)
      return { rate: num(row.monthly_wage), label: `${state} ${skill}` };
    return null;
  }

  private async clientScheduledEmployment(
    clientId: string,
  ): Promise<string | null> {
    const rows = await this.ds.query(
      `SELECT scheduled_employment FROM users
        WHERE client_id=$1 AND scheduled_employment IS NOT NULL
          AND TRIM(scheduled_employment) <> '' LIMIT 1`,
      [clientId],
    );
    return rows?.[0]?.scheduled_employment ?? null;
  }
}
