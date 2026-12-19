import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { DataSource } from 'typeorm';
import { AccessScopeService, ReqUser } from '../../access/access-scope.service';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { Roles } from '../../auth/roles.decorator';
import { RolesGuard } from '../../auth/roles.guard';
import { PayrollPrecheckService } from './payroll-precheck.service';
import {
  AcknowledgePrecheckFindingDto,
  BulkAcknowledgePrecheckDto,
  UpdatePrecheckSettingsDto,
} from './precheck.dto';

const XLSX =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Pre-release check for employee payroll runs (payroll/runs/:runId/precheck). */
@ApiTags('Payroll')
@ApiBearerAuth('JWT')
@Controller({ path: 'payroll', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('PAYROLL', 'ADMIN', 'CCO')
export class PayrollPrecheckController {
  constructor(
    private readonly precheck: PayrollPrecheckService,
    private readonly access: AccessScopeService,
    private readonly ds: DataSource,
  ) {}

  /** Scope: the run's client must be inside the caller's span. */
  private async authorizeRun(user: ReqUser, runId: string) {
    const [run] = await this.ds.query(
      'SELECT client_id FROM payroll_runs WHERE id=$1',
      [runId],
    );
    if (!run) throw new NotFoundException('Payroll run not found');
    await this.access.assertClientAllowed(user, run.client_id);
    return run.client_id as string;
  }

  @ApiOperation({ summary: 'Latest pre-release check for a run' })
  @Get('runs/:runId/precheck')
  async get(
    @Param('runId', ParseUUIDPipe) runId: string,
    @CurrentUser() user: ReqUser,
  ) {
    const clientId = await this.authorizeRun(user, runId);
    return this.precheck.getReport('EMPLOYEE_RUN', runId, clientId);
  }

  @ApiOperation({ summary: 'Re-run the pre-release check' })
  @Post('runs/:runId/precheck/run')
  async run(
    @Param('runId', ParseUUIDPipe) runId: string,
    @CurrentUser() user: ReqUser,
  ) {
    await this.authorizeRun(user, runId);
    return this.precheck.check('EMPLOYEE_RUN', runId, 'MANUAL', user);
  }

  @ApiOperation({ summary: 'Acknowledge a finding with a reason' })
  @Post('runs/:runId/precheck/findings/:findingId/acknowledge')
  async acknowledge(
    @Param('runId', ParseUUIDPipe) runId: string,
    @Param('findingId', ParseUUIDPipe) findingId: string,
    @Body() body: AcknowledgePrecheckFindingDto,
    @CurrentUser() user: ReqUser,
  ) {
    await this.authorizeRun(user, runId);
    return this.precheck.acknowledge(
      'EMPLOYEE_RUN',
      runId,
      findingId,
      body.reason,
      user,
    );
  }

  @ApiOperation({
    summary: 'Acknowledge selected employee payroll findings together',
  })
  @Post('runs/:runId/precheck/findings/acknowledge')
  async acknowledgeSelected(
    @Param('runId', ParseUUIDPipe) runId: string,
    @Body() body: BulkAcknowledgePrecheckDto,
    @CurrentUser() user: ReqUser,
  ) {
    const clientId = await this.authorizeRun(user, runId);
    return this.precheck.acknowledgeSelected(
      runId,
      clientId,
      body.findingIds,
      body.reason,
      user,
    );
  }

  @ApiOperation({ summary: 'Export the pre-release check to xlsx' })
  @Get('runs/:runId/precheck/export')
  async export(
    @Param('runId', ParseUUIDPipe) runId: string,
    @CurrentUser() user: ReqUser,
  ) {
    await this.authorizeRun(user, runId);
    const buf = await this.precheck.exportXlsx('EMPLOYEE_RUN', runId);
    return new StreamableFile(buf, {
      type: XLSX,
      disposition: `attachment; filename="payroll-precheck-${runId}.xlsx"`,
    });
  }

  @ApiOperation({ summary: 'Pre-release check thresholds for a client' })
  @Get('precheck/settings/:clientId')
  async getSettings(
    @Param('clientId', ParseUUIDPipe) clientId: string,
    @CurrentUser() user: ReqUser,
  ) {
    await this.access.assertClientAllowed(user, clientId);
    return this.precheck.getSettings(clientId);
  }

  @ApiOperation({ summary: 'Update pre-release check thresholds (ADMIN)' })
  @Put('precheck/settings/:clientId')
  @Roles('ADMIN')
  async putSettings(
    @Param('clientId', ParseUUIDPipe) clientId: string,
    @Body() body: UpdatePrecheckSettingsDto,
    @CurrentUser() user: ReqUser,
  ) {
    await this.access.assertClientAllowed(user, clientId);
    return this.precheck.saveSettings(clientId, body, user);
  }
}
