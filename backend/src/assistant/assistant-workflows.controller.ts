import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { IsObject, IsIn } from 'class-validator';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ReqUser } from '../access/access-scope.service';
import { AssistantWorkflowsService } from './assistant-workflows.service';

class PreparePaymentBody {
  @IsObject() input: Record<string, unknown>;
}
class PrepareWorkflowBody extends PreparePaymentBody {
  @IsIn([
    'billing.record-payment',
    'support.change-status',
    'registrations.review-request',
    'requests.create',
  ])
  action: string;
}

@Controller({ path: 'assistant/actions', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN', 'ACCOUNTS', 'CLIENT', 'CRM', 'PF_TEAM')
@Throttle({ default: { limit: 10, ttl: 60000 } })
export class AssistantWorkflowsController {
  constructor(private readonly workflows: AssistantWorkflowsService) {}
  @Get('capabilities') capabilities(@CurrentUser() user: ReqUser) {
    return {
      actions: this.workflows.actions(user),
    };
  }
  @Post('prepare') prepareWorkflow(
    @CurrentUser() user: ReqUser,
    @Headers('authorization') auth: string,
    @Body() body: PrepareWorkflowBody,
  ) {
    return this.workflows.prepare(user, auth, body.input, body.action);
  }
  @Post('payments/prepare') prepare(
    @CurrentUser() user: ReqUser,
    @Headers('authorization') auth: string,
    @Body() body: PreparePaymentBody,
  ) {
    return this.workflows.prepare(user, auth, body.input);
  }
  @Post(':id/confirm') confirm(
    @CurrentUser() user: ReqUser,
    @Headers('authorization') auth: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.workflows.confirm(user, auth, id);
  }
  @Post(':id/cancel') async cancel(
    @CurrentUser() user: ReqUser,
    @Headers('authorization') auth: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.workflows.cancel(user, auth, id);
    return { status: 'CANCELLED' };
  }
}
