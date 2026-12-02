import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ReqUser } from '../access/access-scope.service';
import { AssistantService } from './assistant.service';
import { AskAssistantDto } from './dto/ask-assistant.dto';

/**
 * Ask StatCo — read-only questions over the caller's own data.
 * Every portal role may ask; what each role can look up (and whose rows) is
 * decided in AssistantScopeService / AssistantToolsService, not here.
 */
@ApiTags('Ask StatCo')
@ApiBearerAuth('JWT')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(
  'ADMIN',
  'CEO',
  'CCO',
  'CRM',
  'AUDITOR',
  'PAYROLL',
  'PAYDEK',
  'CLIENT',
  'BRANCH_DESK',
  'CONTRACTOR',
  'EMPLOYEE',
  'ACCOUNTS',
  'SALES',
  'PF_TEAM',
  'TIME_OFFICE_EXECUTIVE',
  'TIME_OFFICE_MANAGER',
)
@Controller({ path: 'assistant', version: '1' })
export class AssistantController {
  constructor(private readonly assistant: AssistantService) {}

  @Get('status')
  status() {
    return this.assistant.status();
  }

  /** Counts of what is waiting on this user; shown when the panel opens. */
  @Get('brief')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  brief(@CurrentUser() user: ReqUser) {
    return this.assistant.brief(user);
  }

  @Post('ask')
  @HttpCode(200)
  @Throttle({ default: { limit: 6, ttl: 60000 } })
  ask(
    @CurrentUser() user: ReqUser,
    @Body() body: AskAssistantDto,
    @Headers('authorization') authorization?: string,
  ) {
    return this.assistant.ask(user, body, authorization);
  }
}
