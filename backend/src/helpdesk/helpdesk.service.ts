import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {
  applyClientBranchScope,
  assertClientRecord,
} from '../common/portal-client-scope';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource, EntityManager, In, IsNull } from 'typeorm';
import { HelpdeskTicketEntity } from './entities/helpdesk-ticket.entity';
import { HelpdeskMessageEntity } from './entities/helpdesk-message.entity';
import { HelpdeskMessageFileEntity } from './entities/helpdesk-message-file.entity';
import { ReqUser } from '../access/access-scope.service';
import { actualAuditRequestSql } from './actual-audit-request';
import { actualRegistrationSql } from '../common/actual-records';
import {
  isRegistrationRequest,
  requestScopeSql,
  RegistrationActionDto,
} from './registration-request-policy';

export class CreateTicketDto {
  @IsOptional() @IsBoolean() isTest?: boolean;
  @IsString() @MinLength(1) @MaxLength(40) category: string;
  @IsOptional() @IsString() @MaxLength(80) subCategory?: string | null;
  @IsOptional() @IsUUID() branchId?: string | null;
  @IsOptional() @IsString() @MaxLength(80) employeeRef?: string | null;
  @IsOptional() @IsIn(['LOW', 'NORMAL', 'HIGH', 'CRITICAL']) priority?:
    | string
    | null;
  @IsString() @MinLength(1) @MaxLength(20000) description: string;
}
export class PostMessageDto {
  @IsString() @MinLength(1) @MaxLength(20000) message: string;
}
export class AssignTicketDto {
  @IsOptional() @IsUUID() assignedToUserId: string | null;
}
export class UpdateTicketStatusDto {
  @IsIn(['OPEN', 'IN_PROGRESS', 'AWAITING_CLIENT', 'RESOLVED', 'CLOSED'])
  status: string;

  @IsOptional()
  @IsIn(['OPEN', 'IN_PROGRESS', 'AWAITING_CLIENT', 'RESOLVED', 'CLOSED'])
  expectedStatus?: string;

  /** Required to close a registration request the CRM has not approved. */
  @IsOptional() @IsString() @MaxLength(5000) reason?: string;
}

export const HELP_DESK_STATUS = [
  'OPEN',
  'IN_PROGRESS',
  'AWAITING_CLIENT',
  'RESOLVED',
  'CLOSED',
] as const;
export const HELP_DESK_PRIORITY = [
  'LOW',
  'NORMAL',
  'HIGH',
  'CRITICAL',
] as const;

// PF Team can only act on PF/ESI/PAYSLIP tickets. Other categories
// (e.g. COMPLIANCE / GENERIC) belong to ADMIN/CRM queues.
export const PF_TEAM_CATEGORIES = ['PF', 'ESI', 'PAYSLIP'] as const;

@Injectable()
export class HelpdeskService {
  constructor(
    @InjectRepository(HelpdeskTicketEntity)
    private readonly ticketRepo: Repository<HelpdeskTicketEntity>,
    @InjectRepository(HelpdeskMessageEntity)
    private readonly msgRepo: Repository<HelpdeskMessageEntity>,
    @InjectRepository(HelpdeskMessageFileEntity)
    private readonly fileRepo: Repository<HelpdeskMessageFileEntity>,
    private readonly dataSource: DataSource,
  ) {}

  // --- Real implementations matching controller contracts ---

  /** Admin: paginated + searchable ticket list */
  async adminListTickets(q: Record<string, string>) {
    const page = q?.page === undefined ? 1 : Number(q.page);
    const requestedLimit = q?.limit === undefined ? 20 : Number(q.limit);
    if (
      !Number.isSafeInteger(page) ||
      page < 1 ||
      !Number.isSafeInteger(requestedLimit) ||
      requestedLimit < 1
    ) {
      throw new BadRequestException('page and limit must be positive integers');
    }
    const limit = Math.min(requestedLimit, 100);
    const offset = (page - 1) * limit;
    if (!Number.isSafeInteger(offset))
      throw new BadRequestException('Page is out of range');

    const qb = this.ticketRepo
      .createQueryBuilder('t')
      .leftJoinAndSelect('t.client', 'c')
      .leftJoin('users', 'creatorUser', 'creatorUser.id = t.created_by_user_id')
      .addSelect('creatorUser.name', 'creatorName')
      .leftJoin(
        'users',
        'assigneeUser',
        'assigneeUser.id = t.assigned_to_user_id',
      )
      .addSelect('assigneeUser.name', 'assigneeName');

    qb.andWhere(requestScopeSql(q?.recordScope));
    if (q?.status) qb.andWhere('t.status = :s', { s: q.status });
    if (q?.clientId) qb.andWhere('t.client_id = :cid', { cid: q.clientId });
    if (q?.category) qb.andWhere('t.category = :cat', { cat: q.category });
    if (q?.branchId)
      qb.andWhere('t.branch_id = :requestBranch', {
        requestBranch: q.branchId,
      });
    if (q?.priority) qb.andWhere('t.priority = :pri', { pri: q.priority });
    if (q?.search) {
      qb.andWhere(
        '(t.description ILIKE :search OR t.category ILIKE :search OR t.employee_ref ILIKE :search OR c.client_name ILIKE :search)',
        { search: `%${q.search}%` },
      );
    }

    qb.orderBy('t.created_at', 'DESC').addOrderBy('t.id', 'DESC');

    const total = await qb.getCount();
    const raw = await qb.offset(offset).limit(limit).getRawAndEntities();

    const data = raw.entities.map((ticket, i) => ({
      ...ticket,
      creatorName: raw.raw[i]?.creatorName ?? null,
      assigneeName: raw.raw[i]?.assigneeName ?? null,
    }));

    return { data, total, page, limit };
  }

