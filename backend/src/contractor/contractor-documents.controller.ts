import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { ContractorDocumentsService } from './contractor-documents.service';
import type {
  ContractorDocumentCreateDto,
  ContractorDocumentReuploadDto,
} from './contractor-documents.service';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ReqUser } from '../access/access-scope.service';
import { makeSafeUploadOptions, assertSafeFile } from '../common/safe-upload';
import { Throttle } from '@nestjs/throttler';
import { ContractorDocumentPrecheckDto } from '../ai/dto/document-precheck.dto';

const fileUploadOptions = makeSafeUploadOptions({
  folder: 'contractor-documents',
  maxMb: 10,
  allowedMimes: [
    'application/pdf',
    'image/png',
    'image/jpeg',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ],
});

/** Pre-check reads the bytes in memory and never writes them to disk. */
const precheckUploadOptions = makeSafeUploadOptions({
  memory: true,
  maxMb: 10,
  allowedMimes: ['application/pdf', 'image/png', 'image/jpeg'],
});

@ApiTags('Contractor')
@ApiBearerAuth('JWT')
@Controller({ path: 'contractor/documents', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('CONTRACTOR')
export class ContractorDocumentsController {
  constructor(private readonly svc: ContractorDocumentsService) {}

  @ApiOperation({ summary: 'List' })
  @Get()
  list(@CurrentUser() user: ReqUser, @Query() q: Record<string, string>) {
    return this.svc.contractorList(user, q);
  }

  @ApiOperation({ summary: 'Upload' })
  @Post('upload')
  @UseInterceptors(FileInterceptor('file', fileUploadOptions))
  upload(
    @CurrentUser() user: ReqUser,
    @Body() dto: ContractorDocumentCreateDto,
    @UploadedFile() file: Express.Multer.File,
  ) {
    assertSafeFile(file);
    return this.svc.contractorUpload(user, dto, file);
  }

  /**
   * AI reads the file before it is uploaded; nothing is saved to the
   * document list. The uploader sees the result and may upload anyway.
   */
  @ApiOperation({ summary: 'AI pre-check before upload' })
  @Post('ai-precheck')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @UseInterceptors(FileInterceptor('file', precheckUploadOptions))
  precheck(
    @CurrentUser() user: ReqUser,
    @Body() dto: ContractorDocumentPrecheckDto,
    @UploadedFile() file: Express.Multer.File,
  ) {
    assertSafeFile(file);
    return this.svc.precheckUpload(user, dto, file);
  }

  @ApiOperation({ summary: 'Reupload' })
  @Post('reupload/:id')
  @UseInterceptors(FileInterceptor('file', fileUploadOptions))
  reupload(
    @CurrentUser() user: ReqUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ContractorDocumentReuploadDto,
    @UploadedFile() file: Express.Multer.File,
  ) {
    assertSafeFile(file);
    return this.svc.contractorReupload(user, id, dto, file);
  }
}
