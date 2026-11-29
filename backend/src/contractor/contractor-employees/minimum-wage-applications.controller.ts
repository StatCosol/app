import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { RolesGuard } from '../../auth/roles.guard';
import { Roles } from '../../auth/roles.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { ReqUser, AccessScopeService } from '../../access/access-scope.service';
import { MinimumWageApplicationsService } from './minimum-wage-applications.service';

export class ApplyPublishedWageDto {
  @IsUUID() clientId: string;
  @IsOptional() @IsUUID() branchId?: string;
  @IsUUID() publicationId: string;
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) effectiveFrom: string;
  @IsString() @MinLength(8) @MaxLength(1000) reason: string;
}

@Controller({ path: 'minimum-wage-applications', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN', 'CRM')
export class MinimumWageApplicationsController {
  constructor(
    private readonly svc: MinimumWageApplicationsService,
    private readonly access: AccessScopeService,
  ) {}
  @Get('publications') publications() {
    return this.svc.publications();
  }
  @Post('publish/:rateId')
  @Roles('ADMIN')
  publish(
    @CurrentUser() user: ReqUser,
    @Param('rateId', ParseUUIDPipe) id: string,
  ) {
    return this.svc.publish(user, id);
  }
  @Get('clients') clients(@CurrentUser() user: ReqUser) {
    return this.access.listAllowedClients(user);
  }
  @Get('clients/:clientId/branches')
  branches(
    @CurrentUser() user: ReqUser,
    @Param('clientId', ParseUUIDPipe) id: string,
  ) {
    return this.access.listAllowedBranches(user, id);
  }
  @Get('clients/:clientId')
  history(
    @CurrentUser() user: ReqUser,
    @Param('clientId', ParseUUIDPipe) id: string,
  ) {
    return this.svc.history(user, id);
  }
  @Post()
  apply(@CurrentUser() user: ReqUser, @Body() dto: ApplyPublishedWageDto) {
    return this.svc.apply(user, dto);
  }
}
