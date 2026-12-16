import { resolveAnnualMasterDueDate } from '../../returns/annual-filing-date';
import { operationalDate } from '../../common/operational-date';
import { AutomationScope, scopedRows } from '../automation-scope';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { TaskEngineService } from './task-engine.service';
import { AutomationNotificationService } from './automation-notification.service';
import {
  isRegisterSql,
  newFilingTaskOwner,
  realignFilingTasks,
} from '../../returns/filing-task-owner';
import { realignRegisterTasks } from '../../payroll/register-review';

/**
 * Returns Filing Engine:
 * Auto-generates compliance_returns rows + system tasks for each branch
 * based on compliance_return_master frequency rules and branch applicability.
 *
 * Supports MONTHLY, QUARTERLY, HALF_YEARLY, and ANNUAL frequencies.
 */
@Injectable()
export class ReturnsFilingEngineService {
  private readonly logger = new Logger(ReturnsFilingEngineService.name);

  private normalizeStateCode(value: string | null | undefined): string | null {
    const normalized = String(value || '')
      .trim()
      .toUpperCase()
      .replace(/\s+/g, '');

    if (!normalized) return null;

    switch (normalized) {
      case 'TG':
      case 'TS':
      case 'TELANGANA':
      case 'TELANGANASTATE':
        return 'TS';
      case 'AP':
      case 'ANDHRAPRADESH':
      case 'ANDHRA':
        return 'AP';
      case 'TN':
      case 'TAMILNADU':
      case 'TAMILNADUSTATE':
        return 'TN';
      case 'KA':
      case 'KARNATAKA':
        return 'KA';
      case 'MH':
      case 'MAHARASHTRA':
        return 'MH';
      case 'GJ':
      case 'GUJARAT':
        return 'GJ';
      case 'KL':
      case 'KERALA':
        return 'KL';
      case 'DL':
      case 'DELHI':
      case 'NEWDELHI':
      case 'NCR':
        return 'DL';
      case 'RJ':
      case 'RAJASTHAN':
        return 'RJ';
      case 'UP':
      case 'UTTARPRADESH':
        return 'UP';
      case 'MP':
      case 'MADHYAPRADESH':
        return 'MP';
      case 'WB':
      case 'WESTBENGAL':
        return 'WB';
      case 'OD':
      case 'OR':
      case 'ORISSA':
      case 'ODISHA':
        return 'OD';
      case 'HR':
      case 'HARYANA':
        return 'HR';
      case 'PB':
      case 'PUNJAB':
        return 'PB';
      case 'BR':
      case 'BIHAR':
        return 'BR';
      case 'JH':
      case 'JHARKHAND':
        return 'JH';
      case 'CG':
      case 'CT':
      case 'CHHATTISGARH':
      case 'CHHATTISGAR':
        return 'CG';
      case 'UK':
      case 'UT':
      case 'UTTARAKHAND':
      case 'UTTARANCHAL':
        return 'UK';
      default:
        return normalized;
    }
  }

  constructor(
    private readonly dataSource: DataSource,
    private readonly taskEngine: TaskEngineService,
    private readonly notifications: AutomationNotificationService,
  ) {}

