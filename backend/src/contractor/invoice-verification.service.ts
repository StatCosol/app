import { ServiceEntitlementsService } from '../service-entitlements/service-entitlements.service';
import { PayrollClientSettings } from '../payroll/entities/payroll-client-settings.entity';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { AccessScopeService, ReqUser } from '../access/access-scope.service';
import { actualContractorDocumentSql } from '../common/actual-records';
import { ContractorPayrollWorkflowService } from './contractor-payroll-workflow.service';
import { workingDaysInMonth } from './contractor-working-days';

const types =
  "'CONTRACTOR_BILL','INVOICE','CONTRACTOR_INVOICE','MUSTER_ROLL','MUSTER_ROLL_REGISTER','ATTENDANCE','ATTENDANCE_REGISTER','WAGE_CUM_MUSTER','WAGE_REGISTER'";
const sql = `WITH pairs AS (
 SELECT branch_id,contractor_user_id FROM branch_contractor WHERE client_id=$1
 UNION
 SELECT branch_id,contractor_user_id FROM contractor_payroll_versions WHERE client_id=$1 AND period_month=$2 AND is_current
 UNION SELECT branch_id,contractor_user_id FROM contractor_attendance_batches WHERE client_id=$1 AND period_month=$2 AND is_current
 UNION SELECT branch_id,contractor_user_id FROM contractor_documents d WHERE d.client_id=$1 AND d.doc_month=$2 AND d.uploaded_by_user_id=d.contractor_user_id AND d.doc_type IN (${types}) AND ${actualContractorDocumentSql('d')}
)
SELECT k.*,b.branchname AS branch,u.name AS contractor,v.id,v.version,v.status AS payroll,v.rows_snapshot AS workers,
 a.id AS batch,a.status AS attendance,a.source,a.source_document_id,a.approved_rows_snapshot AS roster,
 (SELECT jsonb_agg(jsonb_build_object('id',d.id,'name',d.file_name,'path',d.file_path,'kind',d.doc_type,'status',d.status,'created',d.created_at,'proof',md5(d.id::text || ':' || d.file_path),'comparison',(SELECT pc.result->>'status' FROM payroll_document_checks pc WHERE pc.document_id=d.id AND pc.file_path=d.file_path AND pc.payroll_version_id=v.id ORDER BY pc.created_at DESC LIMIT 1)) ORDER BY d.created_at DESC,d.id DESC)
 FROM contractor_documents d WHERE d.client_id=$1 AND d.doc_month=$2 AND d.branch_id=k.branch_id AND d.contractor_user_id=k.contractor_user_id AND d.uploaded_by_user_id=k.contractor_user_id AND d.doc_type IN (${types}) AND ${actualContractorDocumentSql('d')}) AS files,
 (SELECT jsonb_agg(jsonb_build_object('id',e.id,'at',e.created_at,'role',e.actor_role,'action',e.action,'details',e.reason::jsonb) ORDER BY e.created_at DESC,e.id DESC)
 FROM contractor_payroll_events e WHERE e.version_id=v.id AND e.action IN ('BILL_SUBMITTED','BILL_RETURNED','BILL_APPROVED')) AS history
 FROM pairs k JOIN client_branches b ON b.id=k.branch_id AND b.clientid=$1 JOIN users u ON u.id=k.contractor_user_id
 LEFT JOIN contractor_payroll_versions v ON v.client_id=$1 AND v.period_month=$2 AND v.is_current AND v.branch_id=k.branch_id AND v.contractor_user_id=k.contractor_user_id
 LEFT JOIN contractor_attendance_batches a ON a.client_id=$1 AND a.period_month=$2 AND a.is_current AND a.branch_id=k.branch_id AND a.contractor_user_id=k.contractor_user_id
 WHERE ($3::uuid[] IS NULL OR k.branch_id=ANY($3::uuid[])) AND ($4::uuid IS NULL OR k.contractor_user_id=$4) AND ($5::uuid IS NULL OR v.id=$5)
 ORDER BY b.branchname,u.name`;
