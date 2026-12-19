import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ReqUser } from '../access/access-scope.service';
import { MonthlyReportsService } from './monthly-reports.service';
import {
  GenerateMonthlyReportDto,
  ListMonthlyReportsDto,
  UpdateMonthlyReportTextDto,
} from './monthly-reports.dto';

/** Staff review workflow: CRM (client reports), CCO (CEO report), ADMIN; CEO reads published. */
@ApiTags('Monthly reports')
@ApiBearerAuth('JWT')
@Controller({ path: 'monthly-reports', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN', 'CRM', 'CCO', 'CEO')
export class MonthlyReportsController {
  constructor(private readonly svc: MonthlyReportsService) {}

  @Get()
  list(@CurrentUser() user: ReqUser, @Query() q: ListMonthlyReportsDto) {
    return this.svc.listForStaff(user, q);
  }

  @Post('generate')
  @Roles('ADMIN', 'CRM', 'CCO')
  generate(
    @CurrentUser() user: ReqUser,
    @Body() dto: GenerateMonthlyReportDto,
  ) {
    return this.svc.generateFor(
      user,
      dto.kind,
      dto.clientId ?? null,
      dto.period,
    );
  }

  @Get(':id')
  get(@CurrentUser() user: ReqUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.get(user, id);
  }

  @Get(':id/pdf')
  async pdf(
    @CurrentUser() user: ReqUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Res() res: Response,
  ) {
    const { buf, filename } = await this.svc.pdf(user, id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.end(buf);
  }

  @Patch(':id/text')
  @Roles('ADMIN', 'CRM', 'CCO')
  updateText(
    @CurrentUser() user: ReqUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateMonthlyReportTextDto,
  ) {
    return this.svc.updateNarrative(user, id, dto);
  }

  @Post(':id/regenerate')
  @Roles('ADMIN', 'CRM', 'CCO')
  regenerate(
    @CurrentUser() user: ReqUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.svc.regenerate(user, id);
  }

  @Post(':id/approve')
  @Roles('ADMIN', 'CRM', 'CCO')
  approve(
    @CurrentUser() user: ReqUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.svc.approve(user, id);
  }

  @Post(':id/send')
  @Roles('ADMIN', 'CRM', 'CCO')
  send(@CurrentUser() user: ReqUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.send(user, id);
  }
}

/** Client portal: approved/sent reports of the caller's own client. */
@ApiTags('Monthly reports')
@ApiBearerAuth('JWT')
@Controller({ path: 'client/monthly-reports', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('CLIENT')
export class ClientMonthlyReportsController {
  constructor(private readonly svc: MonthlyReportsService) {}

  @Get()
  list(@CurrentUser() user: ReqUser) {
    return this.svc.listForClient(user);
  }

  @Get(':id')
  get(@CurrentUser() user: ReqUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.get(user, id);
  }

  @Get(':id/pdf')
  async pdf(
    @CurrentUser() user: ReqUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Res() res: Response,
  ) {
    const { buf, filename } = await this.svc.pdf(user, id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.end(buf);
  }
}
