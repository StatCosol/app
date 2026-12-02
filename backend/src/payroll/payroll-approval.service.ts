import {
  Injectable,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository, EntityManager } from 'typeorm';
import { withPayrollRunLock } from './engine/payroll-period-lock';
import { PayrollRunEntity } from './entities/payroll-run.entity';
import { PayrollProcessingService } from './payroll-processing.service';
import { AccessScopeService, ReqUser } from '../access/access-scope.service';
import { PayrollPrecheckService } from './precheck/payroll-precheck.service';

/**
 * Payroll Approval Workflow
 *
 * Status flow: DRAFT → PROCESSED → SUBMITTED → APPROVED / REJECTED
 *
 * - Payroll processor (PAYROLL role) processes and submits
 * - Approver (CCO role) approves or rejects with comments
 * - Rejected runs can be reprocessed and resubmitted
 */
@Injectable()
export class PayrollApprovalService {
  constructor(
    @InjectRepository(PayrollRunEntity)
    private readonly runRepo: Repository<PayrollRunEntity>,
    private readonly processingSvc: PayrollProcessingService,
    private readonly access: AccessScopeService,
    private readonly ds: DataSource,
    @Optional() private readonly precheck?: PayrollPrecheckService,
  ) {}

  /** The assistant's saved proposal and payroll decision commit together. */
  async confirmedTransition(
    user: ReqUser,
    runId: string,
    action: 'SUBMIT' | 'APPROVE' | 'REJECT' | 'REVERT',
    remarks: string,
    manager: EntityManager,
    previewOnly: boolean,
  ) {
    if (!manager.queryRunner?.isTransactionActive)
      throw new BadRequestException('An active transaction is required');
    const roles = {
      SUBMIT: ['PAYROLL', 'ADMIN', 'CLIENT'],
      APPROVE: ['CCO'],
      REJECT: ['CCO'],
      REVERT: ['PAYROLL', 'ADMIN', 'CCO'],
    };
    if (!roles[action]?.includes(user.roleCode))
      throw new ForbiddenException('Role cannot perform this payroll decision');
    const [lock] = await manager.query(
      'SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired',
      [`payroll-run:${runId.replace(/-/g, '').toLowerCase()}`],
    );
    if (!lock?.acquired)
      throw new BadRequestException(
        'Another payroll operation is processing this run',
      );
    if (action === 'SUBMIT')
      return this.submitUnderLock(
        runId,
        user.userId,
        user,
        manager,
        previewOnly,
      );
    if (action === 'APPROVE')
      return this.approveUnderLock(
        runId,
        user.userId,
        remarks,
        user,
        manager,
        previewOnly,
      );
    if (action === 'REJECT')
      return this.rejectUnderLock(
        runId,
        user.userId,
        remarks,
        user,
        manager,
        previewOnly,
      );
    return this.revertUnderLock(runId, user, manager, previewOnly);
  }

  /** Submit a processed run for approval */
  async submitForApproval(
    runId: string,
    submittedByUserId: string,
    user?: ReqUser,
  ) {
    return withPayrollRunLock(this.ds, runId, () =>
      this.submitUnderLock(runId, submittedByUserId, user),
    );
  }

