import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { diskStorage } from 'multer';
import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ReqUser } from '../access/access-scope.service';
import { SmartUploadService } from './smart-upload.service';
import {
  CommitSmartUploadDto,
  SMART_UPLOAD_MAX_FILES,
  StageSmartUploadDto,
} from './dto/smart-upload.dto';

const INCOMING_DIR = path.join(
  process.cwd(),
  'uploads',
  'smart-upload-incoming',
);

/**
 * Disk storage with random names and the usual 10 MB cap. Type checks run
 * per file in the service (MIME + extension + magic bytes) so one bad file
 * is reported on its row instead of failing the whole batch.
 */
const stageUploadOptions = {
  storage: diskStorage({
    destination: (_req, _file, cb) => {
      fs.mkdirSync(INCOMING_DIR, { recursive: true });
      cb(null, INCOMING_DIR);
    },
    filename: (_req, _file, cb) => cb(null, randomUUID()),
  }),
  limits: { fileSize: 10 * 1024 * 1024, files: SMART_UPLOAD_MAX_FILES },
};

@ApiTags('Smart Upload')
@ApiBearerAuth('JWT')
@Controller({ path: 'smart-upload', version: '1' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('CLIENT', 'BRANCH', 'BRANCH_DESK', 'CRM', 'CONTRACTOR')
export class SmartUploadController {
  constructor(private readonly svc: SmartUploadService) {}

  @ApiOperation({ summary: 'Stage a batch of files and get AI suggestions' })
  @Post('stage')
  @UseInterceptors(
    FilesInterceptor('files', SMART_UPLOAD_MAX_FILES, stageUploadOptions),
  )
  stage(
    @CurrentUser() user: ReqUser,
    @Body() dto: StageSmartUploadDto,
    @UploadedFiles() files: Express.Multer.File[],
  ) {
    return this.svc.stage(user, files ?? [], dto);
  }

  @ApiOperation({ summary: 'Get a staged batch' })
  @Get(':batchId')
  get(
    @CurrentUser() user: ReqUser,
    @Param('batchId', new ParseUUIDPipe()) batchId: string,
  ) {
    return this.svc.getBatch(user, batchId);
  }

  @ApiOperation({ summary: 'File the confirmed rows, reject the rest' })
  @Post(':batchId/commit')
  commit(
    @CurrentUser() user: ReqUser,
    @Param('batchId', new ParseUUIDPipe()) batchId: string,
    @Body() dto: CommitSmartUploadDto,
  ) {
    return this.svc.commit(user, batchId, dto);
  }

  @ApiOperation({ summary: 'Discard a staged batch' })
  @Delete(':batchId')
  discard(
    @CurrentUser() user: ReqUser,
    @Param('batchId', new ParseUUIDPipe()) batchId: string,
  ) {
    return this.svc.discardBatch(user, batchId);
  }
}
