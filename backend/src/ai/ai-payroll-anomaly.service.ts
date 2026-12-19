import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import { AiPayrollAnomalyEntity } from './entities/ai-payroll-anomaly.entity';
import { AiCoreService } from './ai-core.service';

@Injectable()
export class AiPayrollAnomalyService {
  constructor(
    @InjectRepository(AiPayrollAnomalyEntity)
    private readonly anomalyRepo: Repository<AiPayrollAnomalyEntity>,
    private readonly dataSource: DataSource,
    private readonly _aiCore: AiCoreService,
  ) {}

  /** Check current employee data, optionally restricted to a run's members. */
  async detectAnomalies(
    clientId: string,
    payrollRunId?: string,
    /** persist:false = return findings without saving (payroll pre-check). */
    options: { persist?: boolean } = {},
  ): Promise<AiPayrollAnomalyEntity[]> {
    const [client] = await this.dataSource.query(
      'SELECT id FROM clients WHERE id = $1 AND is_deleted = false',
      [clientId],
    );
    if (!client) throw new NotFoundException('Company not found');

    let runId: string | null = null;
    if (payrollRunId) {
      const [run] = await this.dataSource.query(
        'SELECT id FROM payroll_runs WHERE id = $1 AND client_id = $2',
        [payrollRunId, clientId],
      );
      if (!run) {
        throw new BadRequestException(
          'Payroll run does not belong to the selected company',
        );
      }
      runId = run.id;
    }

    const runScope = `AND ($2::uuid IS NULL OR EXISTS (
      SELECT 1 FROM payroll_run_employees pre
      WHERE pre.run_id = $2 AND pre.client_id = e.client_id
        AND (pre.employee_id = e.id OR
          (pre.employee_id IS NULL AND pre.employee_code = e.employee_code))
    ))`;
    const anomalies: Partial<AiPayrollAnomalyEntity>[] = [];
    // Salary amounts belong to the selected run, not nonexistent employee-master
    // columns. With no selected run, unknown salary components remain NULL.
    const salaryJoin = `LEFT JOIN LATERAL (
      SELECT MAX(cv.amount::numeric) FILTER (WHERE cv.component_code='BASIC') AS basic_salary,
             MAX(cv.amount::numeric) FILTER (WHERE cv.component_code='GROSS') AS gross_salary
      FROM payroll_run_employees re
      JOIN payroll_run_component_values cv ON cv.run_employee_id=re.id AND cv.run_id=re.run_id
      WHERE re.run_id=$2::uuid AND re.client_id=e.client_id
        AND (re.employee_id=e.id OR (re.employee_id IS NULL AND re.employee_code=e.employee_code))
    ) salary ON true`;

    // 1. Low earned-basic review; statutory wage checks live in payroll precheck.
    const minWageViolations = await this.dataSource.query(
      `
      SELECT e.id as employee_id, e.name, salary.basic_salary, salary.gross_salary,
             b.id as branch_id, b.statecode
      FROM employees e
      ${salaryJoin}
      LEFT JOIN client_branches b ON b.id = e.branch_id
      WHERE e.client_id = $1 AND e.is_active = TRUE
        ${runScope}
        AND salary.basic_salary IS NOT NULL AND salary.basic_salary < 8000
    `,
      [clientId, runId],
    );

    for (const emp of minWageViolations) {
      anomalies.push({
        clientId,
        branchId: emp.branch_id,
        employeeId: emp.employee_id,
        payrollRunId: runId,
        anomalyType: 'LOW_BASIC_REVIEW',
        severity: 'LOW',
        description: `Employee ${emp.name} — earned basic in the selected run is ₹${emp.basic_salary}. Review payable days and salary breakup; this is not a statutory minimum-wage determination.`,
        details: {
          employeeName: emp.name,
          basicSalary: emp.basic_salary,
          state: emp.statecode,
        },
        recommendation:
          'Use the applicable published rate and payable days in the deterministic minimum-wage precheck before deciding whether any adjustment is required.',
      });
    }

    // 2. PF wage-base mismatch against statutory employee details
    const pfMismatches = await this.dataSource.query(
      `
      SELECT e.id as employee_id, e.name,
             salary.basic_salary,
             esd.pf_uan, esd.pf_member_id, esd.pf_wages,
             esd.pf_wages AS employee_pf_contribution,
             salary.basic_salary AS employer_pf_contribution,
             b.id as branch_id
      FROM employees e
      ${salaryJoin}
      LEFT JOIN employee_statutory esd ON esd.employee_id = e.id AND esd.client_id = e.client_id
      LEFT JOIN client_branches b ON b.id = e.branch_id
      WHERE e.client_id = $1 AND e.is_active = TRUE
        ${runScope}
        AND e.pf_applicable IS NOT FALSE
        AND esd.pf_wages IS NOT NULL
        AND salary.basic_salary IS NOT NULL
        AND ABS(esd.pf_wages::numeric - salary.basic_salary::numeric) > 100
    `,
      [clientId, runId],
    );

    for (const emp of pfMismatches) {
      anomalies.push({
        clientId,
        branchId: emp.branch_id,
        employeeId: emp.employee_id,
        payrollRunId: runId,
        anomalyType: 'PF_WAGE_BASE_REVIEW',
        severity: 'MEDIUM',
        description: `Employee ${emp.name} — registered PF wages ₹${emp.employee_pf_contribution} differ from earned basic ₹${emp.employer_pf_contribution}. These are wage bases, not employee/employer contributions; check proration and covered allowances.`,
        details: {
          registeredPfWages: emp.employee_pf_contribution,
          earnedBasic: emp.employer_pf_contribution,
          basicSalary: emp.basic_salary,
          deviation: Math.abs(
            emp.employee_pf_contribution - emp.employer_pf_contribution,
          ),
        },
        recommendation:
          'Review the registered wage basis against this run; use the deterministic contribution checks for actual PF deductions.',
      });
    }

    // 3. Salary composition review (not a month-over-month change).
    const salarySpikes = await this.dataSource.query(
      `
      SELECT e.id as employee_id, e.name,
             salary.basic_salary, salary.gross_salary,
             b.id as branch_id
      FROM employees e
      ${salaryJoin}
      LEFT JOIN client_branches b ON b.id = e.branch_id
      WHERE e.client_id = $1 AND e.is_active = TRUE
        ${runScope}
        AND salary.gross_salary IS NOT NULL AND salary.gross_salary > 0
        AND salary.basic_salary IS NOT NULL
        AND (salary.basic_salary::numeric / NULLIF(salary.gross_salary::numeric, 0)) < 0.3
    `,
      [clientId, runId],
    );

    for (const emp of salarySpikes) {
      anomalies.push({
        clientId,
        branchId: emp.branch_id,
        employeeId: emp.employee_id,
        anomalyType: 'SUSPICIOUS_SALARY_STRUCTURE',
        payrollRunId: runId,
        severity: 'MEDIUM',
        description: `Employee ${emp.name} — earned basic (₹${emp.basic_salary}) is less than 30% of earned gross (₹${emp.gross_salary}) in this run. Review the component breakup and proration; this ratio alone does not establish a compliance violation.`,
        details: {
          basicSalary: emp.basic_salary,
          grossSalary: emp.gross_salary,
          basicPercent: Math.round((emp.basic_salary / emp.gross_salary) * 100),
        },
        recommendation:
          'Review the saved salary structure and covered allowances. Use the deterministic PF calculation checks to assess the deduction.',
      });
    }

    // 4. Employees without PF/ESI registration
    const unregistered = await this.dataSource.query(
      `
      SELECT e.id as employee_id, e.name,
             e.pf_applicable, e.esi_applicable,
             COALESCE(NULLIF(TRIM(esd.pf_uan), ''), NULLIF(TRIM(esd.pf_member_id), ''),
                      NULLIF(TRIM(e.uan), ''), snapshot.uan) AS pf_number,
             COALESCE(NULLIF(TRIM(esd.esi_ip_number), ''), NULLIF(TRIM(e.esic), ''),
                      snapshot.esic) AS esi_number,
             e.date_of_joining, b.id as branch_id
      FROM employees e
      LEFT JOIN LATERAL (
        SELECT MAX(NULLIF(TRIM(pre.uan), '')) AS uan,
               MAX(NULLIF(TRIM(pre.esic), '')) AS esic
        FROM payroll_run_employees pre
        WHERE pre.run_id = $2::uuid AND pre.client_id = e.client_id
          AND (pre.employee_id = e.id OR
            (pre.employee_id IS NULL AND pre.employee_code = e.employee_code))
      ) snapshot ON true
      LEFT JOIN employee_statutory esd ON esd.employee_id = e.id AND esd.client_id = e.client_id
      LEFT JOIN client_branches b ON b.id = e.branch_id
      WHERE e.client_id = $1 AND e.is_active = TRUE
        ${runScope}
        AND e.date_of_joining < NOW() - INTERVAL '30 days'
        AND (e.pf_applicable IS NOT FALSE OR e.esi_applicable IS NOT FALSE)
    `,
      [clientId, runId],
    );

    for (const emp of unregistered) {
      const missing: string[] = [];
      if (emp.pf_applicable !== false && !emp.pf_number) missing.push('PF');
      if (emp.esi_applicable !== false && !emp.esi_number) missing.push('ESI');
      if (!missing.length) continue;
      anomalies.push({
        clientId,
        branchId: emp.branch_id,
        employeeId: emp.employee_id,
        anomalyType: 'MISSING_STATUTORY_REGISTRATION',
        payrollRunId: runId,
        severity: 'HIGH',
        description: `Employee ${emp.name} — Missing ${missing.join(' & ')} registration. Joined ${emp.date_of_joining?.toISOString?.()?.split('T')[0] || 'over 30 days ago'}.`,
        details: {
          missingRegistrations: missing,
          dateOfJoining: emp.date_of_joining,
        },
        recommendation: `Verify ${missing.join(' and ')} applicability and enter the missing registration details if covered.`,
      });
    }

    if (options.persist === false) {
      return anomalies.map((anomaly) => this.anomalyRepo.create(anomaly));
    }

    // Keep ownership valid through commit without locking during the scans.
    // FOR SHARE also blocks non-key updates such as a client's soft-delete flag.
    return this.dataSource.transaction('READ COMMITTED', async (manager) => {
      const [currentClient] = await manager.query(
        'SELECT id FROM clients WHERE id = $1 AND is_deleted = false FOR SHARE',
        [clientId],
      );
      if (!currentClient) throw new NotFoundException('Company not found');

      if (runId) {
        const [currentRun] = await manager.query(
          'SELECT id FROM payroll_runs WHERE id = $1 AND client_id = $2 FOR SHARE',
          [runId, clientId],
        );
        if (!currentRun) {
          throw new BadRequestException(
            'Payroll run does not belong to the selected company',
          );
        }
      }

      if (anomalies.length === 0) return [];
      const repo = manager.getRepository(AiPayrollAnomalyEntity);
      return repo.save(anomalies.map((anomaly) => repo.create(anomaly)));
    });
  }