  private async submitUnderLock(
    runId: string,
    submittedByUserId: string,
    user?: ReqUser,
    manager?: EntityManager,
    previewOnly = false,
  ) {
    const run = await this.findRun(runId, manager);
    if (user) await this.access.assertClientAllowed(user, run.clientId);

    if (run.status !== 'PROCESSED') {
      throw new BadRequestException(
        `Cannot submit: run is "${run.status}". Only PROCESSED runs can be submitted.`,
      );
    }

    // Pre-submit gate: leave & OT validations must be clean. Any unresolved
    // mismatch (attendance leave ≠ ESS approved, or sheet OT ≠ branch/ESS OT)
    // blocks submission with a clear, actionable message.
    const [leaveVal, otVal] = await Promise.all([
      this.processingSvc.leaveValidation(runId),
      this.processingSvc.otValidation(runId),
    ]);
    const leaveMismatches = (leaveVal?.rows ?? []).filter(
      (r: any) => r.status && r.status !== 'OK',
    );
    const otMismatches = (otVal?.rows ?? []).filter(
      (r: any) => r.status && r.status !== 'OK',
    );
    if (leaveMismatches.length || otMismatches.length) {
      const parts: string[] = [];
      if (leaveMismatches.length) {
        const sample = leaveMismatches
          .slice(0, 5)
          .map((r: any) => r.empCode)
          .join(', ');
        parts.push(
          `${leaveMismatches.length} leave mismatch(es)${leaveMismatches.length > 5 ? ` (e.g. ${sample}, …)` : ` (${sample})`}`,
        );
      }
      if (otMismatches.length) {
        const sample = otMismatches
          .slice(0, 5)
          .map((r: any) => r.empCode)
          .join(', ');
        parts.push(
          `${otMismatches.length} OT mismatch(es)${otMismatches.length > 5 ? ` (e.g. ${sample}, …)` : ` (${sample})`}`,
        );
      }
      throw new BadRequestException(
        `Cannot submit for approval until leave & OT validations are clean. Pending: ${parts.join('; ')}. Resolve each mismatch on the Leave/OT Validation screens, then try again.`,
      );
    }

    // Pre-release check: unresolved HIGH findings block submission until
    // fixed or acknowledged with a reason (runs on current data).
    if (previewOnly) return { ...run };
    if (this.precheck) {
      await this.precheck.assertReleasable(
        'EMPLOYEE_RUN',
        runId,
        'PRE_SUBMIT',
        user,
      );
    }

    // Atomic transition: only succeed if status is still PROCESSED.
    const result = await (
      manager?.getRepository(PayrollRunEntity) || this.runRepo
    ).update(
      { id: runId, status: 'PROCESSED' },
      {
        status: 'SUBMITTED',
        submittedByUserId,
        submittedAt: new Date(),
        approvedByUserId: null,
        approvedAt: null,
        approvalComments: null,
        rejectedByUserId: null,
        rejectedAt: null,
        rejectionReason: null,
      },
    );
    if (!result.affected) {
      throw new BadRequestException(
        'Run state changed concurrently. Please refresh and try again.',
      );
    }

    return {
      id: runId,
      status: 'SUBMITTED' as const,
      message: 'Run submitted for approval',
    };
  }

  /** Approve a submitted run */
  async approveRun(
    runId: string,
    approvedByUserId: string,
    comments?: string,
    user?: ReqUser,
  ) {
    return withPayrollRunLock(this.ds, runId, () =>
      this.approveUnderLock(runId, approvedByUserId, comments, user),
    );
  }

  private async approveUnderLock(
    runId: string,
    approvedByUserId: string,
    comments?: string,
    user?: ReqUser,
    manager?: EntityManager,
    previewOnly = false,
  ) {
    const run = await this.findRun(runId, manager);
    if (user) await this.access.assertClientAllowed(user, run.clientId);

    if (run.status !== 'SUBMITTED') {
      throw new BadRequestException(
        `Cannot approve: run is "${run.status}". Only SUBMITTED runs can be approved.`,
      );
    }

    if (user?.roleCode !== 'CCO') {
      throw new ForbiddenException('Only CCO users can approve payroll runs.');
    }

    // PD-H3: maker-checker - the user who submitted (prepared) a run cannot
    // also approve it.
    if (run.submittedByUserId && run.submittedByUserId === approvedByUserId) {
      throw new ForbiddenException(
        'You submitted this run; a different user must approve it.',
      );
    }

    // Release gate: re-check right before approval — data may have changed
    // since submission. HIGH findings must be resolved or acknowledged.
    if (previewOnly) return { ...run };
    if (this.precheck) {
      await this.precheck.assertReleasable(
        'EMPLOYEE_RUN',
        runId,
        'PRE_APPROVE',
        user,
      );
    }

    const result = await (
      manager?.getRepository(PayrollRunEntity) || this.runRepo
    ).update(
      { id: runId, status: 'SUBMITTED' },
      {
        status: 'APPROVED',
        approvedByUserId,
        approvedAt: new Date(),
        approvalComments: comments ?? null,
        rejectedByUserId: null,
        rejectedAt: null,
        rejectionReason: null,
      },
    );
    if (!result.affected) {
      throw new BadRequestException(
        'Run state changed concurrently. Please refresh and try again.',
      );
    }

    return {
      id: runId,
      status: 'APPROVED' as const,
      message: 'Run approved',
    };
  }

  /** Reject a submitted run back to drafts */
  async rejectRun(
    runId: string,
    rejectedByUserId: string,
    reason: string,
    user?: ReqUser,
  ) {
    return withPayrollRunLock(this.ds, runId, () =>
      this.rejectUnderLock(runId, rejectedByUserId, reason, user),
    );
  }

