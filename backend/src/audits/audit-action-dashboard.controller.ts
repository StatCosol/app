import { Controller, Get, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ReqUser } from '../access/access-scope.service';
import { AuditActionDashboardService } from './audit-action-dashboard.service';
@Controller({ path: 'auditor/action-dashboard', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('AUDITOR')
export class AuditActionDashboardController {
  constructor(private readonly service: AuditActionDashboardService) {}
  @Get() list(@CurrentUser() user: ReqUser) {
    return this.service.list(user);
  }
}
