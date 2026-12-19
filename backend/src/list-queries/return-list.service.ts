import { addCalendarDays, operationalDate } from '../common/operational-date';
import { Injectable } from '@nestjs/common';
import { DataSource, SelectQueryBuilder } from 'typeorm';
import { AccessScopeService, ReqUser } from '../access/access-scope.service';
import { ScopedListQueryDto } from '../common/dto/scoped-list-query.dto';
import { Page } from '../common/types/page.type';
import {
  applySearch,
  applySort,
  paginate,
  SortConfig,
} from '../common/db/paginate-qb';
import { ComplianceReturnEntity } from '../returns/entities/compliance-return.entity';

type DueKpis = {
  overdue: number;
  dueSoon: number;
  thisMonth: number;
  completed: number;
  /** Part of `completed`: submitted, but the CRM has not approved it yet. */
  awaitingApproval: number;
};

@Injectable()
export class ReturnListService {
  constructor(
    private readonly ds: DataSource,
    private readonly scope: AccessScopeService,
  ) {}

  private readonly searchFields = [
    'client.clientName',
    'branch.branchName',
    'r.lawType',
    'r.returnType',
    'r.periodLabel',
  ];

  private readonly sortConfig: SortConfig = {
    sortMap: {
      dueDate: 'r.dueDate',
      status: 'r.status',
      act: 'r.lawType',
      title: 'r.returnType',
      branchName: 'branch.branchName',
      clientName: 'client.clientName',
      updatedAt: 'r.updatedAt',
    },
    defaultSort: 'r.dueDate',
    defaultOrder: 'ASC',
  };

  /**
   * Unified returns / due-items list.
   * Supports CRM Returns, Client Returns, CRM Renewals/Amendments via `category` filter.
   */
  async list(
    user: ReqUser,
    q: ScopedListQueryDto,
  ): Promise<Page<Record<string, unknown>>> {
    const page = await paginate(await this.listQuery(user, q), q.page, q.limit);
    return {
      ...page,
      items: page.items.map((row) => this.toDueItemRow(row)),
    };
  }

  /** Every matching row: a download must not stop at one screen page. */
  async exportRows(
    user: ReqUser,
    q: ScopedListQueryDto,
  ): Promise<Record<string, unknown>[]> {
    const rows = await (await this.listQuery(user, q)).getMany();
    return rows.map((row) => this.toDueItemRow(row));
  }

  private async listQuery(user: ReqUser, q: ScopedListQueryDto) {
    const scopeResult = await this.scope.getScope(user);
    const qb = this.ds
      .getRepository(ComplianceReturnEntity)
      .createQueryBuilder('r')
      .leftJoinAndSelect('r.client', 'client')
      .leftJoinAndSelect('r.branch', 'branch')
      .where('r.isDeleted = :del', { del: false });

    this.scope.applyToQb(qb, scopeResult, {
      clientPath: 'r.clientId',
      branchPath: 'r.branchId',
    });

    const cid = this.scope.resolveClientId(user, q.clientId);
    if (cid) qb.andWhere('r.clientId = :cid', { cid });
    const bid = this.scope.resolveBranchId(user, q.branchId);
    if (bid) qb.andWhere('r.branchId = :bid', { bid });

    if (q.status) qb.andWhere('r.status = :s', { s: q.status.toUpperCase() });
    this.applyCategory(qb, q.category);
    if (q.month) {
      const [y, m] = q.month.split('-').map(Number);
      qb.andWhere('r.periodYear = :py', { py: y });
      qb.andWhere('r.periodMonth = :pm', { pm: m });
    }
    if (q.tab) this.applyTab(qb, q.tab);

    applySearch(qb, q.q, this.searchFields);
    applySort(qb, q.sort, q.order, this.sortConfig);
    return qb;
  }

