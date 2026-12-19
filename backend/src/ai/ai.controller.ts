import {
  Controller,
  Get,
  Post,
  Put,
  Param,
  Body,
  Query,
  HttpException,
  HttpStatus,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Roles } from '../auth/roles.decorator';
import { BranchAccessService } from '../auth/branch-access.service';
import { AiRiskEngineService } from './ai-risk-engine.service';
import { seesUnpublishedObservations } from '../audits/client-audit-progress';
import { AiAuditService } from './ai-audit.service';
import { AiPayrollAnomalyService } from './ai-payroll-anomaly.service';
import { AiCoreService } from './ai-core.service';
import { AiQueryDraftService } from './ai-query-draft.service';
import { AiDocumentCheckService } from './ai-document-check.service';
import { AiRequestLogService } from './ai-request-log.service';
import { AiCostTrackingService } from './ai-cost-tracking.service';
import { AiAuditObservationLearningService } from './ai-audit-observation-learning.service';
import {
  RunRiskAssessmentDto,
  GenerateAuditObservationDto,
  DetectPayrollAnomaliesDto,
  UpdateAiConfigDto,
  ReviewObservationDto,
  ResolveAnomalyDto,
  QueryDraftDto,
  BranchRiskAssessmentDto,
} from './dto/ai.dto';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AccessScopeService, ReqUser } from '../access/access-scope.service';

function parseDocCheckSource(v?: string): 'CONTRACTOR' | 'BRANCH' {
  const s = (v || 'CONTRACTOR').toUpperCase();
  if (s !== 'CONTRACTOR' && s !== 'BRANCH')
    throw new BadRequestException('source must be CONTRACTOR or BRANCH');
  return s;
}

@ApiTags('AI')
@ApiBearerAuth('JWT')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller({ path: 'ai', version: '1' })
export class AiController {
  constructor(
    private readonly riskEngine: AiRiskEngineService,
    private readonly auditAi: AiAuditService,
    private readonly payrollAi: AiPayrollAnomalyService,
    private readonly aiCore: AiCoreService,
    private readonly queryDraft: AiQueryDraftService,
    private readonly docCheck: AiDocumentCheckService,
    private readonly requestLog: AiRequestLogService,
    private readonly branchAccess: BranchAccessService,
    private readonly costTracking: AiCostTrackingService,
    private readonly remarkLibrary: AiAuditObservationLearningService,
    private readonly access: AccessScopeService,
  ) {}

  // ─── Configuration ────────────────────────────────
  @ApiOperation({ summary: 'Get Config' })
  @Get('config')
  @Roles('ADMIN')
  async getConfig() {
    const config = await this.aiCore.getConfig();
    if (!config) return { configured: false };
    return {
      configured: !!config.apiKeyEncrypted,
      provider: config.provider,
      modelName: config.modelName,
      temperature: config.temperature,
      maxTokens: config.maxTokens,
      isActive: config.isActive,
    };
  }

  @ApiOperation({ summary: 'Update Config' })
  @Put('config')
  @Roles('ADMIN')
  async updateConfig(@Body() dto: UpdateAiConfigDto) {
    await this.aiCore.updateConfig(dto);
    return this.getConfig();
  }

  @ApiOperation({ summary: 'Get Status' })
  @Get('status')
  @Roles('ADMIN', 'CEO', 'CCO')
  async getStatus() {
    const ready = await this.aiCore.isReady();
    return {
      aiEnabled: ready,
      message: ready
        ? 'AI key is stored. A successful AI request is required to verify the connection.'
        : 'AI API key not configured. Fallback mode active with rule-based analysis.',
    };
  }