  /**
   * Main entry: generate filing rows + tasks for the given year/month.
   * Called by cron (monthly on 1st) or manually via controller.
   */
  async candidates(year: number, month: number, scope: AutomationScope = {}) {
    if (
      !Number.isInteger(year) ||
      year < 2000 ||
      year > 2100 ||
      !Number.isInteger(month) ||
      month < 1 ||
      month > 12
    )
      throw new BadRequestException('Invalid filing period');
    const masters = await this.dataSource.query(
      'SELECT * FROM compliance_return_master WHERE is_active=true',
    );
    const rows: any[] = [];
    for (const master of masters) {
      if (!this.isFilingDue(master.frequency, month)) continue;
      for (const branch of await this.findApplicableBranches(master, scope))
        rows.push({
          ...branch,
          branch_id: branch.id,
          master,
          title: master.return_name,
          periodLabel: this.buildPeriodLabel(master.frequency, year, month),
          periodMonth: this.resolvePeriodMonth(master.frequency, month),
          dueDate: this.computeDueDate(master, year, month),
        });
    }
    return rows;
  }
  async generateFilings(
    year: number,
    month: number,
    scope: AutomationScope = {},
  ) {
    await realignFilingTasks(this.dataSource, scope);
    await realignRegisterTasks(this.dataSource, scope);
    let filingsCreated = 0,
      tasksCreated = 0,
      skipped = 0;
    for (const row of await this.candidates(year, month, scope)) {
      const count = await this.dataSource.transaction(async (manager) => {
        const { master, periodMonth, periodLabel, dueDate } = row;
        await manager.query(
          'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
          [
            JSON.stringify([
              'periodic-filing',
              row.client_id,
              row.id,
              master.return_code,
              year,
              periodMonth,
            ]),
          ],
        );
        let [filing] = await manager.query(
          `SELECT id, status, uploaded_by_role, created_by_role, due_date::text AS due_date
           FROM compliance_returns
          WHERE client_id=$1 AND branch_id=$2 AND return_type=$3 AND period_year=$4
            AND period_month IS NOT DISTINCT FROM $5::int AND is_deleted=false
          ORDER BY id LIMIT 1 FOR UPDATE`,
          [row.client_id, row.id, master.return_code, year, periodMonth],
        );
        const created = !filing;
        if (!filing)
          [filing] = await manager.query(
            "INSERT INTO compliance_returns(client_id,branch_id,law_type,return_type,period_year,period_month,period_label,due_date,status,created_by_role) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'PENDING','SYSTEM') RETURNING id,status,uploaded_by_role,created_by_role",
            [
              row.client_id,
              row.id,
              master.law_area,
              master.return_code,
              year,
              periodMonth,
              periodLabel,
              dueDate,
            ],
          );
        let task = false;
        if (['PENDING', 'IN_PROGRESS'].includes(filing.status)) {
          const existing = await manager.query(
            "SELECT id FROM system_tasks WHERE reference_id=$1 AND reference_type='COMPLIANCE_RETURN'",
            [filing.id],
          );
          // One task per filing: it changes hands, so match it whoever holds it.
          const assignedRole = existing.length
            ? null
            : await newFilingTaskOwner(
                manager,
                row.client_id,
                master.return_code,
                filing,
              );
          if (assignedRole) {
            await this.taskEngine.createTask(
              {
                module: 'RETURNS',
                title: 'File: ' + master.return_name + ' — ' + periodLabel,
                description: master.return_name + ' is due for ' + periodLabel,
                referenceId: filing.id,
                referenceType: 'COMPLIANCE_RETURN',
                priority: master.risk_level === 'HIGH' ? 'HIGH' : 'MEDIUM',
                assignedRole,
                clientId: row.client_id,
                branchId: row.id,
                // Manual dates and previously saved calendars take precedence.
                dueDate: filing.due_date ?? dueDate,
                reuseTerminal: true,
              },
              manager,
            );
            task = true;
          }
        }
        return { created, task };
      });
      if (count.created) filingsCreated++;
      else skipped++;
      if (count.task) tasksCreated++;
    }
    return { filingsCreated, tasksCreated, skipped };
  }

  async getOverdueFilings(scope: AutomationScope = {}) {
    return scopedRows(
      this.dataSource,
      `SELECT cr.id, cr.client_id, cr.branch_id, cr.return_type, cr.due_date,
              cr.period_label, cr.law_type,
              b.branchname,
              ($1::date - cr.due_date) AS days_overdue
       FROM compliance_returns cr
       JOIN client_branches b ON b.id = cr.branch_id
       WHERE cr.status IN ('PENDING', 'IN_PROGRESS')
         AND cr.due_date IS NOT NULL
         AND cr.due_date < $1::date
         AND cr.is_deleted = false
         AND NOT ${isRegisterSql('cr.return_type')}`,
      [operationalDate()],
      scope,
    );
  }