  private async rejectUnderLock(
    runId: string,
    rejectedByUserId: string,
    reason: string,
    user?: ReqUser,
    manager?: EntityManager,
    previewOnly = false,
  ) {
    const run = await this.findRun(runId, manager);
    if (user) await this.access.assertClientAllowed(user, run.clientId);

    if (run.status !== 'SUBMITTED') {
      throw new BadRequestException(
        `Cannot reject: run is "${run.status}". Only SUBMITTED runs can be rejected.`,
      );
    }

    if (user?.roleCode !== 'CCO') {
      throw new ForbiddenException('Only CCO users can reject payroll runs.');
    }

    if (!reason || !reason.trim()) {
      throw new BadRequestException('Rejection reason is required');
    }

    if (previewOnly) return { ...run };
    const result = await (
      manager?.getRepository(PayrollRunEntity) || this.runRepo
    ).update(
      { id: runId, status: 'SUBMITTED' },
      {
        status: 'REJECTED',
        rejectedByUserId,
        rejectedAt: new Date(),
        rejectionReason: reason,
        approvedByUserId: null,
        approvedAt: null,
        approvalComments: null,
      },
    );
    if (!result.affected) {
      throw new BadRequestException(
        'Run state changed concurrently. Please refresh and try again.',
      );
    }

    return {
      id: runId,
      status: 'REJECTED' as const,
      message: 'Run rejected',
      reason,
    };
  }

  /** Revert a rejected or approved run to DRAFT so it can be reprocessed */
  async revertToDraft(runId: string, user?: ReqUser) {
    return withPayrollRunLock(this.ds, runId, () =>
      this.revertUnderLock(runId, user),
    );
  }

  private async revertUnderLock(
    runId: string,
    user?: ReqUser,
    manager?: EntityManager,
    previewOnly = false,
  ) {
    const run = await this.findRun(runId, manager);
    if (user) await this.access.assertClientAllowed(user, run.clientId);

    if (run.status !== 'REJECTED' && run.status !== 'APPROVED') {
      throw new BadRequestException(
        `Cannot revert: run is "${run.status}". Only REJECTED or APPROVED runs can be reverted.`,
      );
    }

    // Undoing an approval is a checker decision. A PAYROLL user (the maker)
    // could otherwise revert a CCO-approved run alone, change it and resubmit.
    if (
      run.status === 'APPROVED' &&
      user &&
      !['CCO', 'ADMIN'].includes(String(user.roleCode))
    ) {
      throw new ForbiddenException(
        'Only a CCO or Admin can revert an approved payroll run.',
      );
    }

    // Update only decision fields and only while the observed state still holds.
    // Saving the previously read entity could overwrite a competing submission
    // or unrelated run edits made while access checks were in flight.
    if (previewOnly) return { ...run };
    const result = await (
      manager?.getRepository(PayrollRunEntity) || this.runRepo
    ).update(
      { id: runId, status: run.status },
      {
        status: 'DRAFT',
        submittedByUserId: null,
        submittedAt: null,
        approvedByUserId: null,
        approvedAt: null,
        approvalComments: null,
        rejectedByUserId: null,
        rejectedAt: null,
        rejectionReason: null,
      },
    );
    if (!result.affected) {
      throw new BadRequestException(
        'Run state changed concurrently. Please refresh and try again.',
      );
    }
    return { id: runId, status: 'DRAFT', message: 'Run reverted to draft' };
  }

  /** Get approval status details */
  async getApprovalStatus(runId: string, user?: ReqUser) {
    const run = await this.findRun(runId);
    if (user) await this.access.assertClientAllowed(user, run.clientId);
    return {
      id: run.id,
      status: run.status,
      submittedByUserId: run.submittedByUserId,
      submittedAt: run.submittedAt,
      approvedByUserId: run.approvedByUserId,
      approvedAt: run.approvedAt,
      approvalComments: run.approvalComments,
      rejectedByUserId: run.rejectedByUserId,
      rejectedAt: run.rejectedAt,
      rejectionReason: run.rejectionReason,
    };
  }

  private async findRun(
    runId: string,
    manager?: EntityManager,
  ): Promise<PayrollRunEntity> {
    const run = await (
      manager?.getRepository(PayrollRunEntity) || this.runRepo
    ).findOne({
      where: { id: runId },
      ...(manager ? { lock: { mode: 'pessimistic_write' as const } } : {}),
    });
    if (!run) throw new NotFoundException('Payroll run not found');
    return run;
  }
}
