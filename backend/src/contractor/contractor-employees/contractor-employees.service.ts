import { operationalDate } from '../../common/operational-date';
import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { BulkContractorEmployeeRowDto } from './dto/contractor-employee-bulk.dto';
import {
  contractorPrefixCandidates,
  formatContractorEmployeeCode,
} from './contractor-employee-code.util';
import {
  DataSource,
  EntityManager,
  In,
  Repository,
  SelectQueryBuilder,
} from 'typeorm';
import {
  ContractorEmployeeEntity,
  PENDING_DETAIL_FIELDS,
  SKILL_CATEGORIES,
  SkillCategory,
} from './entities/contractor-employee.entity';
import { MinimumWageService } from './minimum-wage.service';
import { UserEntity } from '../../users/entities/user.entity';
import { BranchContractorEntity } from '../../branches/entities/branch-contractor.entity';
import { BranchEntity } from '../../branches/entities/branch.entity';

const STATUSES = ['ACTIVE', 'LEFT', 'INACTIVE', 'PENDING_DELETE'] as const;
type EmployeeStatus = (typeof STATUSES)[number];

function normalizeSkill(value: any): SkillCategory | null {
  if (value == null || value === '') return null;
  const v = String(value)
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
  return (SKILL_CATEGORIES as readonly string[]).includes(v)
    ? (v as SkillCategory)
    : null;
}

function normalizeStatus(value: any): EmployeeStatus | null {
  if (value == null || value === '') return null;
  const v = String(value).trim().toUpperCase();
  return (STATUSES as readonly string[]).includes(v)
    ? (v as EmployeeStatus)
    : null;
}

/**
 * Validate one bulk row.
 *
 * On failure the message is class-validator's own, which names the property —
 * the upload screen shows it beside the row number, so "monthlySalary must not
 * be less than 0" is the useful form.
 *
 * On success the caller gets the validated INSTANCE, not the raw row, so only
 * declared columns can ride the spread in bulkCreate() into the entity. A
 * column the import does not own is rejected rather than quietly dropped —
 * forbidNonWhitelisted turns it into this row's error, which is what tells the
 * uploader their extra column did nothing.
 */