  async generateOverdueAlerts(
    scope: AutomationScope = {},
  ): Promise<{ alertsSent: number; failures: number }> {
    this.logger.log('Scanning for overdue filings');
    await realignFilingTasks(this.dataSource, scope);
    await realignRegisterTasks(this.dataSource, scope);

    const overdue = await this.getOverdueFilings(scope);
    let alertsSent = 0,
      failures = 0;
    for (const row of overdue) {
      // Escalate task priority if overdue > 7 days
      if (row.days_overdue > (scope.options?.escalationDays ?? 7)) {
        await this.dataSource.query(
          `UPDATE system_tasks
           SET priority = 'CRITICAL', updated_at = NOW()
           WHERE reference_id = $1
             AND reference_type = 'COMPLIANCE_RETURN'
             AND status NOT IN ('CLOSED', 'CANCELLED')
             AND priority <> 'CRITICAL'`,
          [row.id],
        );
      }

      // Notify CRM
      try {
        const crmRows = await this.dataSource.query(
          `SELECT assigned_to_user_id FROM client_assignments_current
           WHERE client_id = $1 AND assignment_type = 'CRM'
             AND assigned_to_user_id IS NOT NULL
           LIMIT 1`,
          [row.client_id],
        );
        if (crmRows.length) {
          if (
            await this.notifications.sendReturnOverdueAlert({
              filingId: row.id,
              userId: crmRows[0].assigned_to_user_id,
              role: 'CRM',
              returnType: row.return_type,
              periodLabel: row.period_label,
              branchName: row.branchname,
              daysOverdue: row.days_overdue,
              clientId: row.client_id,
              branchId: row.branch_id,
            })
          )
            alertsSent++;
        }
      } catch {
        failures++;
        this.logger.warn(`Failed to send overdue alert for filing ${row.id}`);
      }
    }

    this.logger.log(`Overdue alerts: ${alertsSent} sent`);
    return { alertsSent, failures };
  }

  /**
   * Auto-close tasks when a filing reaches APPROVED status.
   * Can be called from returns.service after status transition.
   */
  async closeFilingTask(filingId: string): Promise<void> {
    await this.taskEngine.closeTasksByReference('COMPLIANCE_RETURN', filingId);
  }

  // ── Private helpers ──────────────────────────────────────────

  private isFilingDue(frequency: string, month: number): boolean {
    switch (frequency) {
      case 'MONTHLY':
      case 'MONTHLY_RETURN':
        return true;
      case 'QUARTERLY':
        return [1, 4, 7, 10].includes(month); // Q start months
      case 'HALF_YEARLY':
        return [4, 10].includes(month); // Apr, Oct
      case 'ANNUAL':
      case 'YEARLY':
        return month === 4; // April — fiscal year start
      default:
        return false;
    }
  }

  private buildPeriodLabel(
    frequency: string,
    year: number,
    month: number,
  ): string {
    const monthNames = [
      '',
      'Jan',
      'Feb',
      'Mar',
      'Apr',
      'May',
      'Jun',
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
    ];

    switch (frequency) {
      case 'MONTHLY':
      case 'MONTHLY_RETURN':
        return `${monthNames[month]} ${year}`;
      case 'QUARTERLY': {
        const qMap: Record<number, string> = {
          1: 'Q4',
          4: 'Q1',
          7: 'Q2',
          10: 'Q3',
        };
        return `${qMap[month] ?? 'Q?'} FY${year}-${(year + 1) % 100}`;
      }
      case 'HALF_YEARLY': {
        const half = month <= 9 ? 'H1' : 'H2';
        return `${half} FY${year}-${(year + 1) % 100}`;
      }
      case 'ANNUAL':
      case 'YEARLY':
        return `FY${year}-${(year + 1) % 100}`;
      default:
        return `${monthNames[month] ?? ''} ${year}`;
    }
  }

