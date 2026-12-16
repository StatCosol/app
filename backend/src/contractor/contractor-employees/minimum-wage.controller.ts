import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { RolesGuard } from '../../auth/roles.guard';
import { Roles } from '../../auth/roles.decorator';
import {
  MinimumWageEntity,
  MinimumWageSkill,
} from './entities/minimum-wage.entity';
import { MinimumWageService } from './minimum-wage.service';

import {
  normalizeWageClassification,
  validateNotifiedWage,
  WageClassification,
} from '../../common/minimum-wage-classification';

interface UpsertWageDto extends WageClassification {
  stateCode: string;
  skillCategory: MinimumWageSkill;
  scheduledEmployment?: string | null;
  monthlyWage: number;
  dailyWage?: number | null;
  effectiveFrom: string; // YYYY-MM-DD
  effectiveTo?: string | null;
  source?: string | null;
  notes?: string | null;
}

/**
 * Item #4b: master CRUD for minimum-wage rows + lookup endpoint.
 *  - Only ADMIN can change nationwide rates, including bulk imports.
 *  - ADMIN, CRM, CONTRACTOR, CLIENT can read & lookup.
 */
@Controller({ path: 'minimum-wages', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
export class MinimumWageController {
  constructor(
    @InjectRepository(MinimumWageEntity)
    private readonly repo: Repository<MinimumWageEntity>,
    private readonly svc: MinimumWageService,
  ) {}

  /** Keep the legacy fallback effective while Admin prepares a new revision. */
  private editableDraft(row: MinimumWageEntity): MinimumWageEntity {
    if (row.publicationRequired !== false) return row;
    return this.repo.create({
      stateCode: row.stateCode,
      skillCategory: row.skillCategory,
      scheduledEmployment: row.scheduledEmployment,
      zone: row.zone,
      occupation: row.occupation,
      rateType: row.rateType,
      publicationRequired: true,
      monthlyWage: row.monthlyWage,
      dailyWage: row.dailyWage,
      effectiveFrom: row.effectiveFrom,
      effectiveTo: row.effectiveTo,
      source: row.source,
      notes: row.notes,
    });
  }

  @Get()
  @Roles('ADMIN', 'CRM', 'CONTRACTOR', 'CLIENT')
  async list(
    @Query('stateCode') stateCode?: string,
    @Query('skillCategory') skillCategory?: string,
    @Query('scheduledEmployment') scheduledEmployment?: string,
  ) {
    const where: any = {};
    if (stateCode) where.stateCode = stateCode.toUpperCase();
    if (skillCategory) where.skillCategory = skillCategory.toUpperCase();
    if (scheduledEmployment) where.scheduledEmployment = scheduledEmployment;
    const data = await this.repo.find({
      where,
      order: { stateCode: 'ASC', skillCategory: 'ASC', effectiveFrom: 'DESC' },
    });
    return { data, total: data.length };
  }

  @Get('lookup')
  @Roles('ADMIN', 'CRM', 'CONTRACTOR', 'CLIENT')
  async lookup(
    @Query('stateCode') stateCode: string,
    @Query('skillCategory') skillCategory: string,
    @Query('onDate') onDate?: string,
    @Query('scheduledEmployment') scheduledEmployment?: string,
    @Query('zone') zone?: string,
    @Query('occupation') occupation?: string,
  ) {
    return this.svc.lookup(
      stateCode,
      skillCategory,
      onDate,
      scheduledEmployment,
      undefined,
      undefined,
      zone,
      occupation,
    );
  }

  @Post()
  @Roles('ADMIN')
  async create(@Body() dto: UpsertWageDto) {
    const row = this.repo.create({
      ...normalizeWageClassification(dto),
      stateCode: dto.stateCode.toUpperCase(),
      skillCategory: dto.skillCategory,
      scheduledEmployment: dto.scheduledEmployment ?? null,
      monthlyWage: Number(dto.monthlyWage),
      dailyWage: dto.dailyWage != null ? Number(dto.dailyWage) : null,
      effectiveFrom: dto.effectiveFrom,
      effectiveTo: dto.effectiveTo ?? null,
      source: dto.source ?? null,
      notes: dto.notes ?? null,
    });
    validateNotifiedWage(row);
    if (row.skillCategory === 'NOTIFIED_CATEGORY') {
      row.stateCode = row.stateCode.trim();
      row.scheduledEmployment = row.scheduledEmployment!.trim();
    }
    return this.repo.save(row);
  }

  @Put(':id')
  @Roles('ADMIN')
  async update(@Param('id') id: string, @Body() dto: Partial<UpsertWageDto>) {
    let row = await this.repo.findOne({ where: { id } });
    if (!row) return { error: 'not found' };
    row = this.editableDraft(row);
    Object.assign(row, normalizeWageClassification({ ...row, ...dto }));
    if (dto.stateCode !== undefined)
      row.stateCode = dto.stateCode.toUpperCase();
    if (dto.skillCategory !== undefined) row.skillCategory = dto.skillCategory;
    if (dto.scheduledEmployment !== undefined)
      row.scheduledEmployment = dto.scheduledEmployment ?? null;
    if (dto.monthlyWage !== undefined)
      row.monthlyWage = Number(dto.monthlyWage);
    if (dto.dailyWage !== undefined)
      row.dailyWage = dto.dailyWage != null ? Number(dto.dailyWage) : null;
    if (dto.effectiveFrom !== undefined) row.effectiveFrom = dto.effectiveFrom;
    if (dto.effectiveTo !== undefined)
      row.effectiveTo = dto.effectiveTo ?? null;
    if (dto.source !== undefined) row.source = dto.source ?? null;
    if (dto.notes !== undefined) row.notes = dto.notes ?? null;
    validateNotifiedWage(row);
    if (row.skillCategory === 'NOTIFIED_CATEGORY') {
      row.stateCode = row.stateCode.trim();
      row.scheduledEmployment = row.scheduledEmployment!.trim();
    }
    return this.repo.save(row);
  }

  @Delete(':id')
  @Roles('ADMIN')
  async remove(@Param('id') id: string) {
    await this.repo.delete(id);
    return { ok: true };
  }

  /**
   * Bulk-import minimum-wage rows. Idempotent upsert keyed on
   * (state, skill, schedule, zone, occupation, rate type, effective date).
   *
   * Body: { rows: UpsertWageDto[], dryRun?: boolean }
   * Returns per-row outcome: 'inserted' | 'updated' | 'skipped' | 'error'.
   */
  @Post('bulk-import')
  @Roles('ADMIN')
  async bulkImport(@Body() body: { rows: UpsertWageDto[]; dryRun?: boolean }) {
    const rows = Array.isArray(body?.rows) ? body.rows : [];
    const notified = rows.filter(
      (r) =>
        String(r?.skillCategory).trim().toUpperCase() === 'NOTIFIED_CATEGORY',
    );
    if (!notified.length)
      return this.importRows(rows, !!body?.dryRun, this.repo);
    if (notified.length !== rows.length)
      throw new BadRequestException(
        'Import notified grades separately from generic skills',
      );
    // Revalidate inside the write transaction. A conflicting notification must
    // never partially replace a previously prepared schedule.
    return this.repo.manager.transaction(async (manager) => {
      const result = await this.importRows(
        rows,
        !!body.dryRun,
        manager.getRepository(MinimumWageEntity),
      );
      if (!body.dryRun && result.errors) {
        const error = result.results.find((r) => r.outcome === 'error');
        throw new BadRequestException(
          'No notified rates saved. ' + error?.message,
        );
      }
      return result;
    });
  }

  private async importRows(
    rows: UpsertWageDto[],
    dryRun: boolean,
    repo: Repository<MinimumWageEntity>,
  ) {
    const notifiedKeys = new Set<string>();
    if (!rows.length) {
      return {
        total: 0,
        inserted: 0,
        updated: 0,
        skipped: 0,
        errors: 0,
        results: [],
      };
    }
    const results: Array<{
      index: number;
      stateCode?: string;
      skillCategory?: string;
      effectiveFrom?: string;
      outcome: 'inserted' | 'updated' | 'skipped' | 'error';
      message?: string;
      id?: string;
    }> = [];
    let inserted = 0;
    let updated = 0;
    let skipped = 0;
    let errors = 0;

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      try {
        if (
          !r ||
          !r.stateCode ||
          !r.skillCategory ||
          !r.effectiveFrom ||
          r.monthlyWage == null
        ) {
          throw new Error(
            'stateCode, skillCategory, effectiveFrom and monthlyWage are required',
          );
        }
        const stateCode = String(r.stateCode).toUpperCase().trim();
        const skillCategory = String(r.skillCategory)
          .toUpperCase()
          .trim() as MinimumWageSkill;
        if (
          ![
            'UNSKILLED',
            'SEMI_SKILLED',
            'SKILLED',
            'HIGHLY_SKILLED',
            'NOTIFIED_CATEGORY',
          ].includes(skillCategory)
        ) {
          throw new Error(`invalid skillCategory: ${r.skillCategory}`);
        }
        const monthlyWage = Number(r.monthlyWage);
        if (!Number.isFinite(monthlyWage) || monthlyWage <= 0) {
          throw new Error(`invalid monthlyWage: ${r.monthlyWage}`);
        }
        const notified = skillCategory === 'NOTIFIED_CATEGORY';
        const scheduledEmployment = notified
          ? r.scheduledEmployment?.trim()
          : (r.scheduledEmployment ?? null);
        const classification = normalizeWageClassification(r);

        if (notified) {
          validateNotifiedWage({
            ...r,
            ...classification,
            skillCategory,
            scheduledEmployment,
          });
          if (
            !stateCode ||
            stateCode.length > 8 ||
            scheduledEmployment!.length > 120 ||
            r.source!.length > 255
          )
            throw new BadRequestException(
              'Invalid state, schedule or source length',
            );
          const key = JSON.stringify([
            stateCode,
            scheduledEmployment,
            classification.zone,
            classification.occupation,
            classification.rateType,
            r.effectiveFrom,
          ]).toLowerCase();
          if (notifiedKeys.has(key))
            throw new BadRequestException('Duplicate notified grade in import');
          notifiedKeys.add(key);
        }

        // Find existing row for the natural key.
        const qb = repo
          .createQueryBuilder('mw')
          .where('mw.state_code = :sc', { sc: stateCode })
          .andWhere('mw.skill_category = :sk', { sk: skillCategory })
          .andWhere('mw.effective_from = :ef', { ef: r.effectiveFrom });
        if (scheduledEmployment === null) {
          qb.andWhere('mw.scheduled_employment IS NULL');
        } else {
          qb.andWhere(
            notified
              ? 'LOWER(mw.scheduled_employment) = LOWER(:se)'
              : 'mw.scheduled_employment = :se',
            {
              se: scheduledEmployment,
            },
          );
        }
        qb.andWhere(
          'LOWER(mw.zone) IS NOT DISTINCT FROM LOWER(CAST(:zone AS text))',
          {
            zone: classification.zone,
          },
        )
          .andWhere(
            'LOWER(mw.occupation) IS NOT DISTINCT FROM LOWER(CAST(:occupation AS text))',
            {
              occupation: classification.occupation,
            },
          )
          .andWhere('mw.rate_type = :rateType', {
            rateType: classification.rateType,
          });
        const existing = await qb
          .orderBy('mw.publication_required', 'DESC')
          .getOne();

        if (existing) {
          // Skip if all fields already match.
          const sameMonthly = Number(existing.monthlyWage) === monthlyWage;
          const sameDaily =
            (existing.dailyWage == null ? null : Number(existing.dailyWage)) ===
            (r.dailyWage == null ? null : Number(r.dailyWage));
          const sameEffTo =
            (existing.effectiveTo ?? null) === (r.effectiveTo ?? null);
          const sameSrc = (existing.source ?? null) === (r.source ?? null);
          const sameNotes = (existing.notes ?? null) === (r.notes ?? null);
          if (sameMonthly && sameDaily && sameEffTo && sameSrc && sameNotes) {
            skipped++;
            results.push({
              index: i,
              stateCode,
              skillCategory,
              effectiveFrom: r.effectiveFrom,
              outcome: 'skipped',
              id: existing.id,
            });
            continue;
          }
          if (notified)
            throw new BadRequestException(
              'Conflicting notified rate for this period. Review the existing rate separately.',
            );
          if (!dryRun) {
            const draft = this.editableDraft(existing);
            draft.monthlyWage = monthlyWage;
            draft.dailyWage = r.dailyWage != null ? Number(r.dailyWage) : null;
            draft.effectiveTo = r.effectiveTo ?? null;
            draft.source = r.source ?? null;
            draft.notes = r.notes ?? null;
            await repo.save(draft);
            existing.id = draft.id;
          }
          updated++;
          results.push({
            index: i,
            stateCode,
            skillCategory,
            effectiveFrom: r.effectiveFrom,
            outcome: 'updated',
            id: existing.id,
          });
        } else {
          let savedId: string | undefined;
          if (!dryRun) {
            const row = repo.create({
              ...classification,
              stateCode,
              skillCategory,
              scheduledEmployment,
              monthlyWage,
              dailyWage: r.dailyWage != null ? Number(r.dailyWage) : null,
              effectiveFrom: r.effectiveFrom,
              effectiveTo: r.effectiveTo ?? null,
              source: r.source ?? null,
              notes: r.notes ?? null,
            });
            const saved = await repo.save(row);
            savedId = saved.id;
          }
          inserted++;
          results.push({
            index: i,
            stateCode,
            skillCategory,
            effectiveFrom: r.effectiveFrom,
            outcome: 'inserted',
            id: savedId,
          });
        }
      } catch (err) {
        errors++;
        results.push({
          index: i,
          stateCode: r?.stateCode,
          skillCategory: r?.skillCategory,
          effectiveFrom: r?.effectiveFrom,
          outcome: 'error',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      total: rows.length,
      inserted,
      updated,
      skipped,
      errors,
      dryRun,
      results,
    };
  }
}
