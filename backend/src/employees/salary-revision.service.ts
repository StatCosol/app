import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SalaryRevisionEntity } from './entities/salary-revision.entity';
import { EmployeeEntity } from './entities/employee.entity';
import { AccessScopeService, ReqUser } from '../access/access-scope.service';

@Injectable()
export class SalaryRevisionService {
  constructor(
    @InjectRepository(SalaryRevisionEntity)
    private readonly repo: Repository<SalaryRevisionEntity>,
    @InjectRepository(EmployeeEntity)
    private readonly empRepo: Repository<EmployeeEntity>,
    private readonly access: AccessScopeService,
  ) {}

  async create(
    dto: {
      clientId?: string;
      employeeId: string;
      effectiveDate: string;
      previousCtc: number;
      newCtc: number;
      reason?: string;
      approvedByUserId?: string;
      componentSnapshot?: Record<string, unknown>;
    },
    createdByUserId: string,
  ) {
    if (!dto.employeeId || !dto.effectiveDate) {
      throw new BadRequestException(
        'employeeId and effectiveDate are required',
      );
    }
    if (dto.previousCtc == null || dto.newCtc == null) {
      throw new BadRequestException('previousCtc and newCtc are required');
    }
    const incrementPct =
      dto.previousCtc > 0
        ? (((dto.newCtc - dto.previousCtc) / dto.previousCtc) * 100).toFixed(2)
        : null;

    const entity = this.repo.create({
      clientId: dto.clientId,
      employeeId: dto.employeeId,
      effectiveDate: dto.effectiveDate,
      previousCtc: dto.previousCtc.toFixed(2),
      newCtc: dto.newCtc.toFixed(2),
      incrementPct,
      reason: dto.reason ?? null,
      approvedByUserId: dto.approvedByUserId ?? null,
      componentSnapshot: dto.componentSnapshot ?? null,
      createdByUserId,
    });
    return this.repo.save(entity);
  }

  async createForUser(
    dto: {
      clientId?: string;
      employeeId: string;
      effectiveDate: string;
      previousCtc: number;
      newCtc: number;
      reason?: string;
      approvedByUserId?: string;
      componentSnapshot?: Record<string, unknown>;
    },
    user: ReqUser,
  ) {
    if (!dto.employeeId || !dto.effectiveDate) {
      throw new BadRequestException(
        'employeeId and effectiveDate are required',
      );
    }
    const emp = await this.empRepo.findOne({
      where: { id: dto.employeeId },
      select: ['id', 'clientId', 'branchId'],
    });
    if (!emp) {
      throw new NotFoundException('Employee not found');
    }
    if (
      dto.clientId &&
      user.roleCode !== 'CLIENT' &&
      dto.clientId !== emp.clientId
    ) {
      throw new BadRequestException('Employee does not belong to client');
    }
    await this.access.assertDocumentInScope(user, {
      clientId: emp.clientId,
      branchId: emp.branchId ?? null,
    });
    return this.create({ ...dto, clientId: emp.clientId }, user.userId);
  }

  async listForEmployeeForUser(employeeId: string, user: ReqUser) {
    const emp = await this.empRepo.findOne({
      where: { id: employeeId },
      select: ['id', 'clientId', 'branchId'],
    });
    if (!emp) {
      throw new NotFoundException('Employee not found');
    }
    await this.access.assertDocumentInScope(user, {
      clientId: emp.clientId,
      branchId: emp.branchId ?? null,
    });
    return this.listForEmployee(emp.clientId, employeeId);
  }

  async listForEmployee(clientId: string, employeeId: string) {
    return this.repo.find({
      where: { clientId, employeeId },
      order: { effectiveDate: 'DESC' },
    });
  }

  async getLatest(clientId: string, employeeId: string) {
    return this.repo.findOne({
      where: { clientId, employeeId },
      order: { effectiveDate: 'DESC' },
    });
  }

  async findById(id: string) {
    const rev = await this.repo.findOne({ where: { id } });
    if (!rev) throw new NotFoundException('Salary revision not found');
    return rev;
  }

  /**
   * By id alone this served any company's salary revisions to any CLIENT or
   * PAYROLL user. Now held to the caller's clients — and a branch user's
   * branches, via the employee.
   */
  async findForUser(id: string, user: ReqUser) {
    const rev = await this.findById(id);
    const emp = await this.empRepo.findOne({
      where: { id: rev.employeeId },
      select: ['id', 'branchId'],
    });
    await this.access.assertDocumentInScope(user, {
      clientId: rev.clientId,
      branchId: emp?.branchId ?? null,
    });
    return rev;
  }

  async uploadLetter(id: string, filePath: string) {
    const rev = await this.findById(id);
    rev.revisionLetterPath = filePath;
    return this.repo.save(rev);
  }
}
