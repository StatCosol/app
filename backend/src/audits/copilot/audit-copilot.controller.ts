import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { RolesGuard } from '../../auth/roles.guard';
import { Roles } from '../../auth/roles.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { ReqUser } from '../../access/access-scope.service';
import { AuditCopilotService } from './audit-copilot.service';
import {
  CopilotBulkDecisionDto,
  CopilotDecisionDto,
  CopilotChecklistDto,
} from './audit-copilot.dto';

@ApiTags('Audit co-pilot')
@ApiBearerAuth('JWT')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller({ path: 'auditor/audits/:auditId/copilot', version: '1' })
@Roles('AUDITOR')
export class AuditCopilotController {
  constructor(private readonly copilot: AuditCopilotService) {}

  @ApiOperation({ summary: 'Suggest answers for open checklist points' })
  @Post('checklist')
  @Throttle({ default: { limit: 6, ttl: 60000 } })
  suggestChecklist(
    @CurrentUser() user: ReqUser,
    @Param('auditId', ParseUUIDPipe) auditId: string,
    @Body() body: CopilotChecklistDto,
  ) {
    return this.copilot.suggestChecklist(user, auditId, body);
  }

  @ApiOperation({ summary: 'Draft the observation for a non-complied point' })
  @Post('items/:itemId/observation')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  draftObservation(
    @CurrentUser() user: ReqUser,
    @Param('auditId', ParseUUIDPipe) auditId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ) {
    return this.copilot.draftObservation(user, auditId, itemId);
  }

  @ApiOperation({ summary: 'Draft the executive summary' })
  @Post('summary')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  draftSummary(
    @CurrentUser() user: ReqUser,
    @Param('auditId', ParseUUIDPipe) auditId: string,
  ) {
    return this.copilot.draftSummary(user, auditId);
  }

  @ApiOperation({
    summary: 'Accept (optionally edited) or reject one suggestion',
  })
  @Post('suggestions/:suggestionId/decision')
  decide(
    @CurrentUser() user: ReqUser,
    @Param('auditId', ParseUUIDPipe) auditId: string,
    @Param('suggestionId', ParseUUIDPipe) suggestionId: string,
    @Body() body: CopilotDecisionDto,
  ) {
    return this.copilot.decide(user, auditId, suggestionId, body);
  }

  @ApiOperation({ summary: 'Accept or reject several suggestions' })
  @Post('suggestions/decisions')
  decideMany(
    @CurrentUser() user: ReqUser,
    @Param('auditId', ParseUUIDPipe) auditId: string,
    @Body() body: CopilotBulkDecisionDto,
  ) {
    return this.copilot.decideMany(user, auditId, body.items);
  }
}

@ApiTags('Audit co-pilot')
@ApiBearerAuth('JWT')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller({ path: 'ai/audit-copilot', version: '1' })
export class AuditCopilotStatsController {
  constructor(private readonly copilot: AuditCopilotService) {}

  @ApiOperation({ summary: 'Co-pilot suggestion acceptance rates' })
  @Get('stats')
  @Roles('ADMIN')
  stats(@Query('days') days?: string) {
    return this.copilot.stats(Number(days) || 90);
  }
}