  /** Admin: dashboard stats */
  async adminStats() {
    const all = await this.ticketRepo
      .createQueryBuilder('t')
      .select('t.status', 'status')
      .addSelect('t.priority', 'priority')
      .addSelect('t.sla_due_at', 'slaDueAt')
      .addSelect('t.category', 'category')
      .andWhere(requestScopeSql())
      .getRawMany();

    const now = Date.now();
    let total = 0,
      open = 0,
      inProgress = 0,
      awaitingClient = 0,
      resolved = 0,
      closed = 0,
      slaBreached = 0;
    const catMap = new Map<string, number>();

    for (const r of all) {
      total++;
      if (r.status === 'OPEN') open++;
      else if (r.status === 'IN_PROGRESS') inProgress++;
      else if (r.status === 'AWAITING_CLIENT') awaitingClient++;
      else if (r.status === 'RESOLVED') resolved++;
      else if (r.status === 'CLOSED') closed++;

      if (
        r.slaDueAt &&
        new Date(r.slaDueAt).getTime() < now &&
        !['RESOLVED', 'CLOSED'].includes(r.status)
      ) {
        slaBreached++;
      }

      catMap.set(r.category, (catMap.get(r.category) || 0) + 1);
    }

    const categories = [...catMap.entries()].map(([label, count]) => ({
      label,
      count,
    }));

    return {
      total,
      open,
      inProgress,
      awaitingClient,
      resolved,
      closed,
      slaBreached,
      categories,
    };
  }

  /** Admin: assign ticket to a user */
  async assignTicket(ticketId: string, dto: AssignTicketDto) {
    if (dto?.assignedToUserId === undefined) {
      throw new BadRequestException(
        'assignedToUserId required; use null to unassign',
      );
    }
    const t = await this.ticketRepo.findOne({ where: { id: ticketId } });
    if (!t) throw new BadRequestException('Ticket not found');
    if (dto.assignedToUserId) {
      const [assignee] = await this.dataSource.query(
        `SELECT u.id, r.code AS "roleCode"
           FROM users u
           INNER JOIN roles r ON r.id = u.role_id
          WHERE u.id = $1
            AND u.deleted_at IS NULL
            AND u.is_active = true
          LIMIT 1`,
        [dto.assignedToUserId],
      );
      if (!assignee) throw new BadRequestException('Assignee not found');
      if (
        (PF_TEAM_CATEGORIES as readonly string[]).includes(t.category) &&
        assignee.roleCode !== 'PF_TEAM'
      ) {
        throw new BadRequestException('PF tickets must be assigned to PF Team');
      }
      if (!(PF_TEAM_CATEGORIES as readonly string[]).includes(t.category)) {
        if (!['ADMIN', 'CRM'].includes(assignee.roleCode)) {
          throw new BadRequestException(
            'This ticket requires an admin or assigned CRM',
          );
        }
        if (assignee.roleCode === 'CRM') {
          const clientIds = await this.crmAssignedClientIds(assignee.id);
          if (!clientIds.includes(t.clientId)) {
            throw new BadRequestException(
              'Assignee is not assigned to this client',
            );
          }
        }
      }
    }
    return this.saveTicketChange(t, {
      assignedToUserId: dto.assignedToUserId,
      ...(t.status === 'OPEN' && dto.assignedToUserId && !t.isTest
        ? { status: 'IN_PROGRESS' }
        : {}),
    });
  }