type FileRow = {
  proof?: string;
  comparison?: string;
  id: string;
  name: string;
  path: string;
  kind: string;
  status: string;
};
export type BillInput = {
  clientId: string;
  periodMonth: string;
  revision: string;
  action: string;
  reference?: string;
  subtotal?: number;
  wages?: number;
  checked?: boolean;
  note?: string;
};
const hash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
const paise = (value: unknown) => Math.round(Number(value) * 100);
const valid = (value: unknown) =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value < 1e11 &&
  paise(value) / 100 === value;
// Database decimals can arrive as strings. Never coerce blank or boolean inputs to zero.
const validSource = (value: unknown) =>
  (typeof value === 'number' ||
    (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim()))) &&
  Number.isFinite(Number(value)) &&
  Number(value) >= 0;
const code = (s: unknown) =>
  String(typeof s === 'string' || typeof s === 'number' ? s : '')
    .trim()
    .toUpperCase();
export function verifyBill(row: any, month: string, role: string) {
  const divisor = workingDaysInMonth(month);
  const files: FileRow[] = row.files || [];
  const bill = files.find((f) =>
    ['CONTRACTOR_BILL', 'INVOICE', 'CONTRACTOR_INVOICE'].includes(f.kind),
  );
  const attendance = files.find((f) =>
    [
      'MUSTER_ROLL',
      'MUSTER_ROLL_REGISTER',
      'ATTENDANCE',
      'ATTENDANCE_REGISTER',
      'WAGE_CUM_MUSTER',
    ].includes(f.kind),
  );
  const issues: string[] = [];
  if (['RETURNED', 'REOPENED'].includes(row.payroll))
    issues.push('Recalculate returned payroll before approval');
  for (const [label, file] of [
    ['Invoice', bill],
    ['Attendance', attendance],
  ] as const) {
    if (!file?.path) issues.push(label + ' upload missing');
    else if (
      !['APPROVED', 'PENDING_REVIEW', 'UPLOADED', 'PENDING'].includes(
        file.status,
      )
    )
      issues.push(label + ' file needs replacement');
    if (file?.comparison === 'NC')
      issues.push(label + ' failed document comparison');
  }
  if (!row.id || !row.workers?.length)
    issues.push('Calculate contractor payroll first');
  if (row.attendance !== 'APPROVED' || !row.roster?.length)
    issues.push('Branch attendance approval required');
  else if (row.source !== 'SYSTEM' && row.source_document_id !== attendance?.id)
    issues.push('Attendance upload differs from approved source');
  const roster = new Map<string, any>();
  for (const r of row.roster || []) {
    const key = code(r.employee_code);
    if (!key || roster.has(key))
      issues.push('Missing or duplicate attendance code ' + key);
    roster.set(key, r);
  }
  let gross = 0,
    total = 0,
    priced = !!row.workers?.length;
  const seen = new Set<string>();
  const workers = (row.workers || []).map((w: any) => {
    const key = code(w.employeeCode),
      r = roster.get(key),
      c = w.calculationSnapshot;
    const flags: string[] = [];
    if (!key || seen.has(key)) flags.push('Missing or duplicate worker code');
    seen.add(key);
    if (!r) flags.push('Missing approved attendance');
    else if (
      !validSource(r.days_worked) ||
      !validSource(w.daysWorked) ||
      Number(r.days_worked) !== Number(w.daysWorked) ||
      Number(w.daysWorked) > divisor ||
      Number(w.daysWorked) < 0
    )
      flags.push('Check paid days');
    if (
      r &&
      (!validSource(r.ot_hours ?? 0) || !validSource(c?.overtimeHours ?? 0))
    )
      flags.push('Invalid overtime hours');
    else if (r && Number(r.ot_hours ?? 0) !== Number(c?.overtimeHours ?? 0))
      flags.push('Overtime differs');
    if (c?.monthDivisor !== divisor) flags.push('Check working-day divisor');
    if (w.matchStatus !== 'MATCHED')
      flags.push(w.mismatchReason || 'Check quotation');
    if (Number(c?.sundayWork?.amount) > 0)
      flags.push('Sunday extra requires reconciliation');
    const amount = c?.result?.billingTotal;
    if (!valid(amount) || !c?.quotationId) {
      flags.push('Missing contract charge');
      priced = false;
    } else total += paise(amount);
    if (!validSource(w.grossWage) || !valid(Number(w.grossWage)))
      flags.push('Invalid wage');
    else gross += paise(w.grossWage);
    if (flags.length) issues.push(key + ' — ' + flags.join(', '));
    return {
      code: key,
      name: w.employeeName,
      days: w.daysWorked,
      approvedDays: r?.days_worked,
      wage: w.grossWage,
      charge: amount,
      flags,
    };
  });
  for (const key of roster.keys())
    if (!seen.has(key)) issues.push(key + ' missing from payroll');
  const wageFile = files.find((f) => f.kind === 'WAGE_REGISTER');
  if (wageFile?.comparison === 'NC')
    issues.push('Wage register failed document comparison');
  const history = row.history || [],
    last = history[0];
  const fingerprint = hash([
    ['RETURNED', 'REOPENED'].includes(row.payroll),
    row.id,
    row.workers,
    row.batch,
    row.attendance,
    row.source,
    row.source_document_id,
    row.roster,
    files,
  ]);
  const stale = !!last && last.details.fingerprint !== fingerprint;
  const status = stale
    ? 'Changed'
    : (
        {
          BILL_APPROVED: 'Approved',
          BILL_RETURNED: 'Correction',
          BILL_SUBMITTED: 'Submitted',
        } as Record<string, string>
      )[last?.action] || 'Draft';
  const declared = last?.details;
  const expected = priced ? total / 100 : null;
  const variance =
    declared && priced ? (paise(declared.subtotal) - total) / 100 : null;
  const wageVariance = declared ? (paise(declared.wages) - gross) / 100 : null;
  if (variance) issues.push('Pre-tax invoice differs from contract charges');
  if (wageVariance) issues.push('Wage portion differs from gross wages');
  const canSubmit =
    role === 'CONTRACTOR' &&
    !!row.id &&
    !!bill?.path &&
    !!attendance?.path &&
    ['Draft', 'Correction', 'Changed'].includes(status);
  const canReturn = role === 'CRM' && status === 'Submitted';
  return {
    id: row.id,
    branchId: row.branch_id,
    contractorId: row.contractor_user_id,
    branch: row.branch,
    contractor: row.contractor || 'Unnamed contractor',
    billProof: bill?.proof,
    month,
    divisor,
    version: row.version,
    payroll: row.payroll,
    attendance: row.attendance,
    files,
    workers,
    history,
    status,
    issues,
    expected,
    gross: gross / 100,
    variance,
    wageVariance,
    fingerprint,
    revision: hash([fingerprint, last?.id]),
    canSubmit,
    canReturn,
    canApprove: canReturn && !issues.length,
  };
}

