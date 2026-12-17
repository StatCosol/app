import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Response } from 'express';
import { Roles } from '../../auth/roles.decorator';
import { BranchAccessService } from '../../auth/branch-access.service';
import { SafetyDocumentsService } from '../safety-documents.service';
import { UploadSafetyDocumentDto } from '../dto/upload-safety-document.dto';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { ReqUser } from '../../access/access-scope.service';
import {
  makeSafeUploadOptions,
  assertSafeFile,
} from '../../common/safe-upload';

/**
 * Branch user controller for safety documents.
 * Branch users can upload, list, and delete their own safety documents.
 * Base: /api/v1/branch/safety-documents
 */
@ApiTags('Safety Documents')
@ApiBearerAuth('JWT')
@Controller({ path: 'branch/safety-documents', version: '1' })
@Roles('CLIENT')
export class BranchSafetyDocumentsController {
  constructor(
    private readonly svc: SafetyDocumentsService,
    private readonly branchAccess: BranchAccessService,
  ) {}

  /**
   * The user's branches, or only the one asked for when it is theirs. A master
   * user has none here and may ask for any branch of their own client.
   */
  private async ownBranchIds(
    user: ReqUser,
    branchId?: string,
  ): Promise<string[]> {
    const ids = await this.branchAccess.getUserBranchIds(user.id);
    if (!branchId) return ids;
    if (user.userType === 'MASTER') {
      // A master user has every branch of their own client and no other.
      if (!(await this.svc.isClientBranch(branchId, user.clientId!))) {
        throw new ForbiddenException('You do not have access to this branch');
      }
      return ids;
    }
    // An id is the same branch whatever the case of its letters.
    const own = ids.find((id) => id.toLowerCase() === branchId.toLowerCase());
    if (!own) {
      throw new ForbiddenException('You do not have access to this branch');
    }
    return [own];
  }

  /** Get master document list (seed data for dropdowns) */
  @ApiOperation({ summary: 'Get Master List' })
  @Get('master')
  async getMasterList(@Query() query: Record<string, string>) {
    return this.svc.getMasterList({
      frequency: query.frequency,
      category: query.category,
      applicableTo: query.applicableTo,
    });
  }

  /** Get master categories */
  @ApiOperation({ summary: 'Get Categories' })
  @Get('categories')
  async getCategories() {
    return this.svc.getMasterCategories();
  }

  /** Get Safety Risk Score for branch */
  @ApiOperation({ summary: 'Get Safety Score' })
  @Get('safety-score')
  async getSafetyScore(
    @CurrentUser() user: ReqUser,
    @Query('branchId', new ParseUUIDPipe({ optional: true })) branchId?: string,
  ) {
    const clientId = user.clientId!;
    const branchIds = await this.ownBranchIds(user, branchId);

    if (!branchIds.length && user.userType !== 'MASTER')
      throw new ForbiddenException('No assigned branches');
    if (user.userType === 'MASTER') {
      return this.svc.getSafetyScore({
        clientId,
        branchIds: branchId ? [branchId] : undefined,
      });
    }
    return this.svc.getSafetyScore({ branchIds, clientId });
  }

  /** Upload a safety document */
  @ApiOperation({ summary: 'File Interceptor' })
  @Post('upload')
  @UseInterceptors(
    FileInterceptor('file', makeSafeUploadOptions({ memory: true, maxMb: 10 })),
  )
  async upload(
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: UploadSafetyDocumentDto,
    @CurrentUser() user: ReqUser,
  ) {
    assertSafeFile(file);
    const userId = user.id;
    const clientId = user.clientId!;

    if (!clientId) {
      throw new BadRequestException('No client assigned to this user');
    }

    // Verify the user has access to this branch
    const branchIds = await this.branchAccess.getUserBranchIds(userId);
    if (user.userType !== 'MASTER' && !branchIds.includes(dto.branchId)) {
      throw new ForbiddenException('You do not have access to this branch');
    }

    const doc = await this.svc.upload(dto, file, userId, clientId);
    return {
      id: doc.id,
      fileName: doc.fileName,
      documentName: doc.documentName,
      category: doc.category,
      frequency: doc.frequency,
      createdAt: doc.createdAt,
    };
  }

  /** List safety documents for the branch user's branch(es) */
  @ApiOperation({ summary: 'List' })
  @Get()
  async list(
    @CurrentUser() user: ReqUser,
    @Query() query: Record<string, string>,
  ) {
    const userId = user.id;
    const clientId = user.clientId!;
    const branchIds = await this.branchAccess.getUserBranchIds(userId);

    // Master user: fetch all branches for client
    if (!branchIds.length && user.userType !== 'MASTER')
      throw new ForbiddenException('No assigned branches');
    if (user.userType === 'MASTER') {
      const allBranches = await this.svc['repo'].manager.query(
        `SELECT id FROM client_branches WHERE clientid = $1 AND deletedat IS NULL`,
        [clientId],
      );
      const allIds = allBranches.map((r: any) => r.id);
      if (!allIds.length) return [];
      return this.svc.listForBranch(allIds, {
        documentType: query.documentType,
        category: query.category,
        frequency: query.frequency,
      });
    }

    return this.svc.listForBranch(branchIds, {
      documentType: query.documentType,
      category: query.category,
      frequency: query.frequency,
    });
  }

  /** Get expiring safety documents for branch user */
  @ApiOperation({ summary: 'Get Expiring' })
  @Get('expiring')
  async getExpiring(
    @CurrentUser() user: ReqUser,
    @Query('branchId', new ParseUUIDPipe({ optional: true })) branchId?: string,
  ) {
    const branchIds = await this.ownBranchIds(user, branchId);

    if (!branchIds.length && user.userType !== 'MASTER')
      throw new ForbiddenException('No assigned branches');
    if (user.userType === 'MASTER') {
      // Master user: get all for client
      return this.svc.getExpiringDocuments({
        clientId: user.clientId!,
        branchIds: branchId ? [branchId] : undefined,
      });
    }

    return this.svc.getExpiringDocuments({
      branchIds,
      clientId: user.clientId!,
    });
  }

  /** Delete a safety document */
  @ApiOperation({ summary: 'Delete' })
  @Delete(':id')
  async delete(@Param('id') id: string, @CurrentUser() user: ReqUser) {
    const userId = user.id;
    const branchIds = await this.branchAccess.getUserBranchIds(userId);

    // Master user can delete any of their client's documents
    if (!branchIds.length && user.userType !== 'MASTER')
      throw new ForbiddenException('No assigned branches');
    if (user.userType === 'MASTER') {
      const clientId = user.clientId;
      const allBranches = await this.svc['repo'].manager.query(
        `SELECT id FROM client_branches WHERE clientid = $1 AND deletedat IS NULL`,
        [clientId],
      );
      return this.svc.deleteBranch(
        id,
        userId,
        allBranches.map((r: any) => r.id),
      );
    }

    return this.svc.deleteBranch(id, userId, branchIds);
  }

  /** Download a safety document */
  @ApiOperation({ summary: 'Download' })
  @Get(':id/download')
  async download(
    @Param('id') id: string,
    @CurrentUser() user: ReqUser,
    @Res() res: Response,
  ) {
    // The check moved into the service, which cannot be called without a
    // user — this controller had it right, the client one did not, and one
    // rule is what stops them diverging again.
    const { absolutePath, fileName, mimeType } =
      await this.svc.getDocumentForDownload(id, user);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${encodeURIComponent(fileName)}"`,
    );
    res.setHeader('Content-Type', mimeType);
    res.sendFile(absolutePath);
  }
}