  async listTickets(user: ReqUser, q: Record<string, string>) {
    if (
      !user?.id ||
      !['CLIENT', 'CRM', 'PF_TEAM', 'ADMIN'].includes(user.roleCode)
    ) {
      throw new ForbiddenException('Access denied');
    }
    if (user.roleCode === 'CLIENT' && !user.clientId) {
      throw new ForbiddenException('Client context required');
    }
    // For CRM users, scope to their assigned clients
    if (user?.roleCode === 'CRM') {
      return this.crmListTickets(user, q);
    }
    // For CLIENT users, scope to their client
    if (user?.roleCode === 'CLIENT' && user.clientId) {
      const qb = this.ticketRepo
        .createQueryBuilder('t')
        .where('t.client_id = :clientId', { clientId: user.clientId });
      applyClientBranchScope(qb, user, 't.branch_id');
      // Match the actual-only observation list and CRM queue. Keep synthetic
      // closure history stored and accessible through authorized detail reads.
      qb.andWhere(actualAuditRequestSql());
      if (q?.branchId)
        qb.andWhere('t.branch_id = :branchId', { branchId: q.branchId });
      qb.andWhere(requestScopeSql(q?.recordScope));
      if (q?.status) qb.andWhere('t.status = :s', { s: q.status });
      if (q?.category) qb.andWhere('t.category = :cat', { cat: q.category });
      qb.orderBy('t.created_at', 'DESC');
      return qb.getMany();
    }
    // For PF_TEAM, restrict to PF/ESI/PAYSLIP categories and either
    // unassigned tickets (queue) or those assigned to this PF user.
    if (user?.roleCode === 'PF_TEAM') {
      const qb = this.ticketRepo
        .createQueryBuilder('t')
        .leftJoinAndSelect('t.client', 'c')
        .where('t.category IN (:...cats)', {
          cats: [...PF_TEAM_CATEGORIES],
        })
        .andWhere(
          '(t.assigned_to_user_id IS NULL OR t.assigned_to_user_id = :uid)',
          { uid: user.id },
        );
      qb.andWhere(requestScopeSql(q?.recordScope));
      if (q?.status) qb.andWhere('t.status = :s', { s: q.status });
      if (q?.clientId) qb.andWhere('t.client_id = :c', { c: q.clientId });
      if (q?.category) {
        if (!(PF_TEAM_CATEGORIES as readonly string[]).includes(q.category)) {
          return [];
        }
        qb.andWhere('t.category = :cat', { cat: q.category });
      }
      qb.orderBy('t.created_at', 'DESC');
      return qb.getMany();
    }
    // For ADMIN, return all tickets with client info
    const qb = this.ticketRepo
      .createQueryBuilder('t')
      .leftJoinAndSelect('t.client', 'c');
    qb.andWhere(requestScopeSql(q?.recordScope));
    if (q?.status) qb.andWhere('t.status = :s', { s: q.status });
    if (q?.clientId) qb.andWhere('t.client_id = :c', { c: q.clientId });
    if (q?.category) qb.andWhere('t.category = :cat', { cat: q.category });
    if (q?.branchId)
      qb.andWhere('t.branch_id = :requestBranch', {
        requestBranch: q.branchId,
      });
    qb.orderBy('t.created_at', 'DESC');
    return qb.getMany();
  }

  async createTicket(user: ReqUser, dto: CreateTicketDto) {
    return this.clientCreateTicket(user, dto);
  }

  async uploadFile(user: ReqUser, ticketId: string, file: Express.Multer.File) {
    if (!file) throw new BadRequestException('File is required');
    const t = await this.ticketRepo.findOne({ where: { id: ticketId } });
    if (!t) throw new BadRequestException('Ticket not found');
    if (user.roleCode === 'CLIENT')
      await assertClientRecord(this.dataSource, user, t.clientId, t.branchId);
    if (user?.roleCode === 'CLIENT' && user.clientId !== t.clientId) {
      throw new ForbiddenException('Invalid client');
    }
    if (user?.roleCode === 'CRM') {
      const clientIds = await this.crmAssignedClientIds(user.id);
      if (!clientIds.includes(t.clientId))
        throw new ForbiddenException('Not assigned to this client');
    }
    if (user?.roleCode === 'PF_TEAM') {
      this.assertPfTeamScope(t, user.id, true);
    }
    this.assertEmployeeTicketScope(t, user);
    if (!file.buffer) throw new BadRequestException('File content is required');
    const dir = path.join(process.cwd(), 'uploads', 'helpdesk');
    fs.mkdirSync(dir, { recursive: true });
    const filePath = path.join(
      dir,
      `${randomUUID()}_${path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_')}`,
    );
    fs.writeFileSync(filePath, file.buffer);
    file.path = path.relative(process.cwd(), filePath).replace(/\\/g, '/');
    try {
      return await this.dataSource.transaction(async (manager) => {
        const message = manager.create(HelpdeskMessageEntity, {
          message: `File uploaded: ${file.originalname}`,
          ticketId,
          senderUserId: user.id,
        });
        const saved = await manager.save(HelpdeskMessageEntity, message);
        return manager.save(
          HelpdeskMessageFileEntity,
          manager.create(HelpdeskMessageFileEntity, {
            messageId: saved.id,
            fileName: file.originalname,
            filePath: file.path,
            fileType: file.mimetype,
            fileSize: String(file.buffer.length),
          }),
        );
      });
    } catch (error) {
      try {
        fs.unlinkSync(filePath);
      } catch {
        /* Preserve the original persistence error. */
      }
      throw error;
    }
  }

  async getMessages(user: ReqUser, ticketId: string) {
    return this.listMessages(user, ticketId);
  }

  private async findCrmAssignmentTable(
    connection: DataSource | EntityManager = this.dataSource,
  ): Promise<{
    table: string;
    crmCol: string;
    clientCol: string;
    assignmentTypeCol?: string;
    assignmentTypeValue?: string;
  } | null> {
    const candidates = [
      // ✅ Your schema (preferred)
      {
        table: 'client_assignments_current',
        crmCol: 'assigned_to_user_id',
        clientCol: 'client_id',
        assignmentTypeCol: 'assignment_type',
        assignmentTypeValue: 'CRM',
      },

      // fallback options if needed later
      {
        table: 'client_assignment_current',
        crmCol: 'assigned_to_user_id',
        clientCol: 'client_id',
        assignmentTypeCol: 'assignment_type',
        assignmentTypeValue: 'CRM',
      },
      {
        table: 'client_assignments',
        crmCol: 'assigned_to_user_id',
        clientCol: 'client_id',
        assignmentTypeCol: 'assignment_type',
        assignmentTypeValue: 'CRM',
      },
    ];

    for (const c of candidates) {
      const exists = await connection.query(
        `SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name=$1 LIMIT 1`,
        [c.table],
      );
      if (!exists?.length) continue;

      const cols = await connection.query(
        `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1`,
        [c.table],
      );
      const set = new Set(
        (cols || []).map((r: { column_name: string }) => r.column_name),
      );

      if (set.has(c.crmCol) && set.has(c.clientCol)) {
        // assignment_type is optional but present in your table
        return {
          table: c.table,
          crmCol: c.crmCol,
          clientCol: c.clientCol,
          assignmentTypeCol: set.has(c.assignmentTypeCol ?? '')
            ? c.assignmentTypeCol
            : undefined,
          assignmentTypeValue: c.assignmentTypeValue,
        };
      }
    }

    return null;
  }

