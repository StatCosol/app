import { exactWageDimension } from '../../common/minimum-wage-classification';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { ReqUser } from '../../access/access-scope.service';
import { operationalDate } from '../../common/operational-date';

@Injectable()
export class MinimumWageApplicationsService {
  constructor(private readonly ds: DataSource) {}

  private async clientAccess(
    manager: EntityManager,
    user: ReqUser,
    clientId: string,
  ) {
    if (!['CRM', 'ADMIN'].includes(user.roleCode))
      throw new ForbiddenException();
    const [client] = await manager.query(
      'SELECT id FROM clients WHERE id=$1 AND is_deleted=false AND is_active=true FOR SHARE',
      [clientId],
    );
    if (!client) throw new NotFoundException('Active client not found');
    if (user.roleCode === 'CRM') {
      const assignments = await manager.query(
        'SELECT client_id FROM client_assignments_current WHERE client_id=$1 AND assigned_to_user_id=$2 FOR SHARE',
        [clientId, user.id || user.userId],
      );
      if (!assignments.length)
        throw new ForbiddenException('Client is not assigned to you');
    }
  }

  async publications() {
    return this.ds.query(
      'SELECT id, snapshot, published_at FROM minimum_wage_publications ORDER BY published_at DESC, id',
    );
  }

  async publish(user: ReqUser, rateId: string) {
    if (user.roleCode !== 'ADMIN')
      throw new ForbiddenException('Only Admin can publish rates');
    return this.ds.transaction(async (manager) => {
      const [rate] = await manager.query(
        'SELECT *, effective_from::text AS effective_from, effective_to::text AS effective_to FROM minimum_wages WHERE id=$1 FOR SHARE',
        [rateId],
      );
      if (!rate) throw new NotFoundException('Rate not found');
      if (
        !Number.isFinite(Number(rate.monthly_wage)) ||
        !(Number(rate.monthly_wage) > 0) ||
        (rate.daily_wage != null &&
          (!Number.isFinite(Number(rate.daily_wage)) ||
            Number(rate.daily_wage) <= 0)) ||
        !String(rate.source || '').trim() ||
        !String(rate.state_code || '').trim() ||
        ![
          'UNSKILLED',
          'SEMI_SKILLED',
          'SKILLED',
          'HIGHLY_SKILLED',
          'NOTIFIED_CATEGORY',
        ].includes(rate.skill_category) ||
        !rate.effective_from ||
        (rate.effective_to && rate.effective_to < rate.effective_from)
      )
        throw new BadRequestException(
          'Valid state, skill, positive wage amounts, effective dates and official source are required before publishing',
        );
      if (
        /BASIC_ONLY|VDA.{0,20}(unverified|pending)|unverified.{0,20}VDA/i.test(
          String(rate.notes || ''),
        )
      )
        throw new BadRequestException(
          'Verify the complete wage and allowance before publishing',
        );
      if (
        (rate.skill_category === 'NOTIFIED_CATEGORY' &&
          ![rate.scheduled_employment, rate.zone, rate.occupation].every(
            exactWageDimension,
          )) ||
        rate.rate_type !== 'TOTAL' ||
        !String(rate.zone || '').trim() ||
        !String(rate.occupation || '').trim()
      )
        throw new BadRequestException(
          'Verify the total rate, zone and occupation before publishing. Use ALL only when the notification applies to all.',
        );
      const snapshot = JSON.stringify({
        zone: String(rate.zone).trim(),
        occupation: String(rate.occupation).trim(),
        rate_type: rate.rate_type,
        state_code: String(rate.state_code).trim().toUpperCase(),
        skill_category: rate.skill_category,
        scheduled_employment:
          String(rate.scheduled_employment || '').trim() || null,
        monthly_wage: rate.monthly_wage,
        daily_wage: rate.daily_wage,
        effective_from: String(rate.effective_from),
        effective_to: rate.effective_to ? String(rate.effective_to) : null,
        source: String(rate.source).trim(),
        notes: rate.notes,
      });
      const [inserted] = await manager.query(
        `INSERT INTO minimum_wage_publications(source_rate_id,snapshot,snapshot_hash,published_by)
         VALUES($1,$2::jsonb,md5($2::jsonb::text),$3)
         ON CONFLICT(source_rate_id,snapshot_hash) DO NOTHING RETURNING *`,
        [rateId, snapshot, user.id || user.userId],
      );
      if (inserted) return inserted;
      const [existing] = await manager.query(
        'SELECT * FROM minimum_wage_publications WHERE source_rate_id=$1 AND snapshot_hash=md5($2::jsonb::text)',
        [rateId, snapshot],
      );
      return existing;
    });
  }

