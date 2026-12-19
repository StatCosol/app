import {
  Controller,
  Get,
  Query,
  UseGuards,
  ParseUUIDPipe,
  Param,
} from '@nestjs/common';
import { BranchesService } from './branches.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { DataSource } from 'typeorm';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AccessScopeService, ReqUser } from '../access/access-scope.service';

/**
 * Common Branches Controller
 * Provides branch listing endpoints accessible to multiple roles
 */
@ApiTags('Branches')
@ApiBearerAuth('JWT')
@Controller({ path: 'branches', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
export class BranchesCommonController {
  constructor(
    private readonly service: BranchesService,
    private readonly dataSource: DataSource,
    private readonly access: AccessScopeService,
  ) {}

  /**
   * GET /api/branches
   * List all branches (filtered by user role and assignments)
   *
   * Query params:
   * - clientId (optional): Filter by client
   * - status (optional): Filter by status (ACTIVE, INACTIVE)
   * - search (optional): Search by branch name or code
   * - limit (optional, default 100)
   * - offset (optional, default 0)
   */
  @ApiOperation({ summary: 'List' })
  @Get()
  @Roles('ADMIN', 'CEO', 'CCO', 'CRM', 'AUDITOR', 'CLIENT')
  async list(
    @Query() query: Record<string, string>,
    @CurrentUser() user: ReqUser,
  ) {
    const rawLimit = parseInt(query.limit, 10);
    const limit = Number.isFinite(rawLimit)
      ? Math.min(Math.max(rawLimit, 1), 500)
      : 100;
    const rawOffset = parseInt(query.offset, 10);
    const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
    const clientId = query.clientId;
    const status = query.status || 'ACTIVE';
    const search = (query.search || '').trim();

    const scope = await this.access.getScope(user);

    if (clientId) {
      await this.access.assertClientAllowed(user, clientId);
    }

    const effectiveClientId =
      scope.level === 'client' || scope.level === 'branches'
        ? scope.clientId
        : clientId;

    if (effectiveClientId && !search && status === 'ACTIVE') {
      let branches = await this.service.findByClient(effectiveClientId, false);
      if (scope.level === 'branches') {
        const allowed = new Set(scope.branchIds ?? []);
        branches = branches.filter((b) => allowed.has(b.id));
      }
      return { items: branches, total: branches.length };
    }

    const whereClauses: string[] = ['b.isdeleted = false'];
    const params: unknown[] = [];
    const nextParam = (val: unknown): string => {
      params.push(val);
      return `$${params.length}`;
    };

    if (effectiveClientId) {
      whereClauses.push(`b.clientid = ${nextParam(effectiveClientId)}`);
    } else if (scope.level === 'clients') {
      const allowedClients = scope.clientIds ?? [];
      if (!allowedClients.length) return { items: [], total: 0 };
      whereClauses.push(
        `b.clientid = ANY(${nextParam(allowedClients)}::uuid[])`,
      );
    }

    if (scope.level === 'branches') {
      const allowedBranches = scope.branchIds ?? [];
      if (!allowedBranches.length) return { items: [], total: 0 };
      whereClauses.push(`b.id = ANY(${nextParam(allowedBranches)}::uuid[])`);
    }

    if (status !== 'ALL') {
      whereClauses.push(`b.status = ${nextParam(status)}`);
    }
    if (search) {
      whereClauses.push(`b.branchname ILIKE ${nextParam(`%${search}%`)}`);
    }

    const limitParam = nextParam(limit);
    const offsetParam = nextParam(offset);

    const sql = `
      SELECT
        b.id,
        b.clientid,
        b.branchname,
        b.branchtype,
        b.statecode,
        b.city,
        b.pincode,
        b.headcount,
        b.status
      FROM client_branches b
      WHERE ${whereClauses.join(' AND ')}
      ORDER BY b.branchname
      LIMIT ${limitParam} OFFSET ${offsetParam}
    `;

    const branches = await this.dataSource.query(sql, params);
    return { items: branches, total: branches.length };
  }

  /**
   * GET /api/branches/:id
   * Get single branch details
   */
  @ApiOperation({ summary: 'Find One' })
  @Get(':id')
  @Roles('ADMIN', 'CEO', 'CCO', 'CRM', 'AUDITOR', 'CLIENT')
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: ReqUser,
  ) {
    const branch = await this.service.findById(id, false);
    await this.access.assertBranchAllowed(user, branch.id);
    return branch;
  }
}