  async kpis(user: ReqUser, q: ScopedListQueryDto): Promise<DueKpis> {
    const scopeResult = await this.scope.getScope(user);
    const today = operationalDate();
    const soon = addCalendarDays(today, 7);
    const monthStart = `${today.slice(0, 7)}-01`;
    const qb = this.ds
      .getRepository(ComplianceReturnEntity)
      .createQueryBuilder('r')
      .select([
        `COUNT(*) FILTER (
          WHERE r.dueDate < :today
            AND r.status NOT IN ('APPROVED','SUBMITTED','NOT_APPLICABLE')
        )::int AS overdue`,
        `COUNT(*) FILTER (
          WHERE r.dueDate >= :today
            AND r.dueDate <= :soon
            AND r.status NOT IN ('APPROVED','SUBMITTED','NOT_APPLICABLE')
        )::int AS "dueSoon"`,
        `COUNT(*) FILTER (
          WHERE r.dueDate >= :monthStart::date
            AND r.dueDate < (:monthStart::date + interval '1 month')::date
            AND r.status NOT IN ('APPROVED','SUBMITTED','NOT_APPLICABLE')
        )::int AS "thisMonth"`,
        `COUNT(*) FILTER (WHERE r.status IN ('APPROVED','SUBMITTED'))::int AS completed`,
        `COUNT(*) FILTER (WHERE r.status = 'SUBMITTED')::int AS "awaitingApproval"`,
      ])
      .where('r.isDeleted = :del', { del: false })
      .setParameters({ today, soon, monthStart });

    this.scope.applyToQb(qb, scopeResult, {
      clientPath: 'r.clientId',
      branchPath: 'r.branchId',
    });

    const cid = this.scope.resolveClientId(user, q.clientId);
    if (cid) qb.andWhere('r.clientId = :cid', { cid });
    const bid = this.scope.resolveBranchId(user, q.branchId);
    if (bid) qb.andWhere('r.branchId = :bid', { bid });

    this.applyCategory(qb, q.category);
    if (q.month) {
      const [y, m] = q.month.split('-').map(Number);
      qb.andWhere('r.periodYear = :py', { py: y });
      qb.andWhere('r.periodMonth = :pm', { pm: m });
    }

    const raw = await qb.getRawOne<DueKpis | undefined>();
    return {
      overdue: Number(raw?.overdue || 0),
      dueSoon: Number(raw?.dueSoon || 0),
      thisMonth: Number(raw?.thisMonth || 0),
      completed: Number(raw?.completed || 0),
      awaitingApproval: Number(raw?.awaitingApproval || 0),
    };
  }

  private applyCategory(
    qb: SelectQueryBuilder<ComplianceReturnEntity>,
    category?: string,
  ) {
    if (!category) return;
    const cat = category.toUpperCase();

    if (cat === 'RENEWAL') {
      qb.andWhere('LOWER(r.returnType) LIKE :renewal', {
        renewal: '%renewal%',
      });
      return;
    }

    if (cat === 'AMENDMENT') {
      qb.andWhere('LOWER(r.returnType) LIKE :amend', { amend: '%amend%' });
      return;
    }

    if (cat === 'RETURN') {
      qb.andWhere('LOWER(r.returnType) NOT LIKE :renewal', {
        renewal: '%renewal%',
      });
      qb.andWhere('LOWER(r.returnType) NOT LIKE :amend', { amend: '%amend%' });
      return;
    }

    // Backward compatibility: direct law-type based filter
    qb.andWhere('UPPER(r.lawType) = :cat', { cat });
  }

