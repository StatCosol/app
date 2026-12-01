import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import type { SmartUploadMode, Suggestion } from './smart-upload-classifier';

/** Staged files are kept this long, then deleted unfiled. */
export const STAGING_TTL_MS = 24 * 60 * 60 * 1000;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type StagedFileStatus = 'STAGED' | 'FILED' | 'REJECTED' | 'INVALID';

export interface StagedFile {
  id: string;
  originalName: string;
  mimetype: string;
  size: number;
  /** Random server-side name inside the batch folder ('' when INVALID). */
  diskName: string;
  status: StagedFileStatus;
  error?: string | null;
  suggestion?: Suggestion | null;
  documentId?: string | null;
}

export interface StagedBatch {
  id: string;
  ownerUserId: string;
  mode: SmartUploadMode;
  clientId: string | null;
  createdAt: string;
  expiresAt: string;
  aiUsed: boolean;
  files: StagedFile[];
}

/**
 * Disk-backed staging area for smart uploads: one folder per batch holding
 * the files under random names plus a manifest. Nothing in here is a filed
 * document; batches expire after STAGING_TTL_MS and are swept hourly.
 */
@Injectable()
export class SmartUploadStagingService {
  private readonly logger = new Logger(SmartUploadStagingService.name);
  readonly root: string;
  /** Where multer writes incoming files before they join a batch. */
  readonly incomingDir: string;

  constructor() {
    const uploads = path.resolve(process.cwd(), 'uploads');
    this.root = path.resolve(
      process.env.SMART_UPLOAD_STAGING_DIR ||
        path.join(uploads, 'smart-upload-staging'),
    );
    this.incomingDir = path.join(uploads, 'smart-upload-incoming');
  }

  private batchDir(batchId: string): string {
    if (!UUID_RE.test(batchId)) throw new NotFoundException('Batch not found');
    return path.join(this.root, batchId);
  }

  private manifestPath(batchId: string): string {
    return path.join(this.batchDir(batchId), 'manifest.json');
  }

  createBatch(params: {
    ownerUserId: string;
    mode: SmartUploadMode;
    clientId: string | null;
    now?: Date;
  }): StagedBatch {
    const now = params.now ?? new Date();
    const batch: StagedBatch = {
      id: randomUUID(),
      ownerUserId: params.ownerUserId,
      mode: params.mode,
      clientId: params.clientId,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + STAGING_TTL_MS).toISOString(),
      aiUsed: false,
      files: [],
    };
    fs.mkdirSync(this.batchDir(batch.id), { recursive: true });
    this.save(batch);
    return batch;
  }

  /** Move (or write) a validated file into the batch folder. */
  addFile(
    batch: StagedBatch,
    file: {
      originalName: string;
      mimetype: string;
      size: number;
      sourcePath?: string;
      buffer?: Buffer;
    },
  ): StagedFile {
    const id = randomUUID();
    const ext = path
      .extname(file.originalName)
      .toLowerCase()
      .replace(/[^.a-z0-9]/g, '')
      .slice(0, 10);
    const diskName = `${id}${ext}`;
    const target = path.join(this.batchDir(batch.id), diskName);
    if (file.sourcePath) {
      try {
        fs.renameSync(file.sourcePath, target);
      } catch {
        fs.copyFileSync(file.sourcePath, target);
        fs.unlinkSync(file.sourcePath);
      }
    } else {
      fs.writeFileSync(target, file.buffer ?? Buffer.alloc(0));
    }
    const staged: StagedFile = {
      id,
      originalName: file.originalName,
      mimetype: file.mimetype,
      size: file.size,
      diskName,
      status: 'STAGED',
    };
    batch.files.push(staged);
    return staged;
  }

  addInvalid(
    batch: StagedBatch,
    originalName: string,
    error: string,
  ): StagedFile {
    const staged: StagedFile = {
      id: randomUUID(),
      originalName,
      mimetype: '',
      size: 0,
      diskName: '',
      status: 'INVALID',
      error,
    };
    batch.files.push(staged);
    return staged;
  }

  save(batch: StagedBatch): void {
    fs.writeFileSync(this.manifestPath(batch.id), JSON.stringify(batch));
  }

  /** Load a live batch owned by this user. Anything else is "not found". */
  load(batchId: string, userId: string, now = new Date()): StagedBatch {
    const file = this.manifestPath(batchId);
    let batch: StagedBatch;
    try {
      batch = JSON.parse(fs.readFileSync(file, 'utf8')) as StagedBatch;
    } catch {
      throw new NotFoundException('Batch not found or expired');
    }
    if (batch.ownerUserId !== userId)
      throw new NotFoundException('Batch not found or expired');
    if (new Date(batch.expiresAt).getTime() <= now.getTime()) {
      this.deleteBatch(batch.id);
      throw new NotFoundException('Batch not found or expired');
    }
    return batch;
  }

  readFile(batch: StagedBatch, file: StagedFile): Buffer {
    if (!file.diskName || path.basename(file.diskName) !== file.diskName)
      throw new NotFoundException('Staged file missing');
    return fs.readFileSync(path.join(this.batchDir(batch.id), file.diskName));
  }

  /** Drop a file's bytes once it is filed or rejected. */
  discardFile(batch: StagedBatch, file: StagedFile): void {
    if (!file.diskName || path.basename(file.diskName) !== file.diskName)
      return;
    try {
      fs.unlinkSync(path.join(this.batchDir(batch.id), file.diskName));
    } catch {
      /* already gone */
    }
    file.diskName = '';
  }

  deleteBatch(batchId: string): void {
    try {
      fs.rmSync(this.batchDir(batchId), { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }

  /** Delete expired batches and stray incoming files. Returns batches removed. */
  cleanupExpired(now = new Date()): number {
    let removed = 0;
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(this.root);
    } catch {
      entries = [];
    }
    for (const name of entries) {
      if (!UUID_RE.test(name)) continue;
      let expired = true;
      try {
        const batch = JSON.parse(
          fs.readFileSync(path.join(this.root, name, 'manifest.json'), 'utf8'),
        ) as StagedBatch;
        expired = new Date(batch.expiresAt).getTime() <= now.getTime();
      } catch {
        // No readable manifest: fall back to folder age.
        try {
          const st = fs.statSync(path.join(this.root, name));
          expired = now.getTime() - st.mtimeMs > STAGING_TTL_MS;
        } catch {
          expired = true;
        }
      }
      if (expired) {
        this.deleteBatch(name);
        removed++;
      }
    }
    try {
      for (const name of fs.readdirSync(this.incomingDir)) {
        const p = path.join(this.incomingDir, name);
        const st = fs.statSync(p);
        if (now.getTime() - st.mtimeMs > 60 * 60 * 1000) fs.unlinkSync(p);
      }
    } catch {
      /* folder may not exist */
    }
    return removed;
  }

  @Cron(CronExpression.EVERY_HOUR, { timeZone: 'Asia/Kolkata' })
  sweep(): void {
    const removed = this.cleanupExpired();
    if (removed)
      this.logger.log(`Removed ${removed} expired smart-upload batch(es)`);
  }
}
