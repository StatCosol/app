import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { LawTrackerService } from './law-tracker.service';
import {
  AddAllowedHostDto,
  ApproveProposalDto,
  CreateLawSourceDto,
  RejectProposalDto,
  UpdateContentChangeRequestDto,
  UpdateLawSourceDto,
} from './law-tracker.dto';

/** Law-change tracker: every endpoint is ADMIN-only. Nothing changes without an approval here. */
@Controller({ path: 'admin/law-tracker', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
export class LawTrackerController {
  constructor(private readonly svc: LawTrackerService) {}

  @Get('summary')
  summary() {
    return this.svc.summary();
  }

  @Get('sources')
  sources() {
    return this.svc.listSources();
  }

  @Post('sources')
  createSource(@Body() dto: CreateLawSourceDto, @CurrentUser() user: any) {
    return this.svc.createSource(dto, user);
  }

  @Put('sources/:id')
  updateSource(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateLawSourceDto,
  ) {
    return this.svc.updateSource(id, dto);
  }

  @Post('sources/:id/check')
  checkSource(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.runAll(id);
  }

  @Get('allowed-hosts')
  hosts() {
    return this.svc.listAllowedHosts();
  }

  @Post('allowed-hosts')
  addHost(@Body() dto: AddAllowedHostDto, @CurrentUser() user: any) {
    return this.svc.addAllowedHost(dto, user);
  }

  @Delete('allowed-hosts/:host')
  removeHost(@Param('host') host: string) {
    return this.svc.removeAllowedHost(host);
  }

  @Post('triage')
  triage() {
    return this.svc.triagePending();
  }

  @Get('items')
  items(@Query('status') status?: string) {
    return this.svc.listItems(status);
  }

  @Get('items/:id')
  item(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.getItem(id);
  }

  @Get('items/:id/raw')
  async raw(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const doc = await this.svc.getItemRaw(id);
    const pdf = doc.contentType.includes('pdf');
    res.setHeader(
      'Content-Type',
      pdf ? 'application/pdf' : 'text/plain; charset=utf-8',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="law-item-${id}.${pdf ? 'pdf' : 'txt'}"`,
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(doc.body);
  }

  @Post('items/:id/triage')
  triageItem(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.triageItem(id);
  }

  @Get('proposals')
  proposals(@Query('status') status?: string) {
    return this.svc.listProposals(status);
  }

  @Get('proposals/:id')
  proposal(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.getProposal(id);
  }

  @Post('proposals/:id/approve')
  approve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApproveProposalDto,
    @CurrentUser() user: any,
  ) {
    return this.svc.approve(id, dto, user);
  }

  @Post('proposals/:id/reject')
  reject(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RejectProposalDto,
    @CurrentUser() user: any,
  ) {
    return this.svc.reject(id, dto, user);
  }

  @Get('change-requests')
  changeRequests(@Query('status') status?: string) {
    return this.svc.listChangeRequests(status);
  }

  @Patch('change-requests/:id')
  updateChangeRequest(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateContentChangeRequestDto,
  ) {
    return this.svc.updateChangeRequest(id, dto);
  }
}
