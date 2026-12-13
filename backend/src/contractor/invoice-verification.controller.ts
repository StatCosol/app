import {
  Controller,
  Get,
  Post,
  UseGuards,
  Body,
  Query,
  Param,
  ParseUUIDPipe,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { ReqUser } from '../access/access-scope.service';
import {
  InvoiceVerificationService,
  BillInput,
} from './invoice-verification.service';

@Controller({ path: 'invoice-verification', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('CONTRACTOR', 'CRM', 'CLIENT', 'BRANCH_DESK')
export class InvoiceVerificationController {
  constructor(private service: InvoiceVerificationService) {}
  @Get()
  list(
    @CurrentUser() user: ReqUser,
    @Query('clientId', ParseUUIDPipe) client: string,
    @Query('periodMonth') month: string,
  ) {
    return this.service.list(user, client, month);
  }
  @Post(':id')
  @Roles('CRM', 'CONTRACTOR')
  act(
    @CurrentUser() user: ReqUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body('clientId', ParseUUIDPipe) clientId: string,
    @Body() input: BillInput,
  ) {
    return this.service.act(user, id, { ...input, clientId });
  }
}