  private async crmAssignedClientIds(
    crmUserId: string,
    connection: DataSource | EntityManager = this.dataSource,
  ): Promise<string[]> {
    const meta = await this.findCrmAssignmentTable(connection);
    if (!meta) return [];

    const where: string[] = [`${meta.crmCol} = $1`];
    const params: unknown[] = [crmUserId];

    if (meta.assignmentTypeCol && meta.assignmentTypeValue) {
      where.push(`${meta.assignmentTypeCol} = $2`);
      params.push(meta.assignmentTypeValue);
    }

    const sql = `
      SELECT ${meta.clientCol} AS "clientId"
      FROM public.${meta.table}
      WHERE ${where.join(' AND ')}
    `;

    const rows = await connection.query(sql, params);
    return (rows || [])
      .map((r: { clientId: string }) => r.clientId)
      .filter(Boolean);
  }

  async crmListTickets(user: ReqUser, q: Record<string, string>) {
    if (!user?.id) throw new BadRequestException('Invalid user');
    const clientIds = await this.crmAssignedClientIds(user.id);
    if (clientIds.length === 0) return [];
    const qb = this.ticketRepo
      .createQueryBuilder('t')
      .where('t.client_id IN (:...ids)', { ids: clientIds })
      .andWhere(actualAuditRequestSql());
    qb.andWhere(requestScopeSql(q?.recordScope));
    if (q?.status) qb.andWhere('t.status = :s', { s: q.status });
    if (q?.clientId) qb.andWhere('t.client_id = :c', { c: q.clientId });
    if (q?.category) qb.andWhere('t.category = :cat', { cat: q.category });
    if (q?.branchId)
      qb.andWhere('t.branch_id = :requestBranch', {
        requestBranch: q.branchId,
      });
    qb.orderBy('t.created_at', 'DESC');
    return qb.getMany();
  }

  async getTicket(user: ReqUser, ticketId: string) {
    const t = await this.ticketRepo.findOne({ where: { id: ticketId } });
    if (!t) throw new BadRequestException('Ticket not found');
    if (user.roleCode === 'CLIENT')
      await assertClientRecord(this.dataSource, user, t.clientId, t.branchId);
    if (user?.roleCode === 'CLIENT' && user.clientId !== t.clientId) {
      throw new ForbiddenException('Invalid client');
    }
    if (user?.roleCode === 'CRM') {
      const clientIds = await this.crmAssignedClientIds(user.id);
      if (!clientIds.includes(t.clientId))
        throw new ForbiddenException('Not assigned to this client');
    }
    if (user?.roleCode === 'PF_TEAM') {
      this.assertPfTeamScope(t, user.id);
    }
    this.assertEmployeeTicketScope(t, user);
    return t;
  }

  async registrationRenewalOptions(
    user: ReqUser,
    branchId: string,
    recordScope = 'ACTUAL',
  ) {
    requestScopeSql(recordScope);
    await assertClientRecord(this.dataSource, user, user.clientId!, branchId);
    return this.dataSource.query(
      `SELECT r.id, r.type, r.authority, r.registration_number AS "registrationNumber", r.expiry_date AS "expiryDate"
       FROM branch_registrations r WHERE r.client_id=$1 AND r.branch_id=$2 AND r.status <> 'DELETED'
       AND ${recordScope === 'TEST' ? 'NOT ' : ''}(${actualRegistrationSql('r')}) ORDER BY r.type, r.id`,
      [user.clientId, branchId],
    );
  }