  /** List anomalies for a client */
  async listAnomalies(
    clientId: string,
    filters?: { status?: string; anomalyType?: string },
    limit = 100,
  ): Promise<AiPayrollAnomalyEntity[]> {
    const qb = this.anomalyRepo
      .createQueryBuilder('a')
      .where('a.clientId = :clientId', { clientId });
    if (filters?.status)
      qb.andWhere('a.status = :status', { status: filters.status });
    if (filters?.anomalyType)
      qb.andWhere('a.anomalyType = :anomalyType', {
        anomalyType: filters.anomalyType,
      });
    return qb.orderBy('a.detectedAt', 'DESC').take(limit).getMany();
  }

  /** Resolve an anomaly */
  async getAnomaly(id: string): Promise<AiPayrollAnomalyEntity> {
    const anomaly = await this.anomalyRepo.findOneBy({ id });
    if (!anomaly) throw new NotFoundException('Anomaly not found');
    return anomaly;
  }

  async resolveAnomaly(
    id: string,
    resolvedBy: string,
    status: 'RESOLVED' | 'FALSE_POSITIVE',
    notes?: string,
  ): Promise<AiPayrollAnomalyEntity> {
    const anomaly = await this.anomalyRepo.findOneOrFail({ where: { id } });
    anomaly.status = status;
    anomaly.resolvedBy = resolvedBy;
    anomaly.resolvedAt = new Date();
    if (notes) anomaly.resolutionNotes = notes;
    return this.anomalyRepo.save(anomaly);
  }

  /** Get anomaly summary counts */
  async getAnomalySummary(clientId: string): Promise<any> {
    const result = await this.dataSource.query(
      `
      SELECT
        COUNT(*) as total,
        COUNT(*) FILTER (WHERE status = 'OPEN') as open,
        COUNT(*) FILTER (WHERE severity = 'HIGH' AND status = 'OPEN') as high_open,
        COUNT(*) FILTER (WHERE severity = 'CRITICAL' AND status = 'OPEN') as critical_open,
        COUNT(DISTINCT anomaly_type) as unique_types
      FROM ai_payroll_anomalies
      WHERE client_id = $1
    `,
      [clientId],
    );
    return result[0] || {};
  }
}