  // ─── Risk Engine ──────────────────────────────────
  @ApiOperation({ summary: 'Run Risk Assessment' })
  @Post('risk/assess')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Roles('ADMIN', 'CEO', 'CCO', 'CRM')
  async runRiskAssessment(
    @Body() dto: RunRiskAssessmentDto,
    @CurrentUser() user: ReqUser,
  ) {
    await this.assertClientScope(user, dto.clientId);
    try {
      return await this.riskEngine.runAssessment(
        dto.clientId,
        user.userId,
        dto.assessmentType,
      );
    } catch (err: any) {
      throw new HttpException(
        err?.message || 'Risk assessment failed',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  @ApiOperation({ summary: 'Get Client Risk' })
  @Get('risk/client/:clientId')
  @Roles('ADMIN', 'CEO', 'CCO', 'CRM')
  async getClientRisk(
    @Param('clientId') clientId: string,
    @CurrentUser() user: ReqUser,
  ) {
    await this.assertClientScope(user, clientId);
    const latest = await this.riskEngine.getLatestAssessment(clientId);
    if (!latest)
      return {
        assessed: false,
        message: 'No risk assessment available. Run one first.',
      };
    return latest;
  }

  @ApiOperation({ summary: 'Get Client Risk History' })
  @Get('risk/client/:clientId/history')
  @Roles('ADMIN', 'CEO', 'CCO', 'CRM')
  async getClientRiskHistory(
    @CurrentUser() user: ReqUser,
    @Param('clientId') clientId: string,
    @Query('limit') limit?: string,
  ) {
    await this.assertClientScope(user, clientId);
    return this.riskEngine.getAssessmentHistory(clientId, Number(limit) || 10);
  }

  @ApiOperation({ summary: 'Get High Risk Clients' })
  @Get('risk/high-risk')
  @Roles('ADMIN', 'CEO', 'CCO')
  async getHighRiskClients(
    @CurrentUser() user: ReqUser,
    @Query('limit') limit?: string,
    @Query('includeAll') includeAll?: string,
  ) {
    const all = includeAll === 'true' || includeAll === '1';
    return this.riskEngine.getHighRiskClients(
      Number(limit) || 20,
      all,
      await this.scopeClientIds(user),
    );
  }

  @ApiOperation({ summary: 'Get Platform Risk Summary' })
  @Get('risk/summary')
  @Roles('ADMIN', 'CEO', 'CCO')
  async getPlatformRiskSummary(@CurrentUser() user: ReqUser) {
    return this.riskEngine.getPlatformRiskSummary(
      await this.scopeClientIds(user),
    );
  }

  // ─── Insights ─────────────────────────────────────
  @ApiOperation({ summary: 'Get Insights' })
  @Get('insights')
  @Roles('ADMIN', 'CEO', 'CCO', 'CRM')
  async getInsights(
    @CurrentUser() user: ReqUser,
    @Query('clientId') clientId?: string,
    @Query('limit') limit?: string,
  ) {
    return this.riskEngine.getInsights(
      clientId,
      Number(limit) || 50,
      await this.scopeClientIds(user),
    );
  }

  @ApiOperation({ summary: 'Dismiss Insight' })
  @Put('insights/:id/dismiss')
  @Roles('ADMIN', 'CEO', 'CCO')
  async dismissInsight(@Param('id') id: string, @CurrentUser() user: ReqUser) {
    const insight = await this.riskEngine.getInsight(id);
    if (insight.clientId) await this.assertClientScope(user, insight.clientId);
    else if (user.roleCode !== 'ADMIN' && user.roleCode !== 'CEO')
      throw new ForbiddenException(
        'Only platform administrators can dismiss global insights',
      );
    await this.riskEngine.dismissInsight(id, user.userId);
    return { success: true };
  }

  // ─── Audit Observations ───────────────────────────
  @ApiOperation({ summary: 'Generate Audit Observation' })
  @Post('audit/generate-observation')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Roles('AUDITOR', 'ADMIN', 'CCO')
  async generateAuditObservation(
    @Body() dto: GenerateAuditObservationDto,
    @CurrentUser() user: ReqUser,
  ) {
    await this.assertClientScope(user, dto.clientId);
    if (dto.branchId) await this.assertBranchScope(user, dto.branchId);
    try {
      return await this.auditAi.generateObservation(dto);
    } catch (err: any) {
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        'Observation generation failed',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  @ApiOperation({ summary: 'List Observations' })
  @Get('audit/observations')
  @Roles('ADMIN', 'CCO', 'CRM', 'AUDITOR')
  async listObservations(
    @CurrentUser() user: ReqUser,
    @Query('clientId') clientId?: string,
    @Query('auditId') auditId?: string,
    @Query('status') status?: string,
  ) {
    return this.auditAi.listObservations(
      { clientId, auditId, status },
      50,
      await this.scopeClientIds(user),
    );
  }

  @ApiOperation({ summary: 'Get Observation' })
  @Get('audit/observations/:id')
  @Roles('ADMIN', 'CCO', 'CRM', 'AUDITOR')
  async getObservation(@CurrentUser() user: ReqUser, @Param('id') id: string) {
    const obs = await this.auditAi.getObservation(id);
    await this.access.assertDocumentInScope(user, {
      clientId: obs.clientId,
      branchId: obs.branchId,
    });
    if (user.roleCode === 'CCO')
      await this.access.assertCcoClientAllowed(user, obs.clientId);
    return obs;
  }

  @ApiOperation({ summary: 'Review Observation' })
  @Put('audit/observations/:id/review')
  @Roles('CCO', 'CRM')
  async reviewObservation(
    @Param('id') id: string,
    @Body() dto: ReviewObservationDto,
    @CurrentUser() user: ReqUser,
  ) {
    const observation = await this.auditAi.getObservation(id);
    await this.access.assertDocumentInScope(user, {
      clientId: observation.clientId,
      branchId: observation.branchId,
    });
    if (user.roleCode === 'CCO') {
      await this.access.assertCcoClientAllowed(user, observation.clientId);
    }
    return this.auditAi.reviewObservation(
      id,
      user.userId,
      dto.status,
      dto.auditorNotes,
    );
  }

  // ─── Phase 2: Audit Remark Library (AI Observation Learning) ───
  @ApiOperation({ summary: 'Search audit remark library for similar findings' })
  @Get('audit/remarks/search')
  @Roles('AUDITOR', 'ADMIN', 'CCO', 'CEO', 'CRM')
  async searchRemarkLibrary(
    @Query('q') q: string,
    @Query('findingType') findingType?: string,
    @Query('stateCode') stateCode?: string,
    @Query('actCode') actCode?: string,
    @Query('limit') limit?: string,
  ) {
    if (!q || q.trim().length < 6) {
      return { matches: [] };
    }
    return this.remarkLibrary.search({
      findingDescription: q,
      findingType: findingType || null,
      stateCode: stateCode || null,
      actCode: actCode || null,
      limit: limit ? Math.min(50, Math.max(1, parseInt(limit, 10) || 10)) : 10,
    });
  }

  // ─── Payroll Anomaly Detection ────────────────────
  @ApiOperation({ summary: 'Detect Payroll Anomalies' })
  @Post('payroll/detect-anomalies')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Roles('ADMIN', 'CEO', 'CCO', 'PAYROLL')
  async detectPayrollAnomalies(
    @Body() dto: DetectPayrollAnomaliesDto,
    @CurrentUser() user: ReqUser,
  ) {
    await this.assertClientScope(user, dto.clientId);
    try {
      return await this.payrollAi.detectAnomalies(
        dto.clientId,
        dto.payrollRunId,
      );
    } catch (err: any) {
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        'Anomaly detection could not be completed. Please retry or contact support.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  @ApiOperation({ summary: 'List Anomalies' })
  @Get('payroll/anomalies/:clientId')
  @Roles('ADMIN', 'CEO', 'CCO', 'PAYROLL')
  async listAnomalies(
    @CurrentUser() user: ReqUser,
    @Param('clientId') clientId: string,
    @Query('status') status?: string,
    @Query('type') anomalyType?: string,
  ) {
    await this.assertClientScope(user, clientId);
    return this.payrollAi.listAnomalies(clientId, { status, anomalyType });
  }

  @ApiOperation({ summary: 'Get Anomaly Summary' })
  @Get('payroll/anomaly-summary/:clientId')
  @Roles('ADMIN', 'CEO', 'CCO', 'PAYROLL')
  async getAnomalySummary(
    @Param('clientId') clientId: string,
    @CurrentUser() user: ReqUser,
  ) {
    await this.assertClientScope(user, clientId);
    return this.payrollAi.getAnomalySummary(clientId);
  }

  @ApiOperation({ summary: 'Resolve Anomaly' })
  @Put('payroll/anomalies/:id/resolve')
  @Roles('ADMIN', 'CCO', 'PAYROLL')
  async resolveAnomaly(
    @Param('id') id: string,
    @Body() dto: ResolveAnomalyDto,
    @CurrentUser() user: ReqUser,
  ) {
    const anomaly = await this.payrollAi.getAnomaly(id);
    await this.access.assertDocumentInScope(user, anomaly);
    await this.assertClientScope(user, anomaly.clientId);
    return this.payrollAi.resolveAnomaly(
      id,
      user.userId,
      dto.status,
      dto.resolutionNotes,
    );
  }

  // ─── AI Dashboard Summary ─────────────────────────
  @ApiOperation({ summary: 'Get Ai Dashboard' })
  @Get('dashboard')
  @Roles('ADMIN', 'CEO', 'CCO')
  async getAiDashboard(@CurrentUser() user: ReqUser) {
    const clientIds = await this.scopeClientIds(user);
    const [riskSummary, insights] = await Promise.all([
      this.riskEngine.getPlatformRiskSummary(clientIds),
      this.riskEngine.getInsights(undefined, 10, clientIds),
    ]);
    return {
      riskSummary,
      recentInsights: insights,
    };
  }

  // ─── Query Draft (Auto-Route + Reply) ─────────────
  @ApiOperation({ summary: 'Generate Query Draft' })
  @Post('query-draft')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Roles('ADMIN', 'CEO', 'CCO', 'CRM')
  async generateQueryDraft(
    @Body() dto: QueryDraftDto,
    @CurrentUser() user: ReqUser,
  ) {
    try {
      return await this.queryDraft.draft({
        message: dto.message,
        queryTypeHint: dto.queryTypeHint,
        subject: dto.subject,
        createdBy: user?.userId,
      });
    } catch (err: any) {
      throw new HttpException(
        err?.message || 'Query draft failed',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  // ─── Document Check ───────────────────────────────
  @ApiOperation({ summary: 'Run Document Check' })
  @Post('document-check/:documentId')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Roles('ADMIN', 'CCO', 'CRM', 'AUDITOR')
  async runDocumentCheck(
    @Param('documentId') documentId: string,
    @CurrentUser() user: ReqUser,
    @Query('source') sourceParam?: string,
  ) {
    const source = parseDocCheckSource(sourceParam);
    // Outside the try: a scope refusal must reach the caller as a 403/404,
    // not be rewrapped as "Document check failed" (500).
    await this.assertDocCheckScope(user, source, documentId);
    try {
      return await this.docCheck.checkDocument(
        documentId,
        user?.userId,
        source,
      );
    } catch (err: any) {
      throw new HttpException(
        err?.message || 'Document check failed',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /** Latest AI check of one document, shown to the reviewer beside it. */
  @ApiOperation({ summary: 'Latest Document Check' })
  @Get('document-check/:documentId/latest')
  @Roles('ADMIN', 'CCO', 'CRM', 'AUDITOR')
  async latestDocumentCheck(
    @Param('documentId') documentId: string,
    @CurrentUser() user: ReqUser,
    @Query('source') sourceParam?: string,
  ) {
    const source = parseDocCheckSource(sourceParam);
    await this.assertDocCheckScope(user, source, documentId);
    const [check, aiAvailable] = await Promise.all([
      this.docCheck.latestCheck(source, documentId),
      this.aiCore.isReady(),
    ]);
    return { aiAvailable, check };
  }

  private async assertDocCheckScope(
    user: ReqUser,
    source: 'CONTRACTOR' | 'BRANCH',
    documentId: string,
  ) {
    const owner = await this.docCheck.documentOwner(documentId, source);
    if (!owner) throw new NotFoundException('Document not found');
    await this.access.assertDocumentInScope(user, owner);
    if (user.roleCode === 'CCO') {
      if (!owner.clientId)
        throw new ForbiddenException('Document has no assigned company');
      await this.access.assertCcoClientAllowed(user, owner.clientId);
    }
  }

  @ApiOperation({ summary: 'List Document Checks' })
  @Get('document-checks')
  @Roles('ADMIN', 'CCO', 'CRM', 'AUDITOR')
  async listDocumentChecks(
    @CurrentUser() user: ReqUser,
    @Query('clientId') clientId?: string,
    @Query('branchId') branchId?: string,
    @Query('result') result?: string,
    @Query('limit') limit?: string,
  ) {
    return this.docCheck.listChecks({
      clientId,
      branchId,
      result,
      limit: Number(limit) || 50,
      clientIds: await this.scopeClientIds(user),
    });
  }

  // ─── Branch-Level Risk Assessment ─────────────────
  @ApiOperation({ summary: 'Run Branch Risk Assessment' })
  @Post('risk/branch-assess')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Roles('ADMIN', 'CEO', 'CCO', 'CRM')
  async runBranchRiskAssessment(
    @Body() dto: BranchRiskAssessmentDto,
    @CurrentUser() user: ReqUser,
  ) {
    await this.assertBranchScope(user, dto.branchId);
    try {
      return await this.riskEngine.runBranchAssessment({
        branchId: dto.branchId,
        year: dto.year,
        month: dto.month,
        assessedBy: user?.userId,
      });
    } catch (err: any) {
      throw new HttpException(
        err?.message || 'Branch risk assessment failed',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  @ApiOperation({ summary: 'Get Branch Risk' })
  @Get('risk/branch/:branchId')
  @Roles('ADMIN', 'CEO', 'CCO', 'CRM', 'CLIENT', 'BRANCH', 'AUDITOR')
  async getBranchRisk(
    @CurrentUser() user: ReqUser,
    @Param('branchId') branchId: string,
    @Query('year') yearStr: string,
    @Query('month') monthStr: string,
  ) {
    await this.assertBranchScope(user, branchId);
    if (user.roleCode === 'CLIENT' || user.roleCode === 'BRANCH') {
      await this.branchAccess.assertBranchAccess(user.userId, branchId);
    }
    const year = Number(yearStr);
    const month = Number(monthStr);
    if (!year || !month || month < 1 || month > 12) {
      throw new HttpException('Invalid year/month', HttpStatus.BAD_REQUEST);
    }
    try {
      return await this.riskEngine.getBranchRiskSnapshot(
        branchId,
        year,
        month,
        !seesUnpublishedObservations(user.roleCode),
      );
    } catch (err: any) {
      throw new HttpException(
        err?.message || 'Branch risk lookup failed',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  // ─── AI Request Audit Trail ───────────────────────
  @ApiOperation({ summary: 'List Ai Requests' })
  @Get('requests')
  @Roles('ADMIN')
  async listAiRequests(
    @Query('module') module?: string,
    @Query('status') status?: string,
    @Query('limit') limit?: string,
  ) {
    return this.requestLog.listRequests({
      module,
      status,
      limit: Number(limit) || 50,
    });
  }

  @ApiOperation({ summary: 'Get Ai Request' })
  @Get('requests/:id')
  @Roles('ADMIN')
  async getAiRequest(@Param('id') id: string) {
    return this.requestLog.getRequest(id);
  }

  // ─── Cost Tracking ────────────────────────────────
  @ApiOperation({ summary: 'Get Usage Summary' })
  @Get('usage')
  @Roles('ADMIN')
  async getUsageSummary(
    @Query('month') month: string,
    @Query('clientId') clientId?: string,
  ) {
    if (!month) {
      const now = new Date();
      month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    }
    return this.costTracking.getMonthlySummary(month, clientId);
  }

  /**
   * The clients this caller may see, for list filters: null for global roles,
   * otherwise the assigned (or own) clients. A clientId on the request is
   * already checked by ScopeGuard; this covers the request that names none.
   */
  private async scopeClientIds(user: ReqUser): Promise<string[] | null> {
    if (user.roleCode === 'CCO')
      return this.access.getCcoClientIds(user.userId ?? user.id);
    const scope = await this.access.getScope(user);
    if (scope.level === 'all') return null;
    if (scope.level === 'clients') return scope.clientIds ?? [];
    return scope.clientId ? [scope.clientId] : [];
  }

  private async assertClientScope(user: ReqUser, clientId: string) {
    await this.access.assertClientAllowed(user, clientId);
    if (user.roleCode === 'CCO')
      await this.access.assertCcoClientAllowed(user, clientId);
  }

  private async assertBranchScope(user: ReqUser, branchId: string) {
    await this.access.assertBranchAllowed(user, branchId);
    if (user.roleCode === 'CCO')
      await this.access.assertCcoBranchAllowed(user, branchId);
  }
}
