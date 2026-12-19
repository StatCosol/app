import { operationalDate } from '../../common/operational-date';
import { appliedMinimumWage } from '../../common/applied-minimum-wage';
import {
  Injectable,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import {
  MinimumWageEntity,
  MinimumWageSkill,
} from './entities/minimum-wage.entity';
import {
  exactWageDimension,
  normalizeWageClassification,
  WageClassification,
} from '../../common/minimum-wage-classification';

// The generic law-tracker revision path has no notified period end.
// Period-specific grades use the classified Admin import instead.
export const MINIMUM_WAGE_SKILLS: MinimumWageSkill[] = [
  'UNSKILLED',
  'SEMI_SKILLED',
  'SKILLED',
  'HIGHLY_SKILLED',
];

export interface MinimumWageRevisionRow extends WageClassification {
  stateCode: string;
  skillCategory: string;
  scheduledEmployment?: string | null;
  monthlyWage: number;
  dailyWage?: number | null;
  effectiveFrom: string;
}

function isIsoDate(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export interface MinimumWageLookupResult {
  ok: boolean;
  reason?: string;
  minimumMonthlyWage?: number;
  effectiveFrom?: string;
  source?: string | null;
  scheduledEmployment?: string | null;
}

/**
 * Item #4b: state + skill min-wage master + lookup helper.
 *
 *   - lookup()         resolves the most recent effective rate for
 *                      (stateCode, skillCategory) on a given date.
 *   - validateSalary() throws BadRequestException when monthlySalary is
 *                      strictly below the resolved minimum.  Missing master
 *                      data or missing inputs return ok:true (skip) so
 *                      validation never blocks records that legitimately
 *                      lack one of the three pieces.
 */
@Injectable()
export class MinimumWageService {
  constructor(
    @InjectRepository(MinimumWageEntity)
    private readonly repo: Repository<MinimumWageEntity>,
  ) {}

  async lookup(
    stateCode: string | null | undefined,
    skillCategory: string | null | undefined,
    onDate?: string,
    scheduledEmployment?: string | null,
    clientId?: string | null,
    branchId?: string | null,
    zone?: string | null,
    occupation?: string | null,
  ): Promise<MinimumWageLookupResult> {
    if (!stateCode || !skillCategory) {
      return { ok: true, reason: 'state or skill missing' };
    }
    const skill = String(skillCategory).toUpperCase() as MinimumWageSkill;
    const dateStr =
      onDate && /^\d{4}-\d{2}-\d{2}$/.test(onDate) ? onDate : operationalDate();
    const sched =
      scheduledEmployment && String(scheduledEmployment).trim()
        ? String(scheduledEmployment).trim()
        : null;

    if (skill === 'NOTIFIED_CATEGORY') {
      if (!exactWageDimension(sched))
        return { ok: true, reason: 'schedule required' };
      if (!exactWageDimension(zone))
        return { ok: true, reason: 'zone required' };
      if (!exactWageDimension(occupation))
        return { ok: true, reason: 'occupation required' };
    }
    const applied = await appliedMinimumWage(
      (sql, params) => this.repo.manager.query(sql, params),
      {
        clientId,
        branchId,
        stateCode,
        skillCategory: skill,
        onDate: dateStr,
        scheduledEmployment: sched,
        zone,
        occupation,
      },
    );
    if (applied)
      return {
        ok: true,
        minimumMonthlyWage: Number(applied.monthly_wage),
        effectiveFrom: applied.effective_from,
        source: applied.source,
        scheduledEmployment: applied.scheduled_employment,
      };

    if (skill === 'NOTIFIED_CATEGORY')
      return { ok: true, reason: 'no matching published application' };

    // Prefer an exact schedule-of-employment match, fall back to a NULL
    // (wildcard / default) row. Order ensures schedule-specific rows win,
    // then most-recent effective_from.
    const qb = this.repo
      .createQueryBuilder('mw')
      .where('mw.state_code = :stateCode', {
        stateCode: String(stateCode).toUpperCase(),
      })
      .andWhere('mw.skill_category = :skill', { skill })
      .andWhere(
        "(mw.zone IS NULL OR UPPER(mw.zone)='ALL' OR LOWER(mw.zone)=LOWER(:zone))",
        { zone: zone?.trim() || null },
      )
      .andWhere(
        "(mw.occupation IS NULL OR UPPER(mw.occupation)='ALL' OR LOWER(mw.occupation)=LOWER(:occupation))",
        { occupation: occupation?.trim() || null },
      )
      .andWhere(
        "mw.rate_type = 'UNSPECIFIED' AND mw.zone IS NULL AND mw.occupation IS NULL",
      )
      .andWhere('mw.publication_required = false')
      .andWhere(
        "COALESCE(mw.notes,'') !~* 'BASIC_ONLY|VDA.{0,20}(unverified|pending)|unverified.{0,20}VDA'",
      )
      .andWhere('mw.effective_from <= :dateStr', { dateStr })
      .andWhere('(mw.effective_to IS NULL OR mw.effective_to >= :dateStr)', {
        dateStr,
      });
    if (sched) {
      qb.andWhere(
        '(mw.scheduled_employment = :sched OR mw.scheduled_employment IS NULL)',
        { sched },
      );
    } else {
      qb.andWhere('mw.scheduled_employment IS NULL');
    }
    qb.orderBy(
      'CASE WHEN mw.scheduled_employment IS NULL THEN 1 ELSE 0 END',
      'ASC',
    )
      .addOrderBy(
        "CASE WHEN mw.zone IS NULL OR UPPER(mw.zone)='ALL' THEN 1 ELSE 0 END",
        'ASC',
      )
      .addOrderBy(
        "CASE WHEN mw.occupation IS NULL OR UPPER(mw.occupation)='ALL' THEN 1 ELSE 0 END",
        'ASC',
      )
      .addOrderBy('mw.effective_from', 'DESC');

    const row = await qb.getOne();

    if (!row) {
      return { ok: true, reason: 'no master data' };
    }

    return {
      ok: true,
      minimumMonthlyWage: row.monthlyWage,
      effectiveFrom: row.effectiveFrom,
      source: row.source,
      scheduledEmployment: row.scheduledEmployment,
    };
  }

  /**
   * Hard validate: throws if monthly salary is below the master rate.
   * Soft cases (no state, no skill, no master row, no salary) are no-ops.
   */
  async validateSalary(params: {
    clientId?: string | null;
    branchId?: string | null;
    stateCode?: string | null;
    skillCategory?: string | null;
    monthlySalary?: number | null;
    onDate?: string;
    scheduledEmployment?: string | null;
    zone?: string | null;
    occupation?: string | null;
  }): Promise<MinimumWageLookupResult> {
    const {
      stateCode,
      skillCategory,
      monthlySalary,
      onDate,
      scheduledEmployment,
    } = params;
    if (monthlySalary == null)
      return { ok: true, reason: 'no salary supplied' };
    const lookup = await this.lookup(
      stateCode,
      skillCategory,
      onDate,
      scheduledEmployment,
      params.clientId,
      params.branchId,
      params.zone,
      params.occupation,
    );
    if (lookup.minimumMonthlyWage == null) return lookup;

    if (Number(monthlySalary) < Number(lookup.minimumMonthlyWage)) {
      const sched = scheduledEmployment
        ? ` under "${scheduledEmployment}" schedule of employment`
        : '';
      throw new BadRequestException(
        `Monthly salary ${monthlySalary} is below the statutory minimum wage (${lookup.minimumMonthlyWage}) for ${skillCategory} workers in ${stateCode}${sched} effective from ${lookup.effectiveFrom}.`,
      );
    }

    return lookup;
  }

  /**
   * Add a notified revision as NEW effective-dated rows. Existing rows are
   * never updated: an identical row for the same key and date is skipped, a
   * different one is a conflict the Admin resolves on the Minimum Wages page.
   * New rows need a CRM publication before they apply to a client, exactly
   * like rows an Admin adds by hand.
   */
  async insertRevisionRows(
    rows: MinimumWageRevisionRow[],
    opts: { source?: string | null; notes?: string | null },
    manager?: EntityManager,
  ): Promise<{ inserted: string[]; skipped: number }> {
    const repo = manager ? manager.getRepository(MinimumWageEntity) : this.repo;
    const inserted: string[] = [];
    let skipped = 0;
    for (const [i, r] of rows.entries()) {
      const at = `Row ${i + 1}`;
      const stateCode = String(r.stateCode ?? '')
        .toUpperCase()
        .trim();
      const skill = String(r.skillCategory ?? '')
        .toUpperCase()
        .trim() as MinimumWageSkill;
      if (!/^[A-Z]{2,8}$/.test(stateCode))
        throw new BadRequestException(`${at}: state code is required`);
      if (!MINIMUM_WAGE_SKILLS.includes(skill))
        throw new BadRequestException(
          `${at}: invalid skill ${r.skillCategory}`,
        );
      const monthlyWage = Number(r.monthlyWage);
      if (!Number.isFinite(monthlyWage) || monthlyWage <= 0)
        throw new BadRequestException(`${at}: monthly wage must be positive`);
      const dailyWage = r.dailyWage == null ? null : Number(r.dailyWage);
      if (dailyWage != null && (!Number.isFinite(dailyWage) || dailyWage <= 0))
        throw new BadRequestException(`${at}: daily wage must be positive`);
      if (!isIsoDate(r.effectiveFrom))
        throw new BadRequestException(
          `${at}: effective date must be YYYY-MM-DD`,
        );
      const classification = normalizeWageClassification(r);
      const scheduledEmployment = r.scheduledEmployment?.trim() || null;

      const existing = await repo
        .createQueryBuilder('mw')
        .where('mw.state_code = :sc', { sc: stateCode })
        .andWhere('mw.skill_category = :sk', { sk: skill })
        .andWhere('mw.effective_from = :ef', { ef: r.effectiveFrom })
        .andWhere(
          'mw.scheduled_employment IS NOT DISTINCT FROM CAST(:se AS text)',
          { se: scheduledEmployment },
        )
        .andWhere(
          'LOWER(mw.zone) IS NOT DISTINCT FROM LOWER(CAST(:zone AS text))',
          { zone: classification.zone },
        )
        .andWhere(
          'LOWER(mw.occupation) IS NOT DISTINCT FROM LOWER(CAST(:occ AS text))',
          { occ: classification.occupation },
        )
        .andWhere('mw.rate_type = :rt', { rt: classification.rateType })
        .getMany();
      if (existing.length) {
        const same = existing.some(
          (e) =>
            Number(e.monthlyWage) === monthlyWage &&
            (e.dailyWage == null ? null : Number(e.dailyWage)) === dailyWage,
        );
        if (same) {
          skipped++;
          continue;
        }
        throw new ConflictException(
          `${at}: ${stateCode} ${skill} already has a different rate effective ${r.effectiveFrom}. History is never overwritten — correct it on the Minimum Wages page.`,
        );
      }
      const saved = await repo.save(
        repo.create({
          ...classification,
          stateCode,
          skillCategory: skill,
          scheduledEmployment,
          monthlyWage,
          dailyWage,
          effectiveFrom: r.effectiveFrom,
          effectiveTo: null,
          publicationRequired: true,
          source: opts.source?.slice(0, 255) ?? null,
          notes: opts.notes ?? null,
        }),
      );
      inserted.push(saved.id);
    }
    return { inserted, skipped };
  }

  /**
   * Soft validate: returns a problem string instead of throwing. Used by
   * bulk upload to record per-row warnings without aborting the batch.
   */
  async checkSalary(params: {
    clientId?: string | null;
    branchId?: string | null;
    stateCode?: string | null;
    skillCategory?: string | null;
    monthlySalary?: number | null;
    onDate?: string;
    scheduledEmployment?: string | null;
    zone?: string | null;
    occupation?: string | null;
  }): Promise<string | null> {
    try {
      await this.validateSalary(params);
      return null;
    } catch (e: any) {
      return String(e?.message || 'Below minimum wage');
    }
  }
}
