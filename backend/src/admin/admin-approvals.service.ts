import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Not, Repository } from 'typeorm';
import { ApprovalRequestEntity } from './entities/approval-request.entity';
import { BranchesService } from '../branches/branches.service';

export const BRANCH_OWNED_APPROVAL_REQUEST_TYPES = [
  'DELETE_CONTRACTOR_EMPLOYEE',
] as const;

export const ADMIN_OWNED_APPROVAL_REQUEST_TYPES = ['DELETE_BRANCH'] as const;

@Injectable()
export class AdminApprovalsService {
  constructor(
    @InjectRepository(ApprovalRequestEntity)
    private readonly approvalRepo: Repository<ApprovalRequestEntity>,
    private readonly branchesService: BranchesService,
  ) {}

  async list(status?: string) {
    const query = this.approvalRepo.createQueryBuilder('req');
    query
      .leftJoin('users', 'requester', 'requester.id = req.requester_user_id')
      .addSelect('requester.name', 'requesterName')
      .leftJoin(
        'client_branches',
        'branch',
        "branch.id = req.target_entity_id AND LOWER(req.target_entity_type) = 'branch'",
      )
      .leftJoin(
        'users',
        'target_user',
        "target_user.id = req.target_entity_id AND LOWER(req.target_entity_type) IN ('user', 'contractor')",
      )
      .leftJoin(
        'contractor_employees',
        'contractor_employee',
        "contractor_employee.id = req.target_entity_id AND LOWER(req.target_entity_type) = 'contractor_employee'",
      )
      .leftJoin(
        'payroll_runs',
        'run',
        "run.id = req.target_entity_id AND LOWER(req.target_entity_type) = 'payroll_run'",
      )
      .addSelect(
        "COALESCE(branch.branchname, branch.branch_code, target_user.name, target_user.email, NULLIF(CONCAT_WS(' — ', NULLIF(BTRIM(contractor_employee.name), ''), NULLIF(BTRIM(contractor_employee.employee_code), '')), ''), run.title, CASE WHEN run.id IS NOT NULL THEN 'Payroll ' || run.period_month || '/' || run.period_year END)",
        'targetName',
      );

    if (status) {
      query.where('req.status = :status', { status });
      query.andWhere('req.request_type NOT IN (:...excludedTypes)', {
        excludedTypes: [...BRANCH_OWNED_APPROVAL_REQUEST_TYPES],
      });
    } else {
      query.where('req.request_type NOT IN (:...excludedTypes)', {
        excludedTypes: [...BRANCH_OWNED_APPROVAL_REQUEST_TYPES],
      });
    }

    query.orderBy('req.created_at', 'DESC');

    const rows = await query.getRawAndEntities();
    return rows.entities.map((row, i) => ({
      ...row,
      requesterName: rows.raw[i]?.requesterName ?? null,
      targetName: rows.raw[i]?.targetName ?? null,
    }));
  }

  async getCounts() {
    const excludedType = Not('DELETE_CONTRACTOR_EMPLOYEE');
    const [pending, approved, rejected] = await Promise.all([
      this.approvalRepo.count({
        where: { status: 'PENDING', requestType: excludedType },
      }),
      this.approvalRepo.count({
        where: { status: 'APPROVED', requestType: excludedType },
      }),
      this.approvalRepo.count({
        where: { status: 'REJECTED', requestType: excludedType },
      }),
    ]);

    return { pending, approved, rejected };
  }

  async approve(id: string, approverUserId: string, notes?: string) {
    const req = await this.approvalRepo.findOne({ where: { id } });

    if (!req) {
      throw new NotFoundException('Approval request not found');
    }

    if (req.status !== 'PENDING') {
      throw new BadRequestException(
        `Cannot approve a request with status '${req.status}'. Only PENDING requests can be approved.`,
      );
    }

    const actionResult = await this.executeApprovedAction(req, approverUserId);

    req.status = 'APPROVED';
    req.approverUserId = approverUserId;
    req.approverNotes = notes || null;
    req.approvedAt = new Date();

    const saved = await this.approvalRepo.save(req);

    return { ...saved, actionResult };
  }

  async reject(id: string, approverUserId: string, notes?: string) {
    const req = await this.approvalRepo.findOne({ where: { id } });

    if (!req) {
      throw new NotFoundException('Approval request not found');
    }

    if (req.status !== 'PENDING') {
      throw new BadRequestException(
        `Cannot reject a request with status '${req.status}'. Only PENDING requests can be rejected.`,
      );
    }

    const actionResult = await this.executeRejectedAction(req, approverUserId);

    req.status = 'REJECTED';
    req.approverUserId = approverUserId;
    req.approverNotes = notes || null;
    req.approvedAt = new Date();

    const saved = await this.approvalRepo.save(req);

    return { ...saved, actionResult };
  }

  async createApprovalRequest(
    requestType: string,
    requesterUserId: string,
    targetEntityId: string,
    targetEntityType: string,
    reason?: string,
  ) {
    const req = this.approvalRepo.create({
      requestType,
      requesterUserId,
      targetEntityId,
      targetEntityType,
      reason,
      status: 'PENDING',
    });

    return await this.approvalRepo.save(req);
  }

  private async executeApprovedAction(
    req: ApprovalRequestEntity,
    approverUserId: string,
  ) {
    switch (req.requestType) {
      case 'DELETE_BRANCH':
        return this.branchesService.performDelete(
          req.targetEntityId,
          approverUserId,
          'ADMIN',
          req.reason ?? null,
        );
      default:
        throw new BadRequestException(
          `Request type '${req.requestType}' cannot be approved in Admin Approvals. Use its dedicated workflow.`,
        );
    }
  }

  private async executeRejectedAction(
    req: ApprovalRequestEntity,
    approverUserId: string,
  ) {
    switch (req.requestType) {
      case 'DELETE_BRANCH':
        return this.branchesService.revertDeleteRequest(
          req.targetEntityId,
          approverUserId,
          'ADMIN',
        );
      default:
        throw new BadRequestException(
          `Request type '${req.requestType}' cannot be rejected in Admin Approvals. Use its dedicated workflow.`,
        );
    }
  }
}
