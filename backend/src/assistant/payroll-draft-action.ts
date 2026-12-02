import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { IsIn, MaxLength } from 'class-validator';
import { CreatePayrollRunDto } from '../payroll/dto/create-payroll-run.dto';
import { PayrollRunsService } from '../payroll/payroll-runs.service';
import { PayrollClientScopeService } from '../payroll/payroll-client-scope.service';
import { PayrollRunEntity } from '../payroll/entities/payroll-run.entity';
import { PayrollRunEmployeeEntity } from '../payroll/entities/payroll-run-employee.entity';
import { PayrollClientAssignmentEntity } from '../payroll/entities/payroll-client-assignment.entity';
import { PayrollInputEntity } from '../payroll/entities/payroll-input.entity';
import { PayrollClientSettings } from '../payroll/entities/payroll-client-settings.entity';
import { PayrollPayslipArchiveEntity } from '../payroll/entities/payroll-payslip-archive.entity';
import { ClientEntity } from '../clients/entities/client.entity';
import { EmployeeEntity } from '../employees/entities/employee.entity';
import { LeaveLedgerEntity } from '../ess/entities/leave-ledger.entity';
import { LeaveBalanceEntity } from '../ess/entities/leave-balance.entity';
import { isTestPayrollRecord } from '../payroll/payroll-operational-records';
import {
  ActionActor,
  ActionAdapter,
  ActionPreview,
  ActionResult,
} from './assistant-actions';
import { currentUser } from './helpdesk-actions';
import { revisionOf, strictActionInput } from './governance-actions';

class DraftInput extends CreatePayrollRunDto {
  @IsIn(['ACTUAL', 'TEST']) recordScope: string;
  @MaxLength(200) declare title: string;
}
/** Bind all existing domain repositories to the confirmation transaction. */
export function payrollRunsInTransaction(tx: EntityManager) {
  const clients = tx.getRepository(ClientEntity),
    assignments = tx.getRepository(PayrollClientAssignmentEntity);
  return new PayrollRunsService(
    tx.getRepository(PayrollRunEntity),
    tx.getRepository(PayrollRunEmployeeEntity),
    assignments,
    clients,
    tx.getRepository(EmployeeEntity),
    tx.getRepository(PayrollInputEntity),
    tx.getRepository(PayrollClientSettings),
    tx.getRepository(PayrollPayslipArchiveEntity),
    tx.getRepository(LeaveLedgerEntity),
    tx.getRepository(LeaveBalanceEntity),
    new PayrollClientScopeService(clients, assignments),
  );
}
export class PayrollDraftAction implements ActionAdapter<EntityManager> {
  readonly name = 'payroll.create-draft';
  validate(raw: unknown) {
    const input = strictActionInput(DraftInput, raw);
    if (
      !input.title?.trim() ||
      !input.employeeIds?.length ||
      !input.payrollCategory
    )
      throw new BadRequestException(
        'Provide a title, payroll category and explicit employee selection',
      );
    if (isTestPayrollRecord(input.title) !== (input.recordScope === 'TEST'))
      throw new BadRequestException(
        'Test payroll must use a TEST ONLY title; actual payroll must not',
      );
    return input;
  }
  async authorize(tx: EntityManager, actor: ActionActor) {
    if (!['PAYROLL', 'ADMIN'].includes((await currentUser(tx, actor)).roleCode))
      throw new ForbiddenException('Payroll or Admin access required');
  }
  private async prepare(
    tx: EntityManager,
    actor: ActionActor,
    input: DraftInput,
    lock: boolean,
  ) {
    const user = await currentUser(tx, actor);
    const [client] = await tx.query(
      'SELECT id FROM clients WHERE id=$1 AND is_deleted=false',
      [input.clientId],
    );
    if (!client) throw new BadRequestException('Active client required');
    if (
      input.branchId &&
      !(
        await tx.query(
          'SELECT id FROM client_branches WHERE id=$1 AND clientid=$2 AND isactive=true AND isdeleted=false',
          [input.branchId, input.clientId],
        )
      ).length
    )
      throw new BadRequestException('Branch is outside this client');
    const service = payrollRunsInTransaction(tx);
    let draft = await service.createPayrollRun(user, input, true);
    if (lock) {
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        `assistant-payroll-create:${input.clientId}:${input.branchId || 'ALL'}:${input.periodYear}:${input.periodMonth}:${input.payrollCategory}`,
      ]);
      await tx.query(
        'SELECT id FROM employees WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE',
        [input.employeeIds],
      );
      draft = await service.createPayrollRun(user, input, true);
    }
    return draft;
  }
  async preview(
    tx: EntityManager,
    raw: unknown,
    lock: boolean,
    actor?: ActionActor,
  ): Promise<ActionPreview> {
    if (!actor) throw new ForbiddenException('Sign in again');
    const input = this.validate(raw),
      draft = await this.prepare(tx, actor, input, lock);
    // People confirm names, not ids: an id cannot be checked by eye.
    const [client] = await tx.query(
      'SELECT client_name FROM clients WHERE id=$1',
      [input.clientId],
    );
    const [branch] = input.branchId
      ? await tx.query('SELECT branchname FROM client_branches WHERE id=$1', [
          input.branchId,
        ])
      : [];
    return {
      summary: `Create payroll draft: ${input.title}`,
      revision: revisionOf(draft),
      changes: [
        {
          label: 'Client',
          before: '',
          after: client?.client_name || input.clientId,
        },
        {
          label: 'Branch',
          before: '',
          after: input.branchId
            ? branch?.branchname || input.branchId
            : 'All selected employee branches',
        },
        {
          label: 'Period',
          before: '',
          after: `${input.periodYear}-${String(input.periodMonth).padStart(2, '0')}`,
        },
        { label: 'Category', before: '', after: input.payrollCategory! },
        { label: 'Employees', before: '0', after: String(draft.employeeCount) },
        { label: 'Record scope', before: '', after: input.recordScope },
        {
          label: 'Status',
          before: 'Not created',
          after: 'DRAFT — not calculated, approved or paid',
        },
      ],
    };
  }
  async execute(
    tx: EntityManager,
    actor: ActionActor,
    raw: unknown,
  ): Promise<ActionResult> {
    const input = this.validate(raw);
    const draft = await payrollRunsInTransaction(tx).createPayrollRun(
      await currentUser(tx, actor),
      input,
    );
    return {
      status: 'COMPLETED',
      summary: `Payroll draft created with ${draft.employeeCount} employees. Calculation and approval remain separate.`,
      recordIds: [draft.id],
    };
  }
}
