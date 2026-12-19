import { promises as attachmentFs } from 'fs';
import * as attachmentPath from 'path';
import { randomUUID } from 'crypto';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import * as fs from 'fs';
import * as path from 'path';
import type { Response } from 'express';
import { NotificationEntity } from './entities/notification.entity';
import { NotificationMessageEntity } from './entities/notification-message.entity';
import { NotificationReadEntity } from './entities/notification-read.entity';
import { CreateNotificationDto } from './dto/create-notification.dto';
import { ReplyNotificationDto } from './dto/reply-notification.dto';
import { ListNotificationsDto } from './dto/list-notifications.dto';
import { RaiseNotificationDto } from './dto/raise-notification.dto';
import { ClientAssignment } from '../assignments/entities/client-assignment.entity';
import { ReqUser } from '../access/access-scope.service';

type RoleCode =
  | 'ADMIN'
  | 'CRM'
  | 'AUDITOR'
  | 'CLIENT'
  | 'CONTRACTOR'
  | 'CEO'
  | 'CCO';
type UserCtx = { id: string; role: string };

type NotificationsListQuery = {
  clientId?: string;
  queryType?: string;
  q?: string;
  page?: string | number;
  limit?: string | number;
  status?: string;
  unreadOnly?: string | number;
};

@Injectable()
export class NotificationsService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(NotificationEntity)
    private readonly threadsRepo: Repository<NotificationEntity>,
    @InjectRepository(NotificationMessageEntity)
    private readonly messagesRepo: Repository<NotificationMessageEntity>,
    @InjectRepository(NotificationReadEntity)
    private readonly readsRepo: Repository<NotificationReadEntity>,
    @InjectRepository(ClientAssignment)
    private readonly assignmentsRepo: Repository<ClientAssignment>,
  ) {}

  // -------------------------
  // Routing helpers
  // -------------------------

  private async findAnyAdminUserId(manager?: EntityManager): Promise<string> {
    const rows = await (manager ?? this.dataSource).query(
      `
      SELECT u.id
      FROM users u
      JOIN roles r ON r.id = u.role_id
      WHERE r.code = 'ADMIN' AND u.is_active = true AND u.deleted_at IS NULL
      ORDER BY u.created_at ASC
      LIMIT 1
      `,
    );
    const id = rows?.[0]?.id as string | undefined;
    if (!id)
      throw new BadRequestException(
        'No ADMIN user found to route TECHNICAL query',
      );
    return id;
  }

  private async resolveAssigneeUserId(
    dto: CreateNotificationDto,
    manager?: EntityManager,
    actorUserId?: string,
    actorRole?: string,
  ): Promise<string> {
    // TECHNICAL always goes to Admin
    if (dto.queryType === 'TECHNICAL') return this.findAnyAdminUserId(manager);

    // If there is no client context, route to Admin as safe fallback
    if (!dto.clientId) return this.findAnyAdminUserId(manager);

    // An audit notice raised by an auditor is news about the audit, not a
    // question for an auditor: "Audit report for task", "Overdue audit NC".
    // It goes to the company's CRM, who acts on it. Audit queries from
    // everyone else still go to the company's auditor.
    const assignmentType =
      dto.queryType === 'COMPLIANCE'
        ? 'CRM'
        : dto.queryType === 'AUDIT'
          ? actorRole === 'AUDITOR'
            ? 'CRM'
            : 'AUDITOR'
          : null;
    // GENERAL -> Admin by default (keeps behaviour predictable)
    if (!assignmentType) return this.findAnyAdminUserId(manager);

    /*
     * client_assignments_current, not the legacy client_assignments table.
     *
     * Assignment changes and the automatic rotation write
     * client_assignments_current; nothing in the application writes the
     * legacy table. Routing from it sent a query to whoever was assigned when
     * that table was last populated, or to Admin when it held no row, instead
     * of the company's present CRM or auditor. raise() already reads the
     * current table; this is the same lookup.
     */
    const rows: Array<{ user_id: string }> = await (
      manager ?? this.dataSource
    ).query(
      `
      SELECT ca.assigned_to_user_id AS user_id
      FROM client_assignments_current ca
      JOIN users u ON u.id = ca.assigned_to_user_id
      WHERE ca.client_id = $1
        AND ca.assignment_type = $2
        AND u.is_active = true AND u.deleted_at IS NULL
      LIMIT 1
      `,
      [dto.clientId, assignmentType],
    );
    const assignedUserId = rows?.[0]?.user_id;
    // A query is never routed back to the person raising it. A notice the
    // assigned CRM raises themselves keeps going to Admin, as it did while
    // the legacy table had no match.
    if (assignedUserId && assignedUserId !== actorUserId) return assignedUserId;
    return this.findAnyAdminUserId(manager);
  }

  // -------------------------
  // Ticket lookup
  // -------------------------

  async findThreadsBySubject(
    subject: string,
    clientId?: string,
  ): Promise<NotificationEntity[]> {
    const qb = this.threadsRepo
      .createQueryBuilder('t')
      .where('t.subject = :subject', { subject });

    if (clientId) {
      qb.andWhere('t.clientId = :clientId', { clientId });
    }

    return qb.orderBy('t.createdAt', 'DESC').getMany();
  }

  // -------------------------
  // Ticket creation
  // -------------------------

  async createTicket(
    actorUserId: string,
    _actorRole: string,
    dto: CreateNotificationDto,
    transactionManager?: EntityManager,
  ): Promise<{
    threadId: string;
    assignedTo: { userId: string | null; roleCode: RoleCode | null };
    status: 'OPEN' | 'CLOSED';
  }> {
    const toUserId = await this.resolveAssigneeUserId(
      dto,
      transactionManager,
      actorUserId,
      _actorRole,
    );

    const create = (manager: EntityManager) =>
      this.saveThread(manager, {
        dto,
        fromUserId: actorUserId,
        fromRole: _actorRole,
        toUserId,
        markSenderRead: true,
      });
    return transactionManager
      ? create(transactionManager)
      : this.dataSource.transaction(create);
  }

  /**
   * Deliver a notice to one named person.
   *
   * createTicket() treats its first argument as the person RAISING a query
   * and works out the recipient from the query type. Reminders used to be
   * sent through it with the person the reminder was FOR in that position,
   * so a "Task Due Soon" meant for a contractor was recorded as raised by
   * the contractor, marked as already read for them, and routed on to the
   * company's CRM as if the contractor had asked something.
   *
   * This addresses the thread to toUserId and leaves it unread for them.
   * Without fromUserId the sender is the system (recorded against an Admin
   * user with role SYSTEM); with it, the sender is the person whose action
   * caused the notice, so a reply goes back to them.
   *
   * Every such thread carries a source key. A thread without one is a query
   * a person wrote and is waiting on; the auditor's My Work queue lists
   * those as queries to answer. A notice needs no answer, and the key keeps
   * it out of that list the same way it does for automation notices.
   */
  async notifyUser(
    toUserId: string,
    dto: CreateNotificationDto,
    options: {
      fromUserId?: string;
      fromRole?: string;
      manager?: EntityManager;
    } = {},
  ): Promise<{
    threadId: string;
    assignedTo: { userId: string | null; roleCode: RoleCode | null };
    status: 'OPEN' | 'CLOSED';
  }> {
    if (!toUserId) throw new BadRequestException('Recipient is required.');
    const fromUserId =
      options.fromUserId ?? (await this.findAnyAdminUserId(options.manager));
    const fromRole = options.fromUserId
      ? (options.fromRole ?? 'SYSTEM')
      : 'SYSTEM';
    const create = (manager: EntityManager) =>
      this.saveThread(manager, {
        dto,
        fromUserId,
        fromRole,
        toUserId,
        // The sender has seen their own notice; the recipient has not, even
        // when the system sender and the recipient are the same Admin user.
        markSenderRead: fromUserId !== toUserId,
        sourceKey: `notice:${randomUUID()}`,
      });
    return options.manager
      ? create(options.manager)
      : this.dataSource.transaction(create);
  }

  private async saveThread(
    manager: EntityManager,
    input: {
      dto: CreateNotificationDto;
      fromUserId: string;
      fromRole: string;
      toUserId: string;
      markSenderRead: boolean;
      sourceKey?: string;
    },
  ) {
    const { dto, fromUserId, fromRole, toUserId } = input;
    const notification = manager.create(NotificationEntity, {
      subject: dto.subject,
      queryType: dto.queryType,
      priority: 2,
      status: 'OPEN',
      createdByUserId: fromUserId,
      createdByRole: fromRole,
      clientId: dto.clientId ?? null,
      branchId: dto.branchId ?? null,
      assignedToUserId: toUserId,
      assignedToRole: null,
      sourceKey: input.sourceKey ?? null,
    });
    const saved = await manager.save(NotificationEntity, notification);

    const firstMsg = manager.create(NotificationMessageEntity, {
      notificationId: saved.id,
      senderUserId: fromUserId,
      message: dto.message,
      attachmentPath: null,
    });
    await manager.save(NotificationMessageEntity, firstMsg);

    if (input.markSenderRead)
      await manager.save(NotificationReadEntity, {
        notificationId: saved.id,
        userId: fromUserId,
        lastReadAt: new Date(),
      });

    // Determine role of assignee (via DB)
    const roleRows = await manager.query(
      `
      SELECT r.code
      FROM users u
      JOIN roles r ON r.id = u.role_id
      WHERE u.id = $1
      LIMIT 1
      `,
      [toUserId],
    );
    const roleCode = (roleRows?.[0]?.code ?? null) as RoleCode | null;

    return {
      threadId: saved.id,
      assignedTo: { userId: toUserId, roleCode },
      status: 'OPEN' as const,
    };
  }

  // -------------------------
  // Shared inbox APIs
  // -------------------------

  private normalizePaging(q: NotificationsListQuery) {
    const page = Math.max(1, Number(q?.page ?? 1));
    const limit = Math.min(100, Math.max(10, Number(q?.limit ?? 20)));
    return { page, limit, skip: (page - 1) * limit };
  }

  private canAccessThread(user: ReqUser, thread: NotificationEntity): boolean {
    const roleCode = String(user?.roleCode || '');
    const userId: string | undefined = user?.id;
    if (!roleCode || !userId) return false;
    if (roleCode === 'ADMIN' || roleCode === 'CEO' || roleCode === 'CCO') {
      return true;
    }
    if (
      (roleCode === 'TIME_OFFICE_EXECUTIVE' ||
        roleCode === 'TIME_OFFICE_MANAGER') &&
      user.clientId &&
      thread.clientId === user.clientId &&
      typeof thread.sourceKey === 'string' &&
      thread.sourceKey.startsWith('time-office:')
    ) {
      return true;
    }
    return (
      thread.createdByUserId === userId || thread.assignedToUserId === userId
    );
  }

  private async listThreadsRaw(
    whereSql: string,
    params: unknown[],
    paging: { skip: number; limit: number },
  ) {
    const baseSql = `
      FROM notifications t
      LEFT JOIN users fu ON fu.id = t.created_by_user_id
      LEFT JOIN roles fr ON fr.id = fu.role_id
      LEFT JOIN users tu ON tu.id = t.assigned_to_user_id
      LEFT JOIN roles tr ON tr.id = tu.role_id
      LEFT JOIN clients c ON c.id = t.client_id
      LEFT JOIN client_branches b ON b.id = t.branch_id
      LEFT JOIN LATERAL (
        SELECT MAX(m.created_at) AS last_message_at
        FROM notification_messages m
        WHERE m.notification_id = t.id
      ) lm ON TRUE
      ${whereSql}
    `;

    const countSql = `SELECT COUNT(*)::int AS n ${baseSql}`;

    const rowsSql = `
      SELECT
        t.id,
        t.query_type AS "queryType",
        t.subject,
        t.client_id AS "clientId",
        c.client_name AS "clientName",
        t.branch_id AS "branchId",
        b.branchname AS "branchName",
        t.status,
        t.created_at AS "createdAt",
        t.updated_at AS "updatedAt",
        json_build_object(
          'id', fu.id,
          'name', fu.name,
          'roleCode', fr.code,
          'email', fu.email
        ) AS "createdBy",
        json_build_object(
          'id', tu.id,
          'name', tu.name,
          'roleCode', tr.code,
          'email', tu.email
        ) AS "assignedTo",
        COALESCE(lm.last_message_at, t.created_at) AS "lastMessageAt"
      ${baseSql}
      ORDER BY t.updated_at DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}
    `;

    const [countRow] = await this.dataSource.query(countSql, params);
    const total = countRow?.n ?? 0;
    const data = await this.dataSource.query(rowsSql, [
      ...params,
      paging.limit,
      paging.skip,
    ]);
    return { total, data };
  }

  async listTicketsForUser(user: ReqUser, q: NotificationsListQuery) {
    const { page, limit, skip } = this.normalizePaging(q);
    const status = q?.status;
    const unreadOnly = Number(q?.unreadOnly ?? 0) === 1;

    const params: unknown[] = [];
    const wheres: string[] = [];

    // Scope:
    // - ADMIN/CEO/CCO: all
    // - TIME_OFFICE_EXECUTIVE / TIME_OFFICE_MANAGER: own threads + shared company Time Office follow-up threads
    // - others: where assigned or created
    if (['ADMIN', 'CEO', 'CCO'].includes(String(user.roleCode))) {
      // no user filter known
    } else if (
      ['TIME_OFFICE_EXECUTIVE', 'TIME_OFFICE_MANAGER'].includes(
        String(user.roleCode),
      ) &&
      user.clientId
    ) {
      params.push(user.id, user.clientId);
      wheres.push(
        `(t.assigned_to_user_id = $1 OR t.created_by_user_id = $1 OR (t.client_id = $2 AND t.source_key LIKE 'time-office:%'))`,
      );
    } else {
      params.push(user.id);
      wheres.push(`(t.assigned_to_user_id = $1 OR t.created_by_user_id = $1)`);
    }

    if (q?.clientId) {
      params.push(q.clientId);
      wheres.push(`t.client_id = $${params.length}`);
    }
    if (q?.queryType) {
      params.push(q.queryType);
      wheres.push(`t.query_type = $${params.length}`);
    }
    if (q?.q) {
      params.push(`%${String(q.q).slice(0, 200)}%`);
      wheres.push(`t.subject ILIKE $${params.length}`);
    }
    if (status) {
      params.push(status);
      wheres.push(`t.status = $${params.length}`);
    }

    if (unreadOnly) {
      params.push(user.id);
      wheres.push(`NOT EXISTS (
        SELECT 1 FROM notification_reads r
        WHERE r.notification_id = t.id AND r.user_id = $${params.length}
      )`);
    }

    const whereSql = wheres.length ? `WHERE ${wheres.join(' AND ')}` : '';
    const { total, data } = await this.listThreadsRaw(whereSql, params, {
      skip,
      limit,
    });
    return { page, limit, total, data };
  }

  async listTicketsCreatedBy(user: ReqUser, q: NotificationsListQuery) {
    const { page, limit, skip } = this.normalizePaging(q);
    const status = q?.status;
    const unreadOnly = Number(q?.unreadOnly ?? 0) === 1;

    const params: unknown[] = [user.id];
    const wheres: string[] = [`t.created_by_user_id = $1`];

    if (q?.clientId) {
      params.push(q.clientId);
      wheres.push(`t.client_id = $${params.length}`);
    }
    if (q?.queryType) {
      params.push(q.queryType);
      wheres.push(`t.query_type = $${params.length}`);
    }
    if (q?.q) {
      params.push(`%${String(q.q).slice(0, 200)}%`);
      wheres.push(`t.subject ILIKE $${params.length}`);
    }
    if (status) {
      params.push(status);
      wheres.push(`t.status = $${params.length}`);
    }

    if (unreadOnly) {
      params.push(user.id);
      wheres.push(`NOT EXISTS (
        SELECT 1 FROM notification_reads r
        WHERE r.notification_id = t.id AND r.user_id = $${params.length}
      )`);
    }

    const whereSql = `WHERE ${wheres.join(' AND ')}`;
    const { total, data } = await this.listThreadsRaw(whereSql, params, {
      skip,
      limit,
    });
    return { page, limit, total, data };
  }

  async getThreadDetailForUser(user: ReqUser, threadId: string) {
    const thread = await this.threadsRepo.findOne({ where: { id: threadId } });
    if (!thread) throw new NotFoundException('Notification not found');
    if (!this.canAccessThread(user, thread))
      throw new BadRequestException('Access denied');

    const messages = await this.dataSource.query(
      `
      SELECT
        m.id,
        m.notification_id AS "notificationId",
        m.message,
        m.created_at AS "createdAt",
        CASE
          WHEN m.attachment_path IS NULL OR m.attachment_path = '' THEN '[]'::json
          ELSE json_build_array(json_build_object(
            'name', regexp_replace(m.attachment_path, '^.*[\\\\/]', ''),
            'url', '/api/v1/notifications/messages/' || m.id || '/attachment'
          ))
        END AS "attachments",
        json_build_object(
          'id', u.id,
          'name', u.name,
          'roleCode', r.code,
          'email', u.email
        ) AS "from"
      FROM notification_messages m
      LEFT JOIN users u ON u.id = m.sender_user_id
      LEFT JOIN roles r ON r.id = u.role_id
        WHERE m.notification_id = $1
      ORDER BY m.created_at ASC
      `,
      [threadId],
    );

    await this.markRead(threadId, user.id);

    return {
      thread: {
        id: thread.id,
        status: thread.status,
        queryType: thread.queryType,
        clientId: thread.clientId,
        branchId: thread.branchId,
        subject: thread.subject,
      },
      messages,
    };
  }

  async downloadMessageAttachmentForUser(
    user: ReqUser,
    messageId: string,
    res: Response,
  ) {
    const message = await this.messagesRepo.findOne({
      where: { id: messageId },
      relations: { notification: true },
    });
    if (!message) throw new NotFoundException('Message not found');
    if (
      !message.notification ||
      !this.canAccessThread(user, message.notification)
    ) {
      throw new ForbiddenException('Access denied');
    }
    if (!message.attachmentPath) {
      throw new NotFoundException('Attachment not found');
    }

    const resolved = this.resolveUploadPath(message.attachmentPath);
    if (!fs.existsSync(resolved)) {
      throw new NotFoundException('Attachment file not found');
    }

    return res.download(resolved, path.basename(resolved));
  }

  private resolveUploadPath(storedPath: string): string {
    if (
      /(^|[\\/])\.\.([\\/]|$)/.test(storedPath) ||
      path.isAbsolute(storedPath)
    ) {
      throw new ForbiddenException('Invalid attachment path');
    }

    const uploadsRoot = path.resolve(process.cwd(), 'uploads');
    const normalized = storedPath
      .replace(/^\/+/, '')
      .replace(/^uploads[\\/]/i, '');
    const resolved = path.resolve(uploadsRoot, normalized);
    const rel = path.relative(uploadsRoot, resolved);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new ForbiddenException('Invalid attachment path');
    }
    return resolved;
  }

  async replyAsUser(
    user: ReqUser,
    threadId: string,
    dto: ReplyNotificationDto,
    files: Express.Multer.File[] = [],
  ) {
    const thread = await this.threadsRepo.findOne({ where: { id: threadId } });
    if (!thread) throw new NotFoundException('Notification not found');
    if (!this.canAccessThread(user, thread))
      throw new BadRequestException('Access denied');

    if (dto.attachmentPath)
      throw new BadRequestException(
        'Upload the attachment using the file field',
      );
    if (!Array.isArray(files))
      throw new BadRequestException('Invalid attachment list');
    if (files.length > 5)
      throw new BadRequestException('At most five attachments are allowed');
    const allowed = new Set([
      'application/pdf',
      'image/png',
      'image/jpeg',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-excel',
    ]);
    for (const file of files) {
      if (
        !Buffer.isBuffer(file?.buffer) ||
        typeof file.originalname !== 'string' ||
        file.buffer.length > 10 * 1024 * 1024 ||
        !allowed.has(file.mimetype)
      )
        throw new BadRequestException('Invalid attachment type or size');
    }
    const savedPaths: string[] = [];
    try {
      if (files.length) {
        const directory = attachmentPath.join(
          'uploads',
          'notifications',
          thread.id,
        );
        await attachmentFs.mkdir(directory, { recursive: true });
        for (const file of files) {
          const name = attachmentPath
            .basename(file.originalname)
            .replace(/[^a-zA-Z0-9._-]/g, '_');
          const relative = attachmentPath
            .join(directory, `${randomUUID()}_${name}`)
            .replace(/\\/g, '/');
          await attachmentFs.writeFile(relative, file.buffer, { flag: 'wx' });
          savedPaths.push(relative);
        }
      }
      await this.dataSource.transaction(async (manager) => {
        const msg = manager.create(NotificationMessageEntity, {
          notificationId: threadId,
          senderUserId: user.id,
          message: dto.message,
          attachmentPath: savedPaths[0] ?? null,
        });
        await manager.save(NotificationMessageEntity, msg);
        for (const filePath of savedPaths.slice(1)) {
          await manager.save(
            NotificationMessageEntity,
            manager.create(NotificationMessageEntity, {
              notificationId: threadId,
              senderUserId: user.id,
              message: 'Additional attachment',
              attachmentPath: filePath,
            }),
          );
        }

        thread.status = 'OPEN';
        thread.updatedAt = new Date();
        await manager.save(NotificationEntity, thread);

        const existingRead = await manager.findOne(NotificationReadEntity, {
          where: { notificationId: threadId, userId: user.id },
        });
        if (existingRead) {
          existingRead.lastReadAt = new Date();
          await manager.save(NotificationReadEntity, existingRead);
        } else {
          await manager.save(NotificationReadEntity, {
            notificationId: threadId,
            userId: user.id,
            lastReadAt: new Date(),
          });
        }
      });
    } catch (error) {
      await Promise.all(
        savedPaths.map((file) =>
          attachmentFs.unlink(file).catch(() => undefined),
        ),
      );
      throw error;
    }
    return { ok: true };
  }

  async closeThread(user: ReqUser, threadId: string) {
    const thread = await this.threadsRepo.findOne({ where: { id: threadId } });
    if (!thread) throw new NotFoundException('Notification not found');
    if (!this.canAccessThread(user, thread))
      throw new BadRequestException('Access denied');
    thread.status = 'CLOSED';
    thread.updatedAt = new Date();
    await this.threadsRepo.save(thread);
    return { status: 'CLOSED' };
  }

  async reopenThread(user: ReqUser, threadId: string) {
    const thread = await this.threadsRepo.findOne({ where: { id: threadId } });
    if (!thread) throw new NotFoundException('Notification not found');
    if (!this.canAccessThread(user, thread))
      throw new BadRequestException('Access denied');
    thread.status = 'OPEN';
    thread.updatedAt = new Date();
    await this.threadsRepo.save(thread);
    return { status: 'OPEN' };
  }

  // -------------------------
  // Admin APIs
  // -------------------------

  async listTicketsForAdmin(adminUserId: string, q: ListNotificationsDto) {
    const { page, limit, skip } = this.normalizePaging(q);
    const params: unknown[] = [];
    const wheres: string[] = [];

    if (q.status) {
      params.push(q.status);
      wheres.push(`t.status = $${params.length}`);
    }
    if (q.queryType) {
      params.push(q.queryType);
      wheres.push(`t.query_type = $${params.length}`);
    }
    if (q.clientId) {
      params.push(q.clientId);
      wheres.push(`t.client_id = $${params.length}`);
    }
    if (q.assignedToUserId) {
      params.push(q.assignedToUserId);
      wheres.push(`t.assigned_to_user_id = $${params.length}`);
    }
    if (q.unreadOnly === 1) {
      params.push(adminUserId);
      wheres.push(
        `NOT EXISTS (SELECT 1 FROM notification_reads r WHERE r.notification_id = t.id AND r.user_id = $${params.length})`,
      );
    }

    const whereSql = wheres.length ? `WHERE ${wheres.join(' AND ')}` : '';
    const { total, data } = await this.listThreadsRaw(whereSql, params, {
      skip,
      limit,
    });

    return { page, limit, total, data, rows: data };
  }

  async getTicketDetailForAdmin(threadId: string) {
    const thread = await this.threadsRepo.findOne({ where: { id: threadId } });
    if (!thread) throw new NotFoundException('Notification not found');
    const messages = await this.messagesRepo.find({
      where: { notificationId: threadId },
      order: { createdAt: 'ASC' },
    });
    return { ticket: thread, messages };
  }

  async replyAsAdmin(
    adminUserId: string,
    _adminRole: string,
    threadId: string,
    dto: ReplyNotificationDto,
  ) {
    if (dto.attachmentPath)
      throw new BadRequestException(
        'Upload attachments through the reply file field',
      );

    const thread = await this.threadsRepo.findOne({ where: { id: threadId } });
    if (!thread) throw new NotFoundException('Notification not found');
    await this.dataSource.transaction(async (manager) => {
      const msg = manager.create(NotificationMessageEntity, {
        notificationId: threadId,
        senderUserId: adminUserId,
        message: dto.message,
        attachmentPath: dto.attachmentPath ?? null,
      });
      await manager.save(NotificationMessageEntity, msg);
      thread.status = 'OPEN';
      thread.updatedAt = new Date();
      await manager.save(NotificationEntity, thread);
      const existingRead = await manager.findOne(NotificationReadEntity, {
        where: { notificationId: threadId, userId: adminUserId },
      });
      if (existingRead) {
        existingRead.lastReadAt = new Date();
        await manager.save(NotificationReadEntity, existingRead);
      } else {
        await manager.save(NotificationReadEntity, {
          notificationId: threadId,
          userId: adminUserId,
          lastReadAt: new Date(),
        });
      }
    });
    return { ok: true };
  }

  async markRead(threadId: string, userId: string) {
    const existing = await this.readsRepo.findOne({
      where: { notificationId: threadId, userId },
    });
    if (existing) {
      existing.lastReadAt = new Date();
      await this.readsRepo.save(existing);
      return { ok: true };
    }
    await this.readsRepo.save({
      notificationId: threadId,
      userId,
      lastReadAt: new Date(),
    });
    return { ok: true };
  }

  async setStatus(threadId: string, status: string) {
    const allowed = ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'];
    if (!allowed.includes(status))
      throw new BadRequestException('Invalid status');
    const thread = await this.threadsRepo.findOne({ where: { id: threadId } });
    if (!thread) throw new NotFoundException('Notification not found');
    thread.status = status;
    thread.updatedAt = new Date();
    await this.threadsRepo.save(thread);
    return { ok: true };
  }

  // -------------------------
  // Simple Notification System (Direct Routing)
  // Alternative to thread-based system above
  // -------------------------

  /**
   * Find admin recipient for TECHNICAL queries
   * @returns Admin user ID and role
   */
  private async findAdminRecipient(): Promise<{
    userId: string;
    role: string;
  }> {
    const rows = await this.dataSource.query(
      `SELECT u.id, r.code AS role FROM users u JOIN roles r ON r.id = u.role_id WHERE r.code = 'ADMIN' AND u.is_active = TRUE AND u.deleted_at IS NULL ORDER BY u.created_at ASC LIMIT 1`,
      [],
    );
    if (!rows?.length)
      throw new NotFoundException(
        'No active ADMIN found for technical queries.',
      );
    return { userId: rows[0].id, role: rows[0].role };
  }

  /**
   * Find assigned CRM or AUDITOR for a client
   * @param clientId - Client UUID
   * @param assignmentType - 'CRM' or 'AUDITOR'
   * @returns User ID and role if found, null otherwise
   */
  private async findAssignedUser(
    clientId: string,
    assignmentType: 'CRM' | 'AUDITOR',
  ) {
    const rows = await this.dataSource.query(
      `
      SELECT ca.assigned_to_user_id AS user_id, r.code AS role
      FROM client_assignments_current ca
      JOIN users u ON u.id = ca.assigned_to_user_id
      JOIN roles r ON r.id = u.role_id
      WHERE ca.client_id = $1
        AND ca.assignment_type = $2
        AND u.is_active = TRUE
      LIMIT 1
      `,
      [clientId, assignmentType],
    );

    if (!rows?.length) return null;
    return { userId: rows[0].user_id, role: rows[0].role };
  }

  /**
   * Raise a notification with automatic recipient routing
   *
   * Routing rules:
   * - TECHNICAL → ADMIN
   * - COMPLIANCE → CRM (fallback: ADMIN)
   * - AUDIT → AUDITOR (fallback: ADMIN)
   *
   * @param fromUser - User raising the notification (from req.user)
   * @param dto - Notification details
   * @returns Status, notification ID, and routed recipient info
   */
  async raise(fromUser: UserCtx, dto: RaiseNotificationDto) {
    // Validation for types that require clientId
    if (
      (dto.queryType === 'COMPLIANCE' || dto.queryType === 'AUDIT') &&
      !dto.clientId
    ) {
      throw new BadRequestException(
        'clientId is required for COMPLIANCE and AUDIT queries.',
      );
    }

    let recipient: { userId: string; role: string } | null = null;

    // Routing logic
    if (dto.queryType === 'TECHNICAL') {
      recipient = await this.findAdminRecipient();
    } else if (dto.queryType === 'COMPLIANCE') {
      recipient = await this.findAssignedUser(dto.clientId!, 'CRM');
      if (!recipient) {
        // fallback to admin if CRM missing
        recipient = await this.findAdminRecipient();
      }
    } else if (dto.queryType === 'AUDIT') {
      recipient = await this.findAssignedUser(dto.clientId!, 'AUDITOR');
      if (!recipient) {
        // fallback to admin if auditor missing
        recipient = await this.findAdminRecipient();
      }
    }

    if (!recipient)
      throw new NotFoundException('No recipient could be determined.');

    const repo = this.dataSource.getRepository(NotificationEntity);

    const saved = await repo.save(
      repo.create({
        createdByUserId: fromUser.id,
        createdByRole: fromUser.role,
        assignedToUserId: recipient.userId,
        assignedToRole: recipient.role,
        clientId: dto.clientId ?? null,
        branchId: dto.branchId ?? null,
        queryType: dto.queryType,
        subject: dto.subject,
        status: 'OPEN',
        priority: 2,
        isArchived: false,
      }),
    );

    return {
      status: 'SENT',
      notificationId: saved.id,
      routedToRole: recipient.role,
      routedToUserId: recipient.userId,
    };
  }

  /**
   * Reply to an existing notification
   * Creates a new notification row that goes back to the original sender
   * Marks parent as READ
   *
   * @param fromUser - User replying (from req.user)
   * @param parentNotificationId - Parent notification UUID
   * @param message - Reply message
   * @returns Status and new notification ID
   */
  async reply(
    fromUser: UserCtx,
    parentNotificationId: string,
    _message: string,
  ) {
    const repo = this.dataSource.getRepository(NotificationEntity);

    const parent = await repo.findOne({ where: { id: parentNotificationId } });
    if (!parent) throw new NotFoundException('Parent notification not found.');
    // Anyone could reply into any notification by id, and the reply goes to
    // the parent's sender. Same rule as the thread endpoints: a participant,
    // or a global role.
    if (
      !this.canAccessThread(
        { id: fromUser.id, roleCode: fromUser.role } as ReqUser,
        parent,
      )
    )
      throw new NotFoundException('Parent notification not found.');

    // reply goes back to original sender
    const saved = await repo.save(
      repo.create({
        createdByUserId: fromUser.id,
        createdByRole: fromUser.role,
        assignedToUserId: parent.createdByUserId,
        assignedToRole: parent.createdByRole,
        clientId: parent.clientId,
        branchId: parent.branchId,
        queryType: parent.queryType,
        subject: `Re: ${parent.subject}`,
        status: 'OPEN',
        priority: parent.priority,
        isArchived: false,
      }),
    );

    // mark parent as READ (optional)
    if (parent.status === 'OPEN') {
      parent.readAt = new Date();
      await repo.save(parent);
    }

    return { status: 'SENT', notificationId: saved.id };
  }

  /* ─── System Notifications (cron / auto-generated) ─── */

  /**
   * Create a system notification with dedup via source_key.
   * Returns existing record if already created (idempotent).
   */
  async createSystemNotification(input: {
    clientId: string;
    sourceKey: string;
    subject: string;
    message: string;
    branchId?: string;
    queryType?: string;
    priority?: number;
  }): Promise<NotificationEntity> {
    // Dedup: if source_key already exists for this client, skip
    const existing = await this.threadsRepo.findOne({
      where: { clientId: input.clientId, sourceKey: input.sourceKey },
    });
    if (existing) return existing;

    const adminUserId = await this.findAnyAdminUserId();

    return this.dataSource.transaction(async (manager) => {
      const thread = manager.create(NotificationEntity, {
        subject: input.subject,
        queryType: input.queryType || 'COMPLIANCE',
        priority: input.priority ?? 1, // 1 = high
        status: 'OPEN',
        createdByUserId: adminUserId,
        createdByRole: 'SYSTEM',
        clientId: input.clientId,
        branchId: input.branchId ?? null,
        assignedToUserId: adminUserId,
        assignedToRole: 'ADMIN',
        sourceKey: input.sourceKey,
      });
      const saved = await manager.save(NotificationEntity, thread);

      const msg = manager.create(NotificationMessageEntity, {
        notificationId: saved.id,
        senderUserId: adminUserId,
        message: input.message,
        attachmentPath: null,
      });
      await manager.save(NotificationMessageEntity, msg);

      return saved;
    });
  }
}
