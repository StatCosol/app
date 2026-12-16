import {
  Body,
  Controller,
  Get,
  Logger,
  Param,
  ParseUUIDPipe,
  ConflictException,
  NotFoundException,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { DataSource } from 'typeorm';
import { AuditOutputEngineService } from '../automation/services/audit-output-engine.service';
import { readIssuedReport } from './issued-report';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AccessScopeService, ReqUser } from '../access/access-scope.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  QA_NC_THRESHOLD,
  QA_NEW_AUDITOR_REPORTS,
  QA_RANDOM_PERCENT,
  QA_WINDOW_DAYS,
  QaReviewInput,
  qaNotice,
  recordReportQa,
  reportQaDetail,
  reportQaQueue,
} from './audit-report-qa';

@Controller({ path: 'cco/report-qa', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('CCO')
export class AuditReportQaController {
  private readonly logger = new Logger(AuditReportQaController.name);
  constructor(
    private readonly db: DataSource,
    private readonly scope: AccessScopeService,
    private readonly notifications: NotificationsService,
    private readonly output: AuditOutputEngineService,
  ) {}

  @Get()
  async queue(@CurrentUser() user: ReqUser) {
    const ids = await this.scope.getCcoClientIds(user.userId);
    return {
      rule: {
        randomPercent: QA_RANDOM_PERCENT,
        ncThreshold: QA_NC_THRESHOLD,
        newAuditorReports: QA_NEW_AUDITOR_REPORTS,
        windowDays: QA_WINDOW_DAYS,
      },
      items: await reportQaQueue(this.db, ids),
    };
  }

  @Get(':reportId')
  async detail(
    @CurrentUser() user: ReqUser,
    @Param('reportId', ParseUUIDPipe) reportId: string,
  ) {
    const ids = await this.scope.getCcoClientIds(user.userId);
    return reportQaDetail(this.db, reportId, ids);
  }

  /** The whole report, as it was or will be issued: every point, remark and file. */
  @Get(':reportId/preview')
  async preview(
    @CurrentUser() user: ReqUser,
    @Param('reportId', ParseUUIDPipe) reportId: string,
    @Res() res: Response,
  ) {
    const ids = await this.scope.getCcoClientIds(user.userId);
    // Same access, status and sample rules as reading the text.
    const report = await reportQaDetail(this.db, reportId, ids);
    let pdf: Buffer | null;
    if (report.status === 'PUBLISHED') {
      pdf = await readIssuedReport(this.db, reportId);
    } else {
      // The engine renders the audit's newest revision; it must be this one.
      const latest = await this.output.generateReportVersion(report.auditId);
      if (latest.version !== report.versionNo)
        throw new ConflictException('Report changed. Reload before reviewing.');
      pdf = latest.pdfBuffer;
    }
    if (!pdf) throw new NotFoundException('Audit report is unavailable');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="audit-report-${reportId}.pdf"`,
    );
    res.send(pdf);
  }

  // Plain-typed body on purpose: recordReportQa validates every field itself.
  @Post(':reportId')
  async review(
    @CurrentUser() user: ReqUser,
    @Param('reportId', ParseUUIDPipe) reportId: string,
    @Body() body: QaReviewInput,
  ) {
    const ids = await this.scope.getCcoClientIds(user.userId);
    const result = await this.db.transaction((manager) =>
      recordReportQa(
        manager,
        { userId: user.userId, roleCode: user.roleCode },
        reportId,
        body,
        ids,
      ),
    );
    // The review is saved. A notice that fails to send must not undo it or
    // invite a second submission.
    const notice = qaNotice(result);
    // Reported per person: a recall request that reached only the auditor must
    // not read to the CCO as if the CRM had been told as well.
    const send = async (
      to: string | null,
      who: string,
    ): Promise<'SENT' | 'FAILED' | 'NONE'> => {
      if (!to) return 'NONE';
      try {
        await this.notifications.notifyUser(
          to,
          {
            queryType: 'AUDIT',
            subject: notice.subject,
            message: notice.message,
            clientId: result.report.clientId,
            branchId: result.report.branchId || undefined,
          },
          { fromUserId: user.userId, fromRole: 'CCO' },
        );
        return 'SENT';
      } catch {
        this.logger.warn(
          `Report review ${result.id} saved; notice to the ${who} failed`,
        );
        return 'FAILED';
      }
    };
    const { auditorId, crmId } = result.report;
    const auditor = await send(auditorId, 'auditor');
    const crm =
      crmId && crmId === auditorId ? auditor : await send(crmId, 'CRM');
    const sent = new Set(
      [auditor === 'SENT' && auditorId, crm === 'SENT' && crmId].filter(
        Boolean,
      ),
    );
    return {
      id: result.id,
      verdict: result.verdict,
      notified: sent.size,
      notice: { auditor, crm },
    };
  }
}
