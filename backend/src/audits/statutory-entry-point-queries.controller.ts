import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ReqUser } from '../access/access-scope.service';
import {
  PointChange,
  StatutoryEntryPointQueriesService,
} from './statutory-entry-point-queries.service';

// Plain-typed bodies on purpose: the service validates every field itself.
@Controller({ path: 'crm/statutory-audit-entry', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('CRM')
export class CrmStatutoryEntryPointsController {
  constructor(private readonly svc: StatutoryEntryPointQueriesService) {}

  @Get(':id') read(
    @CurrentUser() user: ReqUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.svc.crmRead(user, id);
  }

  @Get(':id/points/:itemId/voice-note')
  async voiceNote(
    @CurrentUser() user: ReqUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId') itemId: string,
    @Res() res: Response,
  ) {
    const note = await this.svc.crmVoiceNote(user, id, itemId);
    const ext =
      note.mime_type === 'audio/mp4' ? 'm4a' : note.mime_type.slice(6);
    res.setHeader('Content-Type', note.mime_type);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="voice-note.${ext}"`,
    );
    res.send(note.content);
  }

  @Post(':id/points/:itemId/queries') raise(
    @CurrentUser() user: ReqUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId') itemId: string,
    @Body() body: { question: string },
  ) {
    return this.svc.raise(user, id, itemId, body?.question);
  }

  @Post(':id/queries/:queryId/resolve') resolve(
    @CurrentUser() user: ReqUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('queryId', ParseUUIDPipe) queryId: string,
    @Body() body: { note?: string },
  ) {
    return this.svc.resolve(user, id, queryId, body?.note);
  }
}

@Controller({ path: 'auditor/statutory-entry-queries', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('AUDITOR')
export class AuditorStatutoryEntryQueriesController {
  constructor(private readonly svc: StatutoryEntryPointQueriesService) {}

  @Get(':id') read(
    @CurrentUser() user: ReqUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.svc.auditorRead(user, id);
  }

  @Post(':id/:queryId/reply') reply(
    @CurrentUser() user: ReqUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('queryId', ParseUUIDPipe) queryId: string,
    @Body() body: { reply: string; change?: PointChange | null },
  ) {
    return this.svc.reply(user, id, queryId, body?.reply, body?.change);
  }
}