  async history(user: ReqUser, clientId: string) {
    return this.ds.transaction(async (manager) => {
      await this.clientAccess(manager, user, clientId);
      return manager.query(
        `SELECT a.*, p.snapshot, b.branchname AS branch_name FROM minimum_wage_applications a
         JOIN minimum_wage_publications p ON p.id=a.publication_id
         LEFT JOIN client_branches b ON b.id=a.branch_id
         WHERE a.client_id=$1 ORDER BY a.effective_from DESC, a.created_at DESC, a.id DESC`,
        [clientId],
      );
    });
  }

  async apply(
    user: ReqUser,
    input: {
      clientId: string;
      branchId?: string;
      publicationId: string;
      effectiveFrom: string;
      reason: string;
    },
  ) {
    return this.ds.transaction(async (manager) => {
      await this.clientAccess(manager, user, input.clientId);
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(input.effectiveFrom) ||
        Number.isNaN(Date.parse(input.effectiveFrom)) ||
        new Date(input.effectiveFrom).toISOString().slice(0, 10) !==
          input.effectiveFrom ||
        input.effectiveFrom < operationalDate()
      )
        throw new BadRequestException(
          'Choose today or a future effective date; historical payroll is not changed',
        );
      const [publication] = await manager.query(
        'SELECT snapshot FROM minimum_wage_publications WHERE id=$1',
        [input.publicationId],
      );
      if (!publication) throw new NotFoundException('Published rate not found');
      const rate = publication.snapshot;
      if (
        (rate.skill_category === 'NOTIFIED_CATEGORY' &&
          ![rate.scheduled_employment, rate.zone, rate.occupation].every(
            exactWageDimension,
          )) ||
        rate.rate_type !== 'TOTAL' ||
        !String(rate.zone || '').trim() ||
        !String(rate.occupation || '').trim()
      )
        throw new BadRequestException(
          'Ask Admin to publish a verified total with zone and occupation before a new application.',
        );
      if (
        input.effectiveFrom < rate.effective_from ||
        (rate.effective_to && input.effectiveFrom > rate.effective_to)
      )
        throw new BadRequestException(
          'Application date must be within the published rate validity',
        );
      const branches = await manager.query(
        `SELECT id,statecode FROM client_branches WHERE clientid=$1 AND isdeleted=false AND isactive=true
         AND ($2::uuid IS NULL OR id=$2) FOR SHARE`,
        [input.clientId, input.branchId || null],
      );
      if (input.branchId && branches.length !== 1)
        throw new ForbiddenException(
          'Branch does not belong to this assigned client',
        );
      if (
        !branches.some(
          (b) =>
            String(b.statecode || '')
              .trim()
              .toUpperCase() === String(rate.state_code).trim().toUpperCase(),
        )
      )
        throw new BadRequestException(
          'The published rate state must match the selected branch or an active client branch',
        );
      const reason = input.reason.trim();
      if (reason.length < 8 || reason.length > 1000)
        throw new BadRequestException(
          'Enter an application reason of 8–1000 characters',
        );
      const [inserted] = await manager.query(
        `INSERT INTO minimum_wage_applications(client_id,branch_id,publication_id,effective_from,reason,applied_by)
         VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING *`,
        [
          input.clientId,
          input.branchId || null,
          input.publicationId,
          input.effectiveFrom,
          reason,
          user.id || user.userId,
        ],
      );
      if (inserted) return inserted;
      const [existing] = await manager.query(
        'SELECT * FROM minimum_wage_applications WHERE client_id=$1 AND branch_id IS NOT DISTINCT FROM $2::uuid AND publication_id=$3 AND effective_from=$4',
        [
          input.clientId,
          input.branchId || null,
          input.publicationId,
          input.effectiveFrom,
        ],
      );
      return existing;
    });
  }
}
