import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { Repository } from 'typeorm';
import { MonthlyComplianceUploadEntity } from './entities/monthly-compliance-upload.entity';
import { BranchAccessService } from '../auth/branch-access.service';
import * as fs from 'fs';
import * as path from 'path';
import { uniqueUploadDiskName } from '../common/safe-upload';

type UploadedFile = {
  originalname: string;
  buffer: Buffer;
  mimetype: string;
  size?: number;
};

@Injectable()
export class MonthlyDocumentsService {
  private readonly allowedMimeTypes = new Set([
    'application/pdf',
    'image/png',
    'image/jpeg',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-excel',
    'application/zip',
  ]);

  constructor(
    @InjectRepository(MonthlyComplianceUploadEntity)
    private readonly repo: Repository<MonthlyComplianceUploadEntity>,
    private readonly branchAccess: BranchAccessService,
  ) {}

  // ═══════════════════════════════════════════════════
  // LIST documents for a branch + month
  // ═══════════════════════════════════════════════════
  async list(
    user: { id: string; clientId: string },
    branchId: string,
    month: string,
    code?: string,
  ): Promise<MonthlyComplianceUploadEntity[]> {
    // Verify branch access
    await this.branchAccess.assertBranchAccess(user.id, branchId);

    const qb = this.repo
      .createQueryBuilder('d')
      .where('d.branch_id = :branchId', { branchId })
      .andWhere('d.month = :month', { month })
      .andWhere('d.is_deleted = false');

    if (code) {
      qb.andWhere('d.code = :code', { code });
    }

    return qb.orderBy('d.created_at', 'DESC').getMany();
  }

  // ═══════════════════════════════════════════════════
  // UPLOAD a document
  // ═══════════════════════════════════════════════════
  async upload(
    user: { id: string; clientId: string },
    branchId: string,
    month: string,
    code: string,
    file: UploadedFile,
  ): Promise<MonthlyComplianceUploadEntity> {
    // Month is also a directory segment; reject traversal before any file write.
    if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      throw new BadRequestException('month must be YYYY-MM');
    }
    if (!isUUID(branchId)) throw new BadRequestException('Invalid branch ID');
    if (!file?.buffer) throw new BadRequestException('File is required');
    if (!this.allowedMimeTypes.has(file.mimetype)) {
      throw new BadRequestException(
        `File type ${file.mimetype} is not allowed`,
      );
    }

    // Verify branch access
    await this.branchAccess.assertBranchAccess(user.id, branchId);

    // Save file to disk
    const root = path.resolve(process.cwd(), 'uploads', 'monthly-compliance');
    const dir = path.resolve(root, branchId, month);
    if (!dir.startsWith(root + path.sep))
      throw new BadRequestException('Invalid upload directory');
    const diskName = uniqueUploadDiskName(file.originalname, code);
    const filePath = path.resolve(dir, diskName);
    if (
      !filePath.startsWith(dir + path.sep) ||
      path.dirname(filePath) !== dir
    ) {
      throw new BadRequestException('Invalid upload name');
    }
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(filePath, file.buffer, { flag: 'wx' });

    const relativePath = path.relative(
      path.join(process.cwd(), 'uploads'),
      filePath,
    );

    const entity = this.repo.create({
      clientId: user.clientId,
      branchId,
      month,
      code,
      fileName: file.originalname,
      filePath: relativePath,
      fileSize: file.size || file.buffer.length,
      mimeType: file.mimetype,
      uploadedBy: user.id,
    });

    return this.repo.save(entity);
  }

  // ═══════════════════════════════════════════════════
  // DELETE (soft)
  // ═══════════════════════════════════════════════════
  async remove(
    user: { id: string; clientId: string },
    docId: string,
  ): Promise<{ deleted: true }> {
    const doc = await this.repo.findOne({
      where: { id: docId, isDeleted: false },
    });
    if (!doc) throw new NotFoundException('Document not found');

    // Verify branch access
    await this.branchAccess.assertBranchAccess(user.id, doc.branchId);

    doc.isDeleted = true;
    await this.repo.save(doc);
    return { deleted: true };
  }
}