@Injectable()
export class InvoiceVerificationService {
  constructor(
    private db: DataSource,
    private scope: AccessScopeService,
    private workflow: ContractorPayrollWorkflowService,
    private entitlements: ServiceEntitlementsService,
  ) {}
  async list(
    user: ReqUser,
    clientId: string,
    month: string,
    manager: EntityManager = this.db.manager,
    id?: string,
  ) {
    workingDaysInMonth(month);
    if (
      !clientId ||
      !['CLIENT', 'BRANCH_DESK', 'CRM', 'CONTRACTOR'].includes(user.roleCode)
    )
      throw new ForbiddenException();
    await this.scope.assertClientAllowed(user, clientId);
    const scope = await this.scope.getScope(user);
    if (scope.level === 'branches') {
      const allowed = await this.entitlements.hasAnyModule(clientId, [
        'CONTRACTOR_AUDIT',
        'CONTRACTOR_DOCUMENTS',
      ]);
      if (!allowed) {
        await this.entitlements.assertModule(clientId, 'PAYROLL');
        const row = await manager.findOneBy(PayrollClientSettings, {
          clientId,
        });
        if (row?.settings?.allowBranchPayrollAccess !== true)
          throw new ForbiddenException('Branch invoice access is not enabled');
      }
    }
    const branches = scope.level === 'branches' ? scope.branchIds || [] : null;
    const rows = await manager.query(sql, [
      clientId,
      month,
      branches,
      user.roleCode === 'CONTRACTOR' ? user.id : null,
      id || null,
    ]);
    return rows.map((row: any) => verifyBill(row, month, user.roleCode));
  }
  async act(user: ReqUser, id: string, input: BillInput) {
    const { clientId, periodMonth, action, revision } = input;
    const note = typeof input.note === 'string' ? input.note.trim() : '';
    if (note.length > 1000) throw new BadRequestException('Shorten the remark');
    const [initial] = await this.list(
      user,
      clientId,
      periodMonth,
      this.db.manager,
      id,
    );
    if (!initial) throw new ForbiddenException();
    return this.db.transaction(async (manager) => {
      await this.workflow.lock(manager, {
        client_id: clientId,
        branch_id: initial.branchId,
        contractor_user_id: initial.contractorId,
        period_month: periodMonth,
      });
      await manager.query(
        'SELECT id FROM contractor_attendance_batches WHERE client_id=$1 AND branch_id=$2 AND contractor_user_id=$3 AND period_month=$4 AND is_current FOR SHARE',
        [clientId, initial.branchId, initial.contractorId, periodMonth],
      );
      await manager.query(
        'SELECT id FROM contractor_documents WHERE client_id=$1 AND branch_id=$2 AND contractor_user_id=$3 AND doc_month=$4 FOR SHARE',
        [clientId, initial.branchId, initial.contractorId, periodMonth],
      );
      // Reuse the authorized pair on the transaction connection after taking the lock.
      const [locked] = await manager.query(sql, [
        clientId,
        periodMonth,
        [initial.branchId],
        initial.contractorId,
        id,
      ]);
      const item = locked && verifyBill(locked, periodMonth, user.roleCode);
      if (!item || revision !== item.revision)
        throw new ConflictException(
          'Invoice changed. Refresh before continuing.',
        );
      const previous = item.history[0]?.details;
      let details = previous;
      if (action === 'submit' && item.canSubmit) {
        const reference =
          typeof input.reference === 'string' ? input.reference.trim() : '';
        if (
          !reference ||
          reference.length > 100 ||
          !valid(input.subtotal) ||
          !valid(input.wages)
        )
          throw new BadRequestException(
            'Enter a reference and non-negative amounts with up to two decimal places',
          );
        details = {
          reference,
          billProof: item.billProof,
          subtotal: input.subtotal,
          wages: input.wages,
        };
      } else if (action === 'return' && item.canReturn) {
        if (!note)
          throw new BadRequestException('Enter the correction required');
      } else if (
        action !== 'approve' ||
        !item.canApprove ||
        input.checked !== true
      )
        throw new ForbiddenException(
          'Action unavailable. Check discrepancies and permissions.',
        );
      const fingerprint = item.fingerprint;
      await manager.query(
        'INSERT INTO contractor_payroll_events (version_id,actor_id,actor_role,action,reason) VALUES ($1,$2,$3,$4,$5)',
        [
          id,
          user.id,
          user.roleCode,
          action === 'submit'
            ? 'BILL_SUBMITTED'
            : action === 'return'
              ? 'BILL_RETURNED'
              : 'BILL_APPROVED',
          JSON.stringify({ ...details, note, fingerprint }),
        ],
      );
      return { ok: true };
    });
  }
}