  async clientCreateTicket(
    user: ReqUser,
    dto: CreateTicketDto,
    manager?: EntityManager,
    previewOnly = false,
  ) {
    if (manager && !manager.queryRunner?.isTransactionActive)
      throw new BadRequestException('An active transaction is required');
    const connection = manager || this.dataSource;
    const repo =
      manager?.getRepository(HelpdeskTicketEntity) || this.ticketRepo;
    await assertClientRecord(connection, user, user.clientId!, dto.branchId);
    const category = String(dto.category || '').toUpperCase();
    const priority = String(dto.priority || 'NORMAL').toUpperCase();
    const allowedCategories = [
      ...PF_TEAM_CATEGORIES,
      'COMPLIANCE',
      'AUDIT',
      'GENERIC',
    ];
    if (!allowedCategories.includes(category)) {
      throw new BadRequestException('Invalid ticket category');
    }
    if (!(HELP_DESK_PRIORITY as readonly string[]).includes(priority)) {
      throw new BadRequestException('Invalid ticket priority');
    }
    const isTest = dto.isTest === true;
    const registration = isRegistrationRequest({
      category,
      subCategory: dto.subCategory,
    });
    if (isTest && !registration)
      throw new BadRequestException(
        'Test scope is supported for registration requests only',
      );
    if (registration) {
      if (!dto.branchId)
        throw new BadRequestException(
          'A branch is required for registration requests',
        );
      const reference = dto.description
        .match(/(?:^|\r?\n)Registration ID: *([^\r\n]+)/i)?.[1]
        ?.trim();
      if (
        dto.subCategory !== 'REGISTRATION_APPLY' &&
        (!reference || reference === 'NEW')
      )
        throw new BadRequestException(
          'Select the registration for this request',
        );
      if (reference && reference !== 'NEW') {
        if (
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            reference,
          )
        )
          throw new BadRequestException('Invalid registration reference');
        const linked = await connection.query(
          "SELECT r.id FROM branch_registrations r WHERE r.id=$1 AND r.client_id=$2 AND r.branch_id=$3 AND r.status <> 'DELETED' AND " +
            (isTest ? 'NOT ' : '') +
            '(' +
            actualRegistrationSql('r') +
            ')',
          [reference, user.clientId, dto.branchId],
        );
        if (!linked.length)
          throw new BadRequestException(
            'Registration must belong to this branch and the same actual/test scope',
          );
      }
    }
    const now = new Date();
    const hours =
      priority === 'CRITICAL'
        ? 24
        : priority === 'HIGH'
          ? 48
          : priority === 'LOW'
            ? 120
            : 72; // NORMAL = 72h
    const slaDue = new Date(now.getTime() + hours * 60 * 60 * 1000);
    const ticket = repo.create({
      isTest,
      subCategory: dto.subCategory,
      branchId: dto.branchId,
      employeeRef: dto.employeeRef,
      description: dto.description,
      category,
      clientId: user.clientId!,
      createdByUserId: user.id,
      status: 'OPEN',
      priority,
      slaDueAt: isTest ? null : slaDue,
    });
    return previewOnly ? ticket : repo.save(ticket);
  }

  async pfTeamUpdateStatus(
    user: ReqUser,
    ticketId: string,
    dto: UpdateTicketStatusDto,
  ) {
    return this.updateTicketStatusScoped(user, ticketId, dto);
  }

  async updateTicketStatusScoped(
    user: ReqUser,
    ticketId: string,
    dto: UpdateTicketStatusDto,
    manager?: EntityManager,
    previewOnly = false,
  ) {
    if (manager && !manager.queryRunner?.isTransactionActive)
      throw new BadRequestException('An active transaction is required');
    if (
      !user?.id ||
      !['CLIENT', 'ADMIN', 'CRM', 'PF_TEAM'].includes(user.roleCode)
    ) {
      throw new ForbiddenException('Access denied');
    }
    if (!dto?.status) throw new BadRequestException('status required');
    if (!(HELP_DESK_STATUS as readonly string[]).includes(dto.status)) {
      throw new BadRequestException('Invalid status');
    }
    const t = await (
      manager?.getRepository(HelpdeskTicketEntity) || this.ticketRepo
    ).findOne({
      where: { id: ticketId },
      ...(manager ? { lock: { mode: 'pessimistic_write' as const } } : {}),
    });
    if (!t) throw new BadRequestException('Ticket not found');
    if (user.roleCode === 'CLIENT') {
      await assertClientRecord(
        manager || this.dataSource,
        user,
        t.clientId,
        t.branchId,
      );
      if (dto.status !== 'CLOSED' || t.status !== 'RESOLVED') {
        throw new BadRequestException(
          'Clients can close resolved tickets only',
        );
      }
    } else if (!['ADMIN', 'CRM', 'PF_TEAM'].includes(user.roleCode)) {
      throw new ForbiddenException('Access denied');
    }
    // Only the CRM's review approves a registration request (with remarks).
    // Closing one that was never approved declines it, and asking the branch
    // for a correction says what to correct: both need a reason, kept in the
    // ticket history the branch reads, as the review's own actions do.
    let note = '';
    const reason = typeof dto.reason === 'string' ? dto.reason.trim() : '';
    if (isRegistrationRequest(t) && dto.status === 'AWAITING_CLIENT') {
      if (!reason)
        throw new BadRequestException(
          user.roleCode === 'CRM'
            ? 'Say what the branch must correct: use Request correction on the Registrations & Licences page, with remarks.'
            : 'Say what the branch must correct. The branch sees the reason.',
        );
      note = '[CORRECTION] ' + reason;
    }
    if (isRegistrationRequest(t) && t.status !== 'RESOLVED') {
      if (dto.status === 'RESOLVED')
        throw new BadRequestException(
          user.roleCode === 'CRM'
            ? 'Approve a registration request through the registration review on the Registrations & Licences page, with remarks.'
            : 'Only the CRM can approve a registration request, through the registration review. To stop it, close it with a reason.',
        );
      if (dto.status === 'CLOSED') {
        note = '[DECLINED] ' + reason;
        if (!reason)
          throw new BadRequestException(
            user.roleCode === 'CRM'
              ? 'Give a reason to close a registration request that was not approved: use Decline and close on the Registrations & Licences page. The branch sees the reason.'
              : 'Give a reason to close a registration request that was not approved. The branch sees the reason.',
          );
      }
    }
    // Scope rules:
    if (user.roleCode === 'CRM') {
      const ids = await this.crmAssignedClientIds(
        user.id,
        manager || this.dataSource,
      );
      if (!ids.includes(t.clientId))
        throw new ForbiddenException('Not assigned to this client');
    }
    if (user.roleCode === 'PF_TEAM') {
      this.assertPfTeamScope(t, user.id, true);
      this.assertPfStatusTransition(t.status, dto.status);
    }
    // Check the reviewer's displayed state as well as the conditional write below.
    if (
      (dto.expectedStatus !== undefined && dto.expectedStatus !== t.status) ||
      (isRegistrationRequest(t) &&
        dto.status === 'CLOSED' &&
        t.status === 'RESOLVED' &&
        reason)
    ) {
      throw new ConflictException('Request changed. Reload before reviewing.');
    }
    if (previewOnly) return t;
    if (note) {
      const withNote = async (tx: EntityManager) => {
        await tx.save(
          HelpdeskMessageEntity,
          tx.create(HelpdeskMessageEntity, {
            ticketId: t.id,
            senderUserId: user.id,
            message: note,
          }),
        );
        return this.saveTicketChange(t, { status: dto.status }, tx);
      };
      return manager
        ? withNote(manager)
        : this.dataSource.transaction(withNote);
    }
    return this.saveTicketChange(t, { status: dto.status }, manager);
  }

  async registrationAction(
    user: ReqUser,
    ticketId: string,
    dto: RegistrationActionDto,
    transactionManager?: EntityManager,
    previewOnly = false,
  ) {
    if (!['CLIENT', 'CRM'].includes(user.roleCode))
      throw new ForbiddenException('Registration review access required');
    if (
      transactionManager &&
      !transactionManager.queryRunner?.isTransactionActive
    )
      throw new BadRequestException('An active transaction is required');
    const perform = async (manager: EntityManager) => {
      const repo = manager.getRepository(HelpdeskTicketEntity);
      const ticket = await repo.findOne({
        where: { id: ticketId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!ticket || !isRegistrationRequest(ticket))
        throw new BadRequestException('Registration request not found');
      if (user.roleCode === 'CLIENT')
        await assertClientRecord(
          manager,
          user,
          ticket.clientId,
          ticket.branchId,
        );
      else if (
        !(await this.crmAssignedClientIds(user.id, manager)).includes(
          ticket.clientId,
        )
      )
        throw new ForbiddenException('Not assigned to this client');
      if (ticket.isTest !== (dto.recordScope === 'TEST'))
        throw new ConflictException(
          'Request scope changed. Reload the workspace.',
        );
      if (ticket.status !== dto.expectedStatus)
        throw new ConflictException(
          'Request changed. Reload before reviewing.',
        );
      const transition = {
        REVIEW: { role: 'CRM', from: ['OPEN'], to: 'IN_PROGRESS' },
        CORRECTION: {
          role: 'CRM',
          from: ['OPEN', 'IN_PROGRESS'],
          to: 'AWAITING_CLIENT',
        },
        RESUBMIT: {
          role: 'CLIENT',
          from: ['AWAITING_CLIENT'],
          to: 'IN_PROGRESS',
        },
        APPROVE: { role: 'CRM', from: ['IN_PROGRESS'], to: 'RESOLVED' },
      }[dto.action];
      if (
        !transition ||
        transition.role !== user.roleCode ||
        !transition.from.includes(ticket.status)
      )
        throw new BadRequestException(
          'Action is not available at this review stage',
        );
      const remarks = dto.remarks?.trim();
      if (!remarks)
        throw new BadRequestException(
          'Review or correction remarks are required',
        );
      if (previewOnly) return ticket;
      await manager.save(
        HelpdeskMessageEntity,
        manager.create(HelpdeskMessageEntity, {
          ticketId,
          senderUserId: user.id,
          message: '[' + dto.action + '] ' + remarks,
        }),
      );
      await repo.update(ticket.id, { status: transition.to });
      return { ...ticket, status: transition.to };
    };
    return transactionManager
      ? perform(transactionManager)
      : this.dataSource.transaction(perform);
  }

  private async saveTicketChange(
    ticket: HelpdeskTicketEntity,
    patch: Partial<Pick<HelpdeskTicketEntity, 'status' | 'assignedToUserId'>>,
    manager?: EntityManager,
  ) {
    // Reject stale authorization/workflow decisions and update only the intended fields.
    const repo =
      manager?.getRepository(HelpdeskTicketEntity) || this.ticketRepo;
    const result = await repo.update(
      {
        id: ticket.id,
        clientId: ticket.clientId,
        branchId: ticket.branchId ?? IsNull(),
        category: ticket.category,
        status: ticket.status,
        assignedToUserId: ticket.assignedToUserId ?? IsNull(),
      },
      patch,
    );
    if (result.affected !== 1) {
      throw new ConflictException(
        'Ticket changed. Reload it before trying again.',
      );
    }
    return repo.findOne({ where: { id: ticket.id } });
  }

  /**
   * PF Team scope: ticket category must be a PF/ESI/PAYSLIP type, and if the
   * ticket is already assigned, it must be assigned to the requesting PF user.
   */
  private assertPfTeamScope(
    t: HelpdeskTicketEntity,
    userId: string,
    requireAssignment = false,
  ) {
    if (!(PF_TEAM_CATEGORIES as readonly string[]).includes(t.category)) {
      throw new ForbiddenException('Ticket is not a PF Team category');
    }
    if (t.assignedToUserId && t.assignedToUserId !== userId) {
      throw new ForbiddenException('Ticket assigned to another PF user');
    }
    if (requireAssignment && !t.assignedToUserId) {
      throw new ForbiddenException(
        'Claim or assign the ticket before updating',
      );
    }
  }

  private assertPfStatusTransition(current: string, next: string) {
    if (next === 'CLOSED') {
      throw new BadRequestException(
        'PF Team must resolve the ticket before admin/client closure',
      );
    }
    if (current === 'OPEN' && next === 'RESOLVED') {
      throw new BadRequestException(
        'Move ticket to IN_PROGRESS before resolve',
      );
    }
  }

  private assertEmployeeTicketScope(t: HelpdeskTicketEntity, user: ReqUser) {
    if (user.roleCode !== 'EMPLOYEE') return;
    if (t.createdByUserId !== user.id || t.clientId !== user.clientId) {
      throw new ForbiddenException('Not your ticket');
    }
  }

  /**
   * Used by FilesService when authorizing a helpdesk attachment download.
   * Loads the ticket that owns the given message id so the caller can
   * enforce role-based scope (CLIENT tenant match, CRM assignment,
   * PF_TEAM category + assignment).
   */
  async getTicketForMessage(
    messageId: string,
  ): Promise<HelpdeskTicketEntity | null> {
    const msg = await this.msgRepo.findOne({ where: { id: messageId } });
    if (!msg) return null;
    return this.ticketRepo.findOne({ where: { id: msg.ticketId } });
  }

  async listMessages(user: ReqUser, ticketId: string) {
    const t = await this.ticketRepo.findOne({ where: { id: ticketId } });
    if (!t) throw new BadRequestException('Ticket not found');
    if (user.roleCode === 'CLIENT')
      await assertClientRecord(this.dataSource, user, t.clientId, t.branchId);
    if (user?.roleCode === 'CLIENT' && user.clientId !== t.clientId) {
      throw new ForbiddenException('Invalid client');
    }
    if (user?.roleCode === 'CRM') {
      const clientIds = await this.crmAssignedClientIds(user.id);
      if (!clientIds.includes(t.clientId))
        throw new ForbiddenException('Not assigned to this client');
    }
    if (user?.roleCode === 'PF_TEAM') {
      this.assertPfTeamScope(t, user.id);
    }
    this.assertEmployeeTicketScope(t, user);
    const qb = this.msgRepo
      .createQueryBuilder('m')
      .leftJoin('users', 'u', 'u.id = m.sender_user_id')
      .addSelect('u.name', 'senderName')
      .leftJoin('roles', 'role', 'role.id=u.role_id')
      .addSelect('role.code', 'senderRole')
      .where('m.ticket_id = :id', { id: ticketId });
    qb.orderBy('m.created_at', 'ASC');
    const raw = await qb.getRawAndEntities();
    const files = raw.entities.length
      ? await this.fileRepo.find({
          where: { messageId: In(raw.entities.map((msg) => msg.id)) },
        })
      : [];
    return raw.entities.map((msg, i) => ({
      ...msg,
      senderName: raw.raw[i]?.senderName ?? null,
      senderRole: raw.raw[i]?.senderRole ?? null,
      attachments: files
        .filter((f) => f.messageId === msg.id)
        .map((f) => ({
          name: f.fileName,
          url: '/' + f.filePath.replace(/^\/+/, ''),
        })),
    }));
  }

  async postMessage(user: ReqUser, ticketId: string, dto: PostMessageDto) {
    const t = await this.ticketRepo.findOne({ where: { id: ticketId } });
    if (!t) throw new BadRequestException('Ticket not found');
    if (user.roleCode === 'CLIENT')
      await assertClientRecord(this.dataSource, user, t.clientId, t.branchId);
    if (user?.roleCode === 'CLIENT' && user.clientId !== t.clientId) {
      throw new ForbiddenException('Invalid client');
    }
    if (user?.roleCode === 'CRM') {
      const clientIds = await this.crmAssignedClientIds(user.id);
      if (!clientIds.includes(t.clientId))
        throw new ForbiddenException('Not assigned to this client');
    }
    if (user?.roleCode === 'PF_TEAM') {
      this.assertPfTeamScope(t, user.id, true);
    }
    this.assertEmployeeTicketScope(t, user);
    const message = this.msgRepo.create({
      message: dto.message,
      ticketId,
      senderUserId: user.id,
    });
    return this.msgRepo.save(message);
  }

  // ── ESS (Employee) Helpdesk ────────────────────────────
  async essListTickets(user: ReqUser, q: Record<string, string>) {
    if (!user?.id) throw new BadRequestException('Invalid user');
    const qb = this.ticketRepo
      .createQueryBuilder('t')
      .where('t.created_by_user_id = :uid', { uid: user.id })
      .andWhere('t.client_id = :clientId', { clientId: user.clientId });
    qb.andWhere(requestScopeSql(q?.recordScope));
    if (q?.status) qb.andWhere('t.status = :s', { s: q.status });
    if (q?.category) qb.andWhere('t.category = :cat', { cat: q.category });
    if (q?.branchId)
      qb.andWhere('t.branch_id = :requestBranch', {
        requestBranch: q.branchId,
      });
    qb.orderBy('t.created_at', 'DESC');
    return qb.getMany();
  }

  async essCreateTicket(user: ReqUser, dto: CreateTicketDto) {
    if (dto.isTest)
      throw new BadRequestException(
        'Employee tickets do not support test scope',
      );
    const category = String(dto.category || '').toUpperCase();
    const priority = String(dto.priority || 'NORMAL').toUpperCase();
    const allowedCategories = ['PF', 'ESI', 'PAYSLIP'];
    if (!allowedCategories.includes(category)) {
      throw new BadRequestException(
        `Category must be one of: ${allowedCategories.join(', ')}`,
      );
    }
    if (!(HELP_DESK_PRIORITY as readonly string[]).includes(priority)) {
      throw new BadRequestException('Invalid ticket priority');
    }
    const now = new Date();
    const hours =
      priority === 'CRITICAL'
        ? 24
        : priority === 'HIGH'
          ? 48
          : priority === 'LOW'
            ? 120
            : 72;
    const slaDue = new Date(now.getTime() + hours * 60 * 60 * 1000);
    const ticket = this.ticketRepo.create({
      category,
      subCategory: dto.subCategory ?? null,
      description: dto.description,
      clientId: user.clientId!,
      branchId: user.branchIds?.[0] ?? null,
      employeeRef: user.employeeId ?? null,
      createdByUserId: user.id,
      status: 'OPEN',
      priority,
      slaDueAt: slaDue,
    });
    return this.ticketRepo.save(ticket);
  }

  async essGetTicket(user: ReqUser, ticketId: string) {
    const t = await this.ticketRepo.findOne({ where: { id: ticketId } });
    if (!t) throw new BadRequestException('Ticket not found');
    if (t.createdByUserId !== user.id || t.clientId !== user.clientId) {
      throw new ForbiddenException('Not your ticket');
    }
    return t;
  }

  /** Aggregated PF Team dashboard KPIs, category/client breakdowns, and recent open tickets */
  async getPfTeamStats(user: ReqUser) {
    if (!user?.id || user.roleCode !== 'PF_TEAM') {
      throw new ForbiddenException('PF Team access required');
    }

    const baseScope = this.ticketRepo
      .createQueryBuilder('t')
      .where('t.category IN (:...cats)', { cats: [...PF_TEAM_CATEGORIES] })
      .andWhere(
        '(t.assigned_to_user_id IS NULL OR t.assigned_to_user_id = :uid)',
        { uid: user.id },
      )
      .andWhere(requestScopeSql());

    const [summaryRow, catRows, clientRows, recentOpen] = await Promise.all([
      baseScope
        .clone()
        .select([
          'COUNT(*)::int AS total',
          "COUNT(*) FILTER (WHERE t.status = 'OPEN')::int AS open",
          'COUNT(*) FILTER (WHERE t.status = \'IN_PROGRESS\')::int AS "inProgress"',
          'COUNT(*) FILTER (WHERE t.status = \'AWAITING_CLIENT\')::int AS "awaitingClient"',
          "COUNT(*) FILTER (WHERE t.status = 'RESOLVED')::int AS resolved",
          "COUNT(*) FILTER (WHERE t.status = 'CLOSED')::int AS closed",
          "COUNT(*) FILTER (WHERE t.sla_due_at IS NOT NULL AND t.sla_due_at < NOW() AND t.status NOT IN ('RESOLVED', 'CLOSED'))::int AS \"slaBreached\"",
        ])
        .getRawOne<Record<string, number | string>>(),
      baseScope
        .clone()
        .select(['t.category AS category', 'COUNT(*)::int AS count'])
        .groupBy('t.category')
        .orderBy('count', 'DESC')
        .getRawMany<{ category: string; count: number | string }>(),
      baseScope
        .clone()
        .leftJoin('clients', 'c', 'c.id = t.client_id')
        .select([
          't.client_id AS "clientId"',
          'COALESCE(c.client_name, \'Unknown\') AS "clientName"',
          'COUNT(*)::int AS total',
          "COUNT(*) FILTER (WHERE t.status IN ('OPEN', 'IN_PROGRESS', 'AWAITING_CLIENT'))::int AS open",
        ])
        .groupBy('t.client_id')
        .addGroupBy('c.client_name')
        .orderBy('total', 'DESC')
        .limit(20)
        .getRawMany<{
          clientId: string;
          clientName: string;
          total: number | string;
          open: number | string;
        }>(),
      baseScope
        .clone()
        .leftJoinAndSelect('t.client', 'c')
        .andWhere("t.status IN ('OPEN', 'IN_PROGRESS', 'AWAITING_CLIENT')")
        .orderBy('t.created_at', 'DESC')
        .take(8)
        .getMany(),
    ]);

    return {
      total: Number(summaryRow?.total ?? 0),
      open: Number(summaryRow?.open ?? 0),
      inProgress: Number(summaryRow?.inProgress ?? 0),
      awaitingClient: Number(summaryRow?.awaitingClient ?? 0),
      resolved: Number(summaryRow?.resolved ?? 0),
      closed: Number(summaryRow?.closed ?? 0),
      slaBreached: Number(summaryRow?.slaBreached ?? 0),
      byCategory: catRows.map((r) => ({
        category: r.category || 'OTHER',
        count: Number(r.count ?? 0),
      })),
      byClient: clientRows.map((r) => ({
        clientId: r.clientId,
        clientName: r.clientName || 'Unknown',
        total: Number(r.total ?? 0),
        open: Number(r.open ?? 0),
      })),
      recentOpen,
    };
  }
}
