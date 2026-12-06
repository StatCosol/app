import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ReqUser } from '../access/access-scope.service';
import {
  AuditProgrammeDto,
  AuditProgrammeService,
} from './audit-programme.service';

@Controller({ path: 'audit-programmes', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
export class AuditProgrammeController {
  constructor(private readonly service: AuditProgrammeService) {}
  @Get()
  @Roles('CRM', 'AUDITOR')
  list(@CurrentUser() user: ReqUser, @Query('recordScope') scope?: string) {
    return this.service.list(user, scope);
  }
  @Post()
  @Roles('CRM')
  create(@CurrentUser() user: ReqUser, @Body() dto: AuditProgrammeDto) {
    return this.service.create(user, dto);
  }
}