  private resolvePeriodMonth(frequency: string, month: number): number | null {
    if (frequency === 'MONTHLY' || frequency === 'MONTHLY_RETURN') {
      return month;
    }
    if (frequency === 'QUARTERLY') return month;
    if (frequency === 'HALF_YEARLY') return month;
    return null; // ANNUAL — no month
  }

  private computeDueDate(
    master: {
      frequency: string;
      due_day: number | null;
      category?: string;
      due_date_rule?: string | null;
    },
    year: number,
    month: number,
  ): string | null {
    const dueDay = master.due_day ?? 20;

    switch (master.frequency) {
      case 'MONTHLY':
      case 'MONTHLY_RETURN': {
        // Due in the following month
        const nextMonth = month === 12 ? 1 : month + 1;
        const nextYear = month === 12 ? year + 1 : year;
        return this.toDateString(nextYear, nextMonth, dueDay);
      }
      case 'QUARTERLY': {
        // Due dueDay of month after quarter end
        const qEnd = month + 2; // e.g. Q1 starts Apr → ends Jun → due Jul
        const dueMonth = qEnd >= 12 ? (qEnd % 12) + 1 : qEnd + 1;
        const dueYear = qEnd >= 12 ? year + 1 : year;
        return this.toDateString(dueYear, dueMonth, dueDay);
      }
      case 'HALF_YEARLY': {
        // Due dueDay of month after half end
        const halfEnd = month + 5; // 6 months
        const dueMonth = halfEnd >= 12 ? (halfEnd % 12) + 1 : halfEnd + 1;
        const dueYear = halfEnd >= 12 ? year + 1 : year;
        return this.toDateString(dueYear, dueMonth, dueDay);
      }
      case 'ANNUAL':
      case 'YEARLY':
        if (master.category === 'COMBINED_RETURN') {
          return resolveAnnualMasterDueDate(
            {
              dueDay: master.due_day,
              dueDateRule: master.due_date_rule ?? null,
            },
            year,
          );
        }
        // Due dueDay of month after fiscal year end (March)
        return this.toDateString(year + 1, 4, dueDay);
      default:
        return null;
    }
  }

  private toDateString(year: number, month: number, day: number): string {
    const maxDay = new Date(year, month, 0).getDate();
    const safeDay = Math.min(day, maxDay);
    return `${year}-${String(month).padStart(2, '0')}-${String(safeDay).padStart(2, '0')}`;
  }