export function validateBulkRow(
  raw: any,
): { ok: true; row: Record<string, any> } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Row must be an object' };
  }
  const instance = plainToInstance(BulkContractorEmployeeRowDto, raw);
  const errors = validateSync(instance, {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  if (errors.length > 0) {
    return {
      ok: false,
      error:
        errors
          .map((e) => Object.values(e.constraints ?? {}).join('; '))
          .filter(Boolean)
          .join('; ') || 'Row is not valid',
    };
  }
  return { ok: true, row: instance as unknown as Record<string, any> };
}

function toNumberOrNull(value: any): number | null {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * What a code we generated looks like. A prefix reused from an existing code
 * is only trusted if it matches this — hand-entered codes can contain regex
 * metacharacters, and these prefixes are interpolated into SQL regexes.
 */
const GENERATED_PREFIX = /^[A-Z]+$/;

export interface BulkRowResult {
  index: number;
  ok: boolean;
  id?: string;
  name?: string;
  error?: string;
}

@Injectable()
export class ContractorEmployeesService {
  constructor(
    @InjectRepository(ContractorEmployeeEntity)
    private readonly repo: Repository<ContractorEmployeeEntity>,
    private readonly minWage: MinimumWageService,
    @InjectRepository(UserEntity)
    private readonly userRepo: Repository<UserEntity>,
    @InjectRepository(BranchContractorEntity)
    private readonly branchContractorRepo: Repository<BranchContractorEntity>,
    private readonly dataSource: DataSource,
    @InjectRepository(BranchEntity)
    private readonly branchRepo: Repository<BranchEntity>,
  ) {}

  /**
   * Confirm the contractor user is mapped to (clientId, branchId) in
   * branch_contractor. Without this, a contractor can submit any
   * branchId from the same client (or even another client) in the
   * request body and create employees there.
   */
  private async assertContractorBranch(
    clientId: string,
    branchId: string,
    contractorUserId: string,
  ): Promise<void> {
    const link = await this.branchContractorRepo.findOne({
      where: { clientId, branchId, contractorUserId },
      select: ['id'],
    });
    if (!link) {
      throw new BadRequestException('Contractor is not mapped to this branch');
    }
  }

  /**
   * The state whose minimum wage applies to a worker at this branch.
   *
   * Payroll already answers this as `branch?.stateCode ?? employee?.stateCode`
   * (contractor-computation.service.ts), so the branch wins here too rather
   * than inventing a second precedence. It is not copied onto the employee row:
   * payroll reads the branch first anyway, and a stored copy would go stale the
   * day a branch's state is corrected.
   */
  private async resolveBranchStateCode(
    branchId: string,
  ): Promise<string | null> {
    if (!branchId) return null;
    const branch = await this.branchRepo.findOne({
      where: { id: branchId },
      select: ['id', 'stateCode'],
    });
    return branch?.stateCode ?? null;
  }

  /** Resolve the contractor user's schedule of employment (cached not needed; light query). */
  private async resolveSchedule(
    contractorUserId: string,
  ): Promise<string | null> {
    if (!contractorUserId) return null;
    const u = await this.userRepo.findOne({
      where: { id: contractorUserId },
      select: ['id', 'scheduledEmployment'],
    });
    return u?.scheduledEmployment ?? null;
  }

  /**
   * Refuse a worker who is already on the register.
   *
   * Aadhaar identifies a person, so the same Aadhaar anywhere in the client is
   * the same worker. Without one, the same name for the same contractor at the
   * same branch is taken as the same worker — two people of that name at one
   * site are rarer than the same person being entered twice, and the second
   * entry can still be made once a detail tells them apart.
   *
   * Runs on the entity manager of the caller's transaction, so the row it is
   * about to insert is checked under the same lock that allocates the code;
   * checking outside it let two uploads of one file both pass and both insert.
   *
   * This existed from #197 and was dropped by #227 while removing helpers it
   * used, which is how one file uploaded twice created every worker twice.
   */
  private async assertNoDuplicateRegistration(
    em: EntityManager,
    params: {
      clientId: string;
      branchId: string;
      contractorUserId: string;
      name: string;
      aadhaar?: string | null;
      excludeId?: string;
    },
  ): Promise<void> {
    const name = String(params.name ?? '')
      .trim()
      .replace(/\s+/g, ' ');
    const aadhaar = String(params.aadhaar ?? '').replace(/\D/g, '') || null;
    const qb = em
      .createQueryBuilder(ContractorEmployeeEntity, 'ce')
      .where('ce.clientId = :clientId', { clientId: params.clientId })
      .andWhere('(ce.isActive = true OR ce.status IN (:...activeStatuses))', {
        activeStatuses: ['ACTIVE', 'PENDING_DELETE'],
      });
    if (params.excludeId)
      qb.andWhere('ce.id <> :excludeId', { excludeId: params.excludeId });
    if (aadhaar)
      qb.andWhere(
        "regexp_replace(COALESCE(ce.aadhaar, ''), '\\D', '', 'g') = :aadhaar",
        { aadhaar },
      );
    else
      qb.andWhere('ce.branchId = :branchId', { branchId: params.branchId })
        .andWhere('ce.contractorUserId = :contractorUserId', {
          contractorUserId: params.contractorUserId,
        })
        // The stored name is compared the same way the supplied one was
        // prepared — runs of spaces collapsed — so "Ravi  Kumar" already on
        // the register matches "Ravi Kumar" being entered now.
        .andWhere(
          "LOWER(BTRIM(regexp_replace(ce.name, '\\s+', ' ', 'g'))) = LOWER(:name)",
          { name: name.toLowerCase() },
        );
    const duplicate = await qb
      .select(['ce.id', 'ce.name', 'ce.employeeCode'])
      .getOne();
    if (!duplicate) return;
    const who = [duplicate.name, duplicate.employeeCode]
      .filter(Boolean)
      .join(' - ');
    throw new ConflictException(
      aadhaar
        ? `This Aadhaar is already registered to ${who}`
        : `${who} is already registered for this contractor at this branch. Add the Aadhaar to tell two workers of the same name apart.`,
    );
  }

  /** Coerce DTO to entity-shape, normalizing enums & numbers. */
  private prepare(
    dto: Partial<ContractorEmployeeEntity> & Record<string, any>,
  ) {
    const skill =
      dto.skillCategory !== undefined
        ? normalizeSkill(dto.skillCategory)
        : undefined;
    const status =
      dto.status !== undefined ? normalizeStatus(dto.status) : undefined;
    const monthlySalary =
      dto.monthlySalary !== undefined
        ? toNumberOrNull(dto.monthlySalary)
        : undefined;
    const dailyWage =
      dto.dailyWage !== undefined ? toNumberOrNull(dto.dailyWage) : undefined;

    // Bulk rows are not DTO-validated, so a spreadsheet can deliver this as a
    // number; String() first or .trim() throws and fails an otherwise fine row.
    const employeeCode =
      dto.employeeCode !== undefined && dto.employeeCode !== null
        ? String(dto.employeeCode).trim() || null
        : undefined;

    const out: Partial<ContractorEmployeeEntity> = { ...dto };
    if (employeeCode !== undefined) out.employeeCode = employeeCode;
    if (skill !== undefined) out.skillCategory = skill;
    if (status !== undefined && status !== null) out.status = status;
    if (monthlySalary !== undefined) out.monthlySalary = monthlySalary;
    if (dailyWage !== undefined) out.dailyWage = dailyWage;
    // Tenancy fields must NEVER be mutated by the caller through update().
    // create() supplies them via explicit args; strip them defensively here
    // so that an Object.assign() in update() can't move an employee across
    // tenants/branches/contractors via crafted request body.
    delete (out as any).clientId;
    delete (out as any).branchId;
    delete (out as any).contractorUserId;
    delete (out as any).id;
    return out;
  }

  /**
   * Run `work` holding the per-client code lock, in one transaction.
   *
   * Codes are allocated by reading MAX, and the pre-existing index on
   * (client_id, contractor_user_id, employee_code) is NOT unique, so nothing
   * would reject a duplicate. The lock makes that read-then-write atomic — but
   * only if the write happens inside it. pg_advisory_xact_lock releases at
   * COMMIT, so allocating in one transaction and saving in another reopens
   * exactly the race it was meant to close: a second writer takes the lock
   * before the first row is visible and reads the same MAX.
   */
  async withCodeLock<T>(
    clientId: string,
    work: (em: EntityManager) => Promise<T>,
  ): Promise<T> {
    return this.dataSource.transaction(async (em) => {
      // Locked per client, so allocation for one client never blocks another.
      // pg_advisory_xact_lock releases at COMMIT — which is why the caller's
      // insert must happen inside `work`, not after this returns.
      await em.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        `ce_code:${clientId}`,
      ]);
      return work(em);
    });
  }

  /**
   * Pick the next code. MUST run inside {@link withCodeLock}, on that
   * transaction's EntityManager, and the row that uses the code must be written
   * in the same transaction.
   *
   * Only generated prefixes are ever interpolated into the SQL regexes below.
   * A reused prefix comes from an existing code, which may have been typed by
   * hand and can hold anything the DTO allows — `A(001` would make the regex
   * invalid, `A|B001` would match unrelated rows and blow up the ::int cast. So
   * a reused prefix is accepted only if it looks like one we would have
   * produced; anything else is ignored in favour of a fresh candidate.
   */
  private async nextEmployeeCode(
    em: EntityManager,
    clientId: string,
    contractorUserId: string,
  ): Promise<string | null> {
    const [contractor] = await em.query(
      `SELECT name FROM users WHERE id = $1 LIMIT 1`,
      [contractorUserId],
    );
    const candidates = contractorPrefixCandidates(contractor?.name ?? '');
    // Names written in other scripts still need an identifier. The client-wide
    // locked sequence keeps this neutral fallback unique.
    if (candidates.length === 0) candidates.push('CE');

    // Reuse whatever prefix this contractor is already on.
    const [mine] = await em.query(
      `SELECT employee_code AS code
         FROM contractor_employees
        WHERE client_id = $1 AND contractor_user_id = $2
          AND employee_code ~ '^[A-Z]+[0-9]+$'
        ORDER BY created_at, id
        LIMIT 1`,
      [clientId, contractorUserId],
    );

    const derived = mine?.code ? String(mine.code).replace(/[0-9]+$/, '') : '';
    let prefix = GENERATED_PREFIX.test(derived) ? derived : null;

    if (!prefix) {
      for (const candidate of candidates) {
        const [taken] = await em.query(
          `SELECT 1
             FROM contractor_employees
            WHERE client_id = $1 AND contractor_user_id <> $2
              AND employee_code ~ ('^' || $3 || '[0-9]+$')
            LIMIT 1`,
          [clientId, contractorUserId, candidate],
        );
        if (!taken) {
          prefix = candidate;
          break;
        }
      }
    }
    // Every candidate is spoken for: fall back to the contractor's own
    // initials. The sequence still keeps the full code unique, so this
    // degrades readability rather than correctness.
    if (!prefix) prefix = candidates[0];

    const [next] = await em.query(
      `SELECT COALESCE(
                MAX(substring(employee_code from $2::int)::bigint), 0
              ) + 1 AS seq
         FROM contractor_employees
        WHERE client_id = $1
          AND employee_code ~ ('^' || $3 || '[0-9]+$')`,
      [clientId, prefix.length + 1, prefix],
    );
    return formatContractorEmployeeCode(prefix, Number(next?.seq ?? 1));
  }

  /**
   * Give a code to contractor workers who predate code generation.
   *
   * Idempotent: it only ever touches NULL or blank employee codes, so a
   * second run is a no-op and an interrupted run simply resumes. Codes already
   * in place — including hand-typed ones — are never rewritten, because these
   * appear on historical payroll records.
   *
   * Ordered by (contractor, created_at, id) so one contractor's workers get
   * consecutive numbers in the order they were added, rather than interleaved
   * by whatever order the table happens to return.
   *
   * Batched, and each row is allocated through the same locked path as a live
   * create, so a backfill running while somebody is adding workers cannot
   * collide with them.
   */
  async backfillEmployeeCodes(
    clientId: string,
    limit = 200,
  ): Promise<{
    scanned: number;
    coded: number;
    skippedNoName: number;
    remaining: number;
  }> {
    const size = Math.min(Math.max(limit, 1), 1000);
    const rows: Array<{ id: string; contractor_user_id: string }> =
      await this.dataSource.query(
        `SELECT id, contractor_user_id
           FROM contractor_employees
          WHERE client_id = $1 AND (employee_code IS NULL OR btrim(employee_code) = '')
          ORDER BY contractor_user_id, created_at, id
          LIMIT $2`,
        [clientId, size],
      );

    let coded = 0;
    const skippedNoName = 0;
    for (const row of rows) {
      // Allocate and write in one locked transaction, exactly as a live create
      // does — otherwise a backfill and a concurrent create can both read the
      // same MAX and land on the same code.
      const wrote = await this.withCodeLock(clientId, async (em) => {
        const code = await this.nextEmployeeCode(
          em,
          clientId,
          row.contractor_user_id,
        );
        if (!code) return false;
        const updated = await em.query(
          `WITH assigned AS (
            UPDATE contractor_employees
              SET employee_code = $1, updated_at = now()
            WHERE id = $2 AND client_id = $3
              AND (employee_code IS NULL OR btrim(employee_code) = '')
            RETURNING id
          ) SELECT id FROM assigned`,
          [code, row.id, clientId],
        );
        // The outer SELECT returns rows directly, avoiding UPDATE result-shape differences.
        return updated.length > 0;
      });
      if (wrote) coded += 1;
    }

    const [left] = await this.dataSource.query(
      `SELECT COUNT(*)::int AS n
         FROM contractor_employees
        WHERE client_id = $1 AND (employee_code IS NULL OR btrim(employee_code) = '')`,
      [clientId],
    );
    return {
      scanned: rows.length,
      coded,
      skippedNoName,
      remaining: Number(left?.n ?? 0),
    };
  }

  async create(
    clientId: string,
    branchId: string,
    contractorUserId: string,
    dto: Partial<ContractorEmployeeEntity>,
  ): Promise<ContractorEmployeeEntity> {
    if (!dto.name?.trim()) throw new BadRequestException('Name is required');
    await this.assertContractorBranch(clientId, branchId, contractorUserId);
    const prepared = this.prepare(dto);
    // Captured here because the guard above narrows dto.name in this scope, but
    // not inside the transaction closure below.
    const trimmedName = dto.name.trim();

    // Item #4b: hard-validate against state+skill+schedule min wage.
    //
    // The state comes from the branch. Nothing on the single-registration path
    // ever set stateCode — the form has no state field and the DTO carries no
    // such property — so this check has been inert since it was written:
    // lookup() returns early on a missing state, and every registration passed
    // whatever the salary was. Bulk imports were checked, because the
    // spreadsheet has a stateCode column.
    const scheduledEmployment = await this.resolveSchedule(contractorUserId);
    await this.minWage.validateSalary({
      clientId,
      branchId,
      stateCode:
        (await this.resolveBranchStateCode(branchId)) ??
        prepared.stateCode ??
        null,
      skillCategory: prepared.skillCategory ?? null,
      monthlySalary: prepared.monthlySalary ?? null,
      scheduledEmployment,
    });

    // Allocation and insert share one locked transaction. The advisory lock
    // releases at COMMIT, so allocating in its own transaction and saving after
    // would let a second writer read the same MAX before this row is visible
    // and hand out the same code — which the index would not reject.
    return this.withCodeLock(clientId, async (em) => {
      await this.assertNoDuplicateRegistration(em, {
        clientId,
        branchId,
        contractorUserId,
        name: trimmedName,
        aadhaar: prepared.aadhaar,
      });
      // An explicitly supplied code wins; this only fills the gap that used to
      // leave every contractor worker with a NULL code.
      const employeeCode =
        prepared.employeeCode ||
        (await this.nextEmployeeCode(em, clientId, contractorUserId));

      const emp = em.create(ContractorEmployeeEntity, {
        ...prepared,
        clientId,
        branchId,
        contractorUserId,
        name: trimmedName,
        employeeCode,
        isActive: true,
        status: prepared.status ?? 'ACTIVE',
      });
      return em.save(emp);
    });
  }

  /**
   * Bulk create employees from a parsed list (e.g. uploaded Excel rows).
   * Validates each row; returns per-row outcome. Does NOT abort on first error.
   */
  async bulkCreate(
    clientId: string,
    contractorUserId: string,
    defaultBranchId: string | undefined,
    rows: Array<Partial<ContractorEmployeeEntity> & Record<string, any>>,
  ): Promise<{ created: number; failed: number; results: BulkRowResult[] }> {
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new BadRequestException('No rows supplied');
    }
    if (rows.length > 1000) {
      throw new BadRequestException(
        'Bulk upload limited to 1000 rows per request',
      );
    }

    const results: BulkRowResult[] = [];
    let created = 0;
    let failed = 0;
    // Repeats inside the file itself: the rows are not in the table yet, so
    // the query below cannot see them.
    const seenAadhaar = new Map<string, number>();
    const seenName = new Map<string, number>();

    // Pre-load this contractor's allowed branches in this client so each
    // row's branchId can be validated cheaply (no per-row DB roundtrip).
    const allowedLinks = await this.branchContractorRepo.find({
      where: { clientId, contractorUserId },
      select: ['branchId'],
    });
    const allowedBranchIds = new Set(allowedLinks.map((l) => l.branchId));

    // Resolve schedule of employment once (shared across all rows for this contractor).
    const scheduledEmployment = await this.resolveSchedule(contractorUserId);

    // Branch states for the same reason as create(), in one query rather than
    // per row: a sheet that omits stateCode still gets its wage warning.
    const branchStates = new Map<string, string | null>();
    if (allowedBranchIds.size > 0) {
      const branches = await this.branchRepo.find({
        where: { id: In(Array.from(allowedBranchIds)) },
        select: ['id', 'stateCode'],
      });
      for (const b of branches) branchStates.set(b.id, b.stateCode ?? null);
    }

    for (let i = 0; i < rows.length; i++) {
      // Each row is validated here rather than by the global pipe: @Body() on
      // this endpoint carries the rows as plain objects precisely so that one
      // bad cell fails one row instead of the whole file. It is also the only
      // thing standing between a row and the entity — the spread below used to
      // let a row set any column prepare() does not delete, status and
      // dateOfExit included.
      const checked = validateBulkRow(rows[i]);
      if (!checked.ok) {
        failed++;
        results.push({ index: i, ok: false, error: checked.error });
        continue;
      }
      const raw = checked.row;
      const name = String(raw.name || '').trim();
      const branchId = String(raw.branchId || defaultBranchId || '').trim();

      if (!name) {
        failed++;
        results.push({ index: i, ok: false, error: 'Name is required' });
        continue;
      }
      if (!branchId) {
        failed++;
        results.push({ index: i, ok: false, error: 'Branch is required' });
        continue;
      }
      if (!allowedBranchIds.has(branchId)) {
        failed++;
        results.push({
          index: i,
          ok: false,
          error: 'Contractor is not mapped to this branch',
        });
        continue;
      }
      // Skill is required at bulk-upload time (Phase 1 contract).
      const skill = normalizeSkill(raw.skillCategory);
      if (!skill) {
        failed++;
        results.push({
          index: i,
          ok: false,
          error:
            'skillCategory is required and must be one of UNSKILLED, SEMI_SKILLED, SKILLED, HIGHLY_SKILLED',
        });
        continue;
      }

      const aadhaarKey = String(raw.aadhaar ?? '').replace(/\D/g, '');
      const nameKey = `${branchId}|${name.toLowerCase().replace(/\s+/g, ' ')}`;
      const earlier = aadhaarKey
        ? seenAadhaar.get(aadhaarKey)
        : seenName.get(nameKey);
      if (earlier !== undefined) {
        failed++;
        results.push({
          index: i,
          ok: false,
          error: `Same worker as row ${earlier + 1} of this file`,
        });
        continue;
      }

      try {
        const prepared = this.prepare({ ...raw, skillCategory: skill });

        // Item #4b: per-row min-wage soft check (warning, not abort).
        const wageWarning = await this.minWage.checkSalary({
          clientId,
          branchId,
          stateCode: branchStates.get(branchId) ?? prepared.stateCode ?? null,
          skillCategory: prepared.skillCategory ?? null,
          monthlySalary: prepared.monthlySalary ?? null,
          scheduledEmployment,
        });

        // One locked transaction per row: allocate and insert together, so the
        // lock is still held when the row becomes visible. Per row rather than
        // one block for the whole upload, so a row that fails validation does
        // not burn a number and the lock is not held across the entire file.
        const saved = await this.withCodeLock(clientId, async (em) => {
          await this.assertNoDuplicateRegistration(em, {
            clientId,
            branchId,
            contractorUserId,
            name,
            aadhaar: prepared.aadhaar,
          });
          const employeeCode =
            prepared.employeeCode ||
            (await this.nextEmployeeCode(em, clientId, contractorUserId));

          const emp = em.create(ContractorEmployeeEntity, {
            ...prepared,
            clientId,
            branchId,
            contractorUserId,
            name,
            employeeCode,
            isActive: true,
            status: prepared.status ?? 'ACTIVE',
          });
          return em.save(emp);
        });
        created++;
        if (aadhaarKey) seenAadhaar.set(aadhaarKey, i);
        else seenName.set(nameKey, i);
        results.push({
          index: i,
          ok: true,
          id: saved.id,
          name: saved.name,
          ...(wageWarning ? { error: `WARNING: ${wageWarning}` } : {}),
        });
      } catch (err: any) {
        failed++;
        results.push({
          index: i,
          ok: false,
          error: err?.message || 'Insert failed',
        });
      }
    }

    return { created, failed, results };
  }

  async list(
    contractorUserId: string,
    filters?: {
      branchId?: string;
      clientId?: string;
      isActive?: boolean;
      search?: string;
      detailsPending?: boolean;
    },
  ) {
    const qb = this.repo
      .createQueryBuilder('ce')
      .where('ce.contractorUserId = :contractorUserId', { contractorUserId });
    this.applyDetailsPending(qb, filters?.detailsPending);

    if (filters?.clientId)
      qb.andWhere('ce.clientId = :clientId', { clientId: filters.clientId });
    if (filters?.branchId)
      qb.andWhere('ce.branchId = :branchId', { branchId: filters.branchId });
    if (filters?.isActive !== undefined)
      qb.andWhere('ce.isActive = :isActive', { isActive: filters.isActive });
    if (filters?.search) {
      qb.andWhere('LOWER(ce.name) LIKE :s', {
        s: `%${filters.search.toLowerCase()}%`,
      });
    }

    qb.orderBy('ce.createdAt', 'DESC');
    const [data, total] = await qb.getManyAndCount();
    return { data, total };
  }

  /**
   * Narrow a listing to workers still owing an identity detail, or to those
   * whose record is complete. A blank column and one holding only spaces both
   * count as missing, as they do everywhere else.
   */
  private applyDetailsPending(
    qb: SelectQueryBuilder<ContractorEmployeeEntity>,
    detailsPending?: boolean,
  ) {
    if (detailsPending === undefined) return;
    const missing = PENDING_DETAIL_FIELDS.map(
      (field) => `COALESCE(TRIM(ce.${field}), '') = ''`,
    ).join(' OR ');
    qb.andWhere(detailsPending ? `(${missing})` : `NOT (${missing})`);
  }

  async listByBranch(
    clientId: string,
    branchId: string,
    filters?: {
      contractorUserId?: string;
      isActive?: boolean;
      search?: string;
      detailsPending?: boolean;
    },
  ) {
    const qb = this.repo
      .createQueryBuilder('ce')
      .where('ce.clientId = :clientId', { clientId })
      .andWhere('ce.branchId = :branchId', { branchId });
    this.applyDetailsPending(qb, filters?.detailsPending);

    if (filters?.contractorUserId)
      qb.andWhere('ce.contractorUserId = :cuid', {
        cuid: filters.contractorUserId,
      });
    if (filters?.isActive !== undefined)
      qb.andWhere('ce.isActive = :isActive', { isActive: filters.isActive });
    if (filters?.search) {
      qb.andWhere('LOWER(ce.name) LIKE :s', {
        s: `%${filters.search.toLowerCase()}%`,
      });
    }

    qb.orderBy('ce.createdAt', 'DESC');
    const [data, total] = await qb.getManyAndCount();
    return { data, total };
  }

  async findById(
    id: string,
    contractorUserId?: string,
  ): Promise<ContractorEmployeeEntity> {
    const where: any = { id };
    if (contractorUserId) where.contractorUserId = contractorUserId;
    const emp = await this.repo.findOne({ where });
    if (!emp) throw new NotFoundException('Contractor employee not found');
    return emp;
  }

  async update(
    id: string,
    contractorUserId: string,
    dto: Partial<ContractorEmployeeEntity>,
  ): Promise<ContractorEmployeeEntity> {
    const emp = await this.findById(id, contractorUserId);
    const prepared = this.prepare(dto);
    Object.assign(emp, prepared);

    // Item #4b: re-validate against min-wage using merged state+skill+salary.
    //
    // Branch-first, exactly as create() and payroll resolve it. Reading
    // emp.stateCode alone reopened the gate the moment it closed: the state is
    // deliberately not denormalised onto the row, so for every worker
    // registered through the form it is null, validateSalary() returned early,
    // and a compliant salary could be edited below the statutory minimum by the
    // next request. emp.branchId is the right source here because prepare()
    // strips branchId — an update cannot move the worker.
    const scheduledEmployment = await this.resolveSchedule(contractorUserId);
    await this.minWage.validateSalary({
      clientId: emp.clientId,
      branchId: emp.branchId,
      stateCode:
        (await this.resolveBranchStateCode(emp.branchId)) ??
        emp.stateCode ??
        null,
      skillCategory: emp.skillCategory ?? null,
      monthlySalary: emp.monthlySalary ?? null,
      scheduledEmployment,
    });

    // Filling in an Aadhaar is how a duplicate usually comes to light, so the
    // same check runs here — against everyone but this worker. Under the
    // client's lock and in the transaction that saves, or two edits assigning
    // the same Aadhaar at once would each see no duplicate and both write.
    if (prepared.name === undefined && prepared.aadhaar === undefined)
      return this.repo.save(emp);
    return this.withCodeLock(emp.clientId, async (em) => {
      await this.assertNoDuplicateRegistration(em, {
        clientId: emp.clientId,
        branchId: emp.branchId,
        contractorUserId: emp.contractorUserId,
        name: emp.name,
        aadhaar: emp.aadhaar,
        excludeId: emp.id,
      });
      return em.save(emp);
    });
  }

  async deactivate(
    id: string,
    contractorUserId: string,
    exitReason?: string,
  ): Promise<ContractorEmployeeEntity> {
    const emp = await this.findById(id, contractorUserId);
    if (emp.status === 'PENDING_DELETE') {
      throw new BadRequestException(
        'Delete request is pending branch approval',
      );
    }
    emp.isActive = false;
    emp.status = 'LEFT';
    emp.dateOfExit = operationalDate();
    emp.exitReason = exitReason || null;
    return this.repo.save(emp);
  }

  /** Reactivate a previously LEFT/INACTIVE worker. */
  async reactivate(
    id: string,
    contractorUserId: string,
  ): Promise<ContractorEmployeeEntity> {
    const emp = await this.findById(id, contractorUserId);
    if (emp.status === 'PENDING_DELETE') {
      throw new BadRequestException(
        'Delete request is pending branch approval',
      );
    }
    emp.isActive = true;
    emp.status = 'ACTIVE';
    emp.dateOfExit = null;
    emp.exitReason = null;
    return this.repo.save(emp);
  }

  /** Count active contractor employees per branch (for dashboard) */
  async countByBranch(
    clientId: string,
    branchId: string,
  ): Promise<{ total: number; male: number; female: number }> {
    const row = await this.repo.query(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(CASE WHEN LOWER(gender) IN ('m','male') THEN 1 END)::int AS male,
         COUNT(CASE WHEN LOWER(gender) IN ('f','female') THEN 1 END)::int AS female
       FROM contractor_employees
       WHERE client_id = $1 AND branch_id = $2 AND is_active = true`,
      [clientId, branchId],
    );
    return row?.[0] || { total: 0, male: 0, female: 0 };
  }

  async requestDelete(
    id: string,
    contractorUserId: string,
    reason?: string,
  ): Promise<{ message: string; requestId: string; status: string }> {
    const emp = await this.findById(id, contractorUserId);
    if (emp.status === 'PENDING_DELETE') {
      const existing = await this.findPendingDeleteRequest(id);
      if (existing) {
        return {
          message: 'Delete request already pending branch approval',
          requestId: existing.id,
          status: existing.status,
        };
      }
    }

    const existing = await this.findPendingDeleteRequest(id);
    if (existing) {
      emp.status = 'PENDING_DELETE';
      await this.repo.save(emp);
      return {
        message: 'Delete request already pending branch approval',
        requestId: existing.id,
        status: existing.status,
      };
    }

    let rows: Array<{ id: string; status: string }>;
    try {
      rows = await this.dataSource.query(
        `INSERT INTO approval_requests
           (request_type, requester_user_id, target_entity_id, target_entity_type, reason, status, created_at, updated_at)
         VALUES
           ('DELETE_CONTRACTOR_EMPLOYEE', $1, $2, 'CONTRACTOR_EMPLOYEE', $3, 'PENDING', NOW(), NOW())
         RETURNING id::text, status`,
        [
          contractorUserId,
          id,
          reason?.trim() || `Contractor requested deletion of ${emp.name}`,
        ],
      );
    } catch (err: any) {
      if (err?.code !== '23505') throw err;
      const latest = await this.findLatestDeleteRequest(id);
      if (latest?.id) {
        await this.dataSource.query(
          `UPDATE approval_requests
              SET status = 'PENDING',
                  requester_user_id = $2,
                  reason = $3,
                  approver_user_id = NULL,
                  approver_notes = NULL,
                  approved_at = NULL,
                  updated_at = NOW()
            WHERE id = $1::uuid`,
          [
            latest.id,
            contractorUserId,
            reason?.trim() || `Contractor requested deletion of ${emp.name}`,
          ],
        );
      }
      emp.status = 'PENDING_DELETE';
      await this.repo.save(emp);
      return {
        message: 'Delete request already pending branch approval',
        requestId: latest?.id || '',
        status: 'PENDING',
      };
    }

    emp.status = 'PENDING_DELETE';
    await this.repo.save(emp);

    return {
      message: 'Delete request submitted for branch approval',
      requestId: rows?.[0]?.id,
      status: rows?.[0]?.status || 'PENDING',
    };
  }

  async listPendingDeleteRequests(
    clientId: string,
    allowedBranchIds: string[] | 'ALL',
  ): Promise<
    Array<{
      id: string;
      contractorEmployeeId: string;
      contractorEmployeeName: string;
      contractorUserId: string;
      contractorName: string | null;
      branchId: string;
      reason: string | null;
      status: string;
      createdAt: string;
    }>
  > {
    await this.repairMissingPendingDeleteRequests(clientId);

    const params: any[] = [clientId];
    let branchSql = '';
    if (allowedBranchIds !== 'ALL') {
      if (!allowedBranchIds.length) return [];
      params.push(allowedBranchIds);
      branchSql = ` AND ce.branch_id = ANY($${params.length}::uuid[])`;
    }
    return this.dataSource.query(
      `SELECT
          ar.id::text AS "id",
          ce.id::text AS "contractorEmployeeId",
          ce.name AS "contractorEmployeeName",
          ce.contractor_user_id::text AS "contractorUserId",
          u.name AS "contractorName",
          ce.branch_id::text AS "branchId",
          ar.reason AS "reason",
          ar.status AS "status",
          ar.created_at AS "createdAt"
       FROM approval_requests ar
       JOIN contractor_employees ce ON ce.id = ar.target_entity_id
       LEFT JOIN users u ON u.id = ce.contractor_user_id
       WHERE ar.request_type = 'DELETE_CONTRACTOR_EMPLOYEE'
         AND ar.target_entity_type = 'CONTRACTOR_EMPLOYEE'
         AND ar.status = 'PENDING'
         AND ce.client_id = $1
         ${branchSql}
       ORDER BY ar.created_at DESC`,
      params,
    );
  }

  async reviewDeleteRequest(
    clientId: string,
    requestId: string,
    reviewerUserId: string,
    decision: 'APPROVED' | 'REJECTED',
    notes: string | null,
    allowedBranchIds: string[] | 'ALL',
  ): Promise<{ ok: true; status: string }> {
    if (!['APPROVED', 'REJECTED'].includes(decision)) {
      throw new BadRequestException('Decision must be APPROVED or REJECTED');
    }

    return this.dataSource.transaction(async (mgr) => {
      const rows = await mgr.query(
        `SELECT
            ar.id::text AS id,
            ar.status,
            ar.reason,
            ce.id::text AS contractor_employee_id,
            ce.branch_id::text AS branch_id,
            ce.name
         FROM approval_requests ar
         JOIN contractor_employees ce ON ce.id = ar.target_entity_id
         WHERE ar.id = $1::uuid
           AND ar.request_type = 'DELETE_CONTRACTOR_EMPLOYEE'
           AND ar.target_entity_type = 'CONTRACTOR_EMPLOYEE'
           AND ce.client_id = $2
         FOR UPDATE`,
        [requestId, clientId],
      );
      const req = rows?.[0];
      if (!req) throw new NotFoundException('Delete request not found');
      if (req.status !== 'PENDING') {
        throw new BadRequestException(`Request is already ${req.status}`);
      }
      if (
        allowedBranchIds !== 'ALL' &&
        !allowedBranchIds.includes(req.branch_id)
      ) {
        throw new BadRequestException('Request is outside your branch scope');
      }

      if (decision === 'REJECTED') {
        await mgr.query(
          `UPDATE approval_requests
              SET status = 'REJECTED',
                  approver_user_id = $2,
                  approver_notes = $3,
                  approved_at = NOW(),
                  updated_at = NOW()
            WHERE id = $1::uuid`,
          [requestId, reviewerUserId, notes],
        );
        await mgr.query(
          `UPDATE contractor_employees
              SET status = CASE WHEN is_active THEN 'ACTIVE' ELSE 'INACTIVE' END,
                  updated_at = NOW()
            WHERE id = $1::uuid
              AND status = 'PENDING_DELETE'`,
          [req.contractor_employee_id],
        );
        return { ok: true as const, status: 'REJECTED' };
      }

      await mgr.query(
        `UPDATE contractor_face_enrollments
            SET is_active = false, updated_at = NOW()
          WHERE contractor_employee_id = $1::uuid`,
        [req.contractor_employee_id],
      );
      const [reenrollTable] = await mgr.query<Array<{ exists: boolean }>>(
        `SELECT to_regclass('public.contractor_face_reenrollment_requests') IS NOT NULL AS "exists"`,
      );
      if (reenrollTable?.exists) {
        await mgr.query(
          `UPDATE contractor_face_reenrollment_requests
              SET status = 'CANCELLED',
                  reviewed_by = $2,
                  reviewed_at = NOW(),
                  review_notes = COALESCE(review_notes, $3)
            WHERE contractor_employee_id = $1::uuid
              AND status = 'PENDING'`,
          [
            req.contractor_employee_id,
            reviewerUserId,
            'Cancelled after worker deletion',
          ],
        );
      }
      await mgr.query(
        `UPDATE kiosk_enroll_tickets
            SET status = 'CANCELLED',
                cancelled_at = NOW(),
                cancelled_by = $2,
                reviewed_at = COALESCE(reviewed_at, NOW()),
                reviewed_by = COALESCE(reviewed_by, $2),
                notes = COALESCE(notes, $3)
          WHERE contractor_employee_id = $1::uuid
            AND status IN ('PENDING', 'REVIEW_PENDING')`,
        [
          req.contractor_employee_id,
          reviewerUserId,
          'Cancelled after worker deletion',
        ],
      );
      await mgr.query(
        `UPDATE contractor_employees
            SET is_active = false,
                status = 'INACTIVE',
                date_of_exit = COALESCE(date_of_exit, CURRENT_DATE),
                exit_reason = COALESCE($2, reason.reason, 'Deleted after branch approval'),
                updated_at = NOW()
           FROM (SELECT reason FROM approval_requests WHERE id = $3::uuid) reason
          WHERE contractor_employees.id = $1::uuid`,
        [req.contractor_employee_id, notes, requestId],
      );
      await mgr.query(
        `UPDATE approval_requests
            SET status = 'APPROVED',
                approver_user_id = $2,
                approver_notes = $3,
                approved_at = NOW(),
                updated_at = NOW()
          WHERE id = $1::uuid`,
        [requestId, reviewerUserId, notes],
      );
      return { ok: true as const, status: 'APPROVED' };
    });
  }

  private async findPendingDeleteRequest(
    contractorEmployeeId: string,
  ): Promise<{ id: string; status: string } | null> {
    const rows = await this.dataSource.query(
      `SELECT id::text, status
         FROM approval_requests
        WHERE request_type = 'DELETE_CONTRACTOR_EMPLOYEE'
          AND target_entity_type = 'CONTRACTOR_EMPLOYEE'
          AND target_entity_id = $1::uuid
          AND status = 'PENDING'
        ORDER BY created_at DESC
        LIMIT 1`,
      [contractorEmployeeId],
    );
    return rows?.[0] ?? null;
  }

  private async findLatestDeleteRequest(
    contractorEmployeeId: string,
  ): Promise<{ id: string; status: string } | null> {
    const rows = await this.dataSource.query(
      `SELECT id::text, status
         FROM approval_requests
        WHERE request_type = 'DELETE_CONTRACTOR_EMPLOYEE'
          AND target_entity_type = 'CONTRACTOR_EMPLOYEE'
          AND target_entity_id = $1::uuid
        ORDER BY created_at DESC
        LIMIT 1`,
      [contractorEmployeeId],
    );
    return rows?.[0] ?? null;
  }

  private async repairMissingPendingDeleteRequests(clientId: string) {
    await this.dataSource.query(
      `WITH stale AS (
         SELECT
           ce.id AS employee_id,
           ce.contractor_user_id,
           ce.name,
           latest.id AS latest_request_id
         FROM contractor_employees ce
         LEFT JOIN LATERAL (
           SELECT ar.id
             FROM approval_requests ar
            WHERE ar.request_type = 'DELETE_CONTRACTOR_EMPLOYEE'
              AND ar.target_entity_type = 'CONTRACTOR_EMPLOYEE'
              AND ar.target_entity_id = ce.id
            ORDER BY ar.created_at DESC
            LIMIT 1
         ) latest ON TRUE
         WHERE ce.client_id = $1
           AND ce.status = 'PENDING_DELETE'
           AND NOT EXISTS (
             SELECT 1
               FROM approval_requests pending
              WHERE pending.request_type = 'DELETE_CONTRACTOR_EMPLOYEE'
                AND pending.target_entity_type = 'CONTRACTOR_EMPLOYEE'
                AND pending.target_entity_id = ce.id
                AND pending.status = 'PENDING'
           )
       ),
       reopened AS (
         UPDATE approval_requests ar
            SET status = 'PENDING',
                requester_user_id = stale.contractor_user_id,
                reason = COALESCE(ar.reason, 'Contractor requested deletion of ' || stale.name),
                approver_user_id = NULL,
                approver_notes = NULL,
                approved_at = NULL,
                updated_at = NOW()
           FROM stale
          WHERE ar.id = stale.latest_request_id
          RETURNING stale.employee_id
       )
       INSERT INTO approval_requests
         (request_type, requester_user_id, target_entity_id, target_entity_type, reason, status, created_at, updated_at)
       SELECT
         'DELETE_CONTRACTOR_EMPLOYEE',
         stale.contractor_user_id,
         stale.employee_id,
         'CONTRACTOR_EMPLOYEE',
         'Contractor requested deletion of ' || stale.name,
         'PENDING',
         NOW(),
         NOW()
       FROM stale
       WHERE stale.latest_request_id IS NULL`,
      [clientId],
    );
  }
}
