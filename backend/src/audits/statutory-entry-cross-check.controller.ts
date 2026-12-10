import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ReqUser } from '../access/access-scope.service';
import { StatutoryEntryCrossCheckService } from './statutory-entry-cross-check.service';

/** The documents of one statutory audit compared with each other by AI. */
@Controller({ path: 'auditor/statutory-audit-entry', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('AUDITOR')
export class StatutoryEntryCrossCheckController {
  constructor(private readonly crossCheck: StatutoryEntryCrossCheckService) {}

  @Get(':id/cross-check')
  read(@CurrentUser() user: ReqUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.crossCheck.read(user, id);
  }

  @Post(':id/cross-check')
  run(@CurrentUser() user: ReqUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.crossCheck.run(user, id);
  }
}