  private async findApplicableBranches(
    master: {
      return_code: string;
      applies_to: string;
      state_code: string;
      applicable_for: string;
    },
    scope: AutomationScope = {},
  ): Promise<{ id: string; client_id: string }[]> {
    const conditions: string[] = ['b.isactive = true', 'b.deletedat IS NULL'];
    const params: (string | null)[] = [];
    let paramIdx = 1;

    // State filter
    const normalizedState = this.normalizeStateCode(master.state_code);
    if (normalizedState && normalizedState !== 'ALL') {
      conditions.push(`(
        CASE
          WHEN REPLACE(TRIM(BOTH FROM UPPER(COALESCE(b.statecode, ''))), ' ', '') IN ('TG','TS','TELANGANA','TELANGANASTATE') THEN 'TS'
          WHEN REPLACE(TRIM(BOTH FROM UPPER(COALESCE(b.statecode, ''))), ' ', '') IN ('AP','ANDHRAPRADESH','ANDHRA') THEN 'AP'
          WHEN REPLACE(TRIM(BOTH FROM UPPER(COALESCE(b.statecode, ''))), ' ', '') IN ('TN','TAMILNADU','TAMILNADUSTATE') THEN 'TN'
          WHEN REPLACE(TRIM(BOTH FROM UPPER(COALESCE(b.statecode, ''))), ' ', '') IN ('KA','KARNATAKA') THEN 'KA'
          WHEN REPLACE(TRIM(BOTH FROM UPPER(COALESCE(b.statecode, ''))), ' ', '') IN ('MH','MAHARASHTRA') THEN 'MH'
          WHEN REPLACE(TRIM(BOTH FROM UPPER(COALESCE(b.statecode, ''))), ' ', '') IN ('GJ','GUJARAT') THEN 'GJ'
          WHEN REPLACE(TRIM(BOTH FROM UPPER(COALESCE(b.statecode, ''))), ' ', '') IN ('KL','KERALA') THEN 'KL'
          WHEN REPLACE(TRIM(BOTH FROM UPPER(COALESCE(b.statecode, ''))), ' ', '') IN ('DL','DELHI','NEWDELHI','NCR') THEN 'DL'
          WHEN REPLACE(TRIM(BOTH FROM UPPER(COALESCE(b.statecode, ''))), ' ', '') IN ('RJ','RAJASTHAN') THEN 'RJ'
          WHEN REPLACE(TRIM(BOTH FROM UPPER(COALESCE(b.statecode, ''))), ' ', '') IN ('UP','UTTARPRADESH') THEN 'UP'
          WHEN REPLACE(TRIM(BOTH FROM UPPER(COALESCE(b.statecode, ''))), ' ', '') IN ('MP','MADHYAPRADESH') THEN 'MP'
          WHEN REPLACE(TRIM(BOTH FROM UPPER(COALESCE(b.statecode, ''))), ' ', '') IN ('WB','WESTBENGAL') THEN 'WB'
          WHEN REPLACE(TRIM(BOTH FROM UPPER(COALESCE(b.statecode, ''))), ' ', '') IN ('OD','OR','ORISSA','ODISHA') THEN 'OD'
          WHEN REPLACE(TRIM(BOTH FROM UPPER(COALESCE(b.statecode, ''))), ' ', '') IN ('HR','HARYANA') THEN 'HR'
          WHEN REPLACE(TRIM(BOTH FROM UPPER(COALESCE(b.statecode, ''))), ' ', '') IN ('PB','PUNJAB') THEN 'PB'
          WHEN REPLACE(TRIM(BOTH FROM UPPER(COALESCE(b.statecode, ''))), ' ', '') IN ('BR','BIHAR') THEN 'BR'
          WHEN REPLACE(TRIM(BOTH FROM UPPER(COALESCE(b.statecode, ''))), ' ', '') IN ('JH','JHARKHAND') THEN 'JH'
          WHEN REPLACE(TRIM(BOTH FROM UPPER(COALESCE(b.statecode, ''))), ' ', '') IN ('CG','CT','CHHATTISGARH','CHHATTISGAR') THEN 'CG'
          WHEN REPLACE(TRIM(BOTH FROM UPPER(COALESCE(b.statecode, ''))), ' ', '') IN ('UK','UT','UTTARAKHAND','UTTARANCHAL') THEN 'UK'
          ELSE REPLACE(TRIM(BOTH FROM UPPER(COALESCE(b.statecode, ''))), ' ', '')
        END = $${paramIdx}
      )`);
      params.push(normalizedState);
      paramIdx++;
    }

    // Establishment type filter
    if (master.applicable_for === 'FACTORY') {
      conditions.push(`b.establishment_type = 'FACTORY'`);
    } else if (master.applicable_for === 'ESTABLISHMENT') {
      conditions.push(`b.establishment_type = 'ESTABLISHMENT'`);
    }

    const rows = await scopedRows(
      this.dataSource,
      `SELECT b.id, b.id AS branch_id, b.clientid AS client_id
       FROM client_branches b JOIN clients c ON c.id=b.clientid AND c.is_deleted=false
       WHERE ${conditions.join(' AND ')}
       ORDER BY b.clientid, b.id`,
      params,
      scope,
    );

    return rows;
  }
}