  private toDueItemRow(row: ComplianceReturnEntity): Record<string, unknown> {
    const category = this.inferCategory(row.returnType);
    const status = this.toUiStatus(row.status, row.dueDate);
    const period =
      row.periodLabel ||
      this.periodFromYearMonth(row.periodYear, row.periodMonth);

    return {
      id: row.id,
      clientId: row.clientId,
      clientName: row.client?.clientName || '-',
      branchId: row.branchId || '',
      branchName: row.branch?.branchName || '-',
      category,
      act: row.lawType,
      title: row.returnType,
      period,
      dueDate: row.dueDate,
      filedDate: row.filedDate,
      status,
      approvalBlockedReason: this.approvalBlockedReason(row),
      canReject: ['IN_PROGRESS', 'SUBMITTED'].includes(row.status),
      assigneeRole: row.crmOwner ? 'CRM' : 'BRANCH',
      evidenceUrl: row.ackFilePath || row.challanFilePath || null,
      remarks: row.crmLastNote || null,
      lastUpdatedAt:
        row.updatedAt instanceof Date
          ? row.updatedAt.toISOString()
          : String(row.updatedAt || ''),
      ownerAssigned: row.crmOwner || null,
      lastReminderAt:
        row.crmLastReminderAt instanceof Date
          ? row.crmLastReminderAt.toISOString()
          : row.crmLastReminderAt
            ? String(row.crmLastReminderAt)
            : null,
    };
  }

  /** Same conditions ReturnsService checks when a CRM approves. */
  private approvalBlockedReason(row: ComplianceReturnEntity): string | null {
    if (row.status === 'APPROVED') return 'Already approved';
    if (row.status !== 'SUBMITTED')
      return 'Only a submitted filing can be approved';
    if (!row.ackFilePath) return 'Upload the acknowledgement before approving';
    if (!row.ackNumber)
      return 'Enter the acknowledgement number before approving';
    return null;
  }

  private inferCategory(
    returnType?: string | null,
  ): 'RETURN' | 'RENEWAL' | 'AMENDMENT' {
    const text = (returnType || '').toLowerCase();
    if (text.includes('renewal')) return 'RENEWAL';
    if (text.includes('amend')) return 'AMENDMENT';
    return 'RETURN';
  }

  private periodFromYearMonth(
    year?: number | null,
    month?: number | null,
  ): string | null {
    if (!year) return null;
    if (!month) return String(year);
    return `${year}-${String(month).padStart(2, '0')}`;
  }

  private toUiStatus(status: string, dueDate?: string | null) {
    if (!dueDate) return status;
    if (
      status === 'APPROVED' ||
      status === 'SUBMITTED' ||
      status === 'REJECTED' ||
      status === 'NOT_APPLICABLE'
    ) {
      return status;
    }
    const today = operationalDate();
    if (dueDate < today) return 'OVERDUE';
    return status;
  }

  private applyTab(
    qb: SelectQueryBuilder<ComplianceReturnEntity>,
    tab: string,
  ) {
    const today = operationalDate();
    const closedStatuses = ['APPROVED', 'SUBMITTED', 'NOT_APPLICABLE'];
    switch (tab.toUpperCase()) {
      case 'OVERDUE':
        qb.andWhere('r.dueDate < :today', { today });
        qb.andWhere('r.status NOT IN (:...done)', {
          done: closedStatuses,
        });
        break;
      case 'DUE_SOON': {
        qb.andWhere('r.dueDate >= :today', { today });
        qb.andWhere('r.dueDate <= :soon', {
          soon: addCalendarDays(today, 7),
        });
        qb.andWhere('r.status NOT IN (:...done)', {
          done: closedStatuses,
        });
        break;
      }
      case 'THIS_MONTH': {
        const monthStart = `${today.slice(0, 7)}-01`;
        qb.andWhere(
          `r.dueDate >= :monthStart::date
           AND r.dueDate < (:monthStart::date + interval '1 month')::date`,
          { monthStart },
        );
        qb.andWhere('r.status NOT IN (:...done)', {
          done: closedStatuses,
        });
        break;
      }
      case 'COMPLETED':
        qb.andWhere('r.status IN (:...done)', {
          done: ['APPROVED', 'SUBMITTED'],
        });
        break;
      case 'PENDING':
        qb.andWhere('r.status = :ps', { ps: 'PENDING' });
        break;
    }
  }
}
