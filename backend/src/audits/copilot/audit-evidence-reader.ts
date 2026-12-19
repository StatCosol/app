import { promises as fs } from 'fs';
import { createHash } from 'crypto';
import { resolveStoredUploadPath } from '../../common/stored-upload-path';
import {
  readDocumentContent,
  MAX_FILE_BYTES,
} from '../../ai/document-reading/document-content';

export type ReadAuditEvidence = {
  hash?: string;
  text?: string;
  images?: string[];
  limitation: string;
};

export async function auditEvidenceHash(
  storedPath: string,
): Promise<string | null> {
  try {
    const path = resolveStoredUploadPath(storedPath);
    if ((await fs.stat(path)).size > MAX_FILE_BYTES) return null;
    return createHash('sha256')
      .update(await fs.readFile(path))
      .digest('hex');
  } catch {
    return null;
  }
}

/** Call only with a path from an authorized audit document/evidence lookup. */
export async function readAuditEvidence(
  storedPath: string,
): Promise<ReadAuditEvidence> {
  try {
    const path = resolveStoredUploadPath(storedPath);
    if ((await fs.stat(path)).size > MAX_FILE_BYTES)
      return {
        limitation: 'File exceeds the AI reading limit. Review manually.',
      };
    const buffer = await fs.readFile(path);
    const content = await readDocumentContent(buffer);
    const hash = createHash('sha256').update(buffer).digest('hex');
    if (content.mode === 'NONE') return { limitation: content.reason };
    if (content.mode === 'VISION')
      return {
        hash,
        images: content.images,
        limitation: 'Image interpretation requires auditor verification.',
      };
    return {
      hash,
      text: content.text,
      limitation: content.partial
        ? `Only part of the file was read: ${content.partial}. Check the original file.`
        : 'Limited text/OCR extract. Check all pages and tables in the original file.',
    };
  } catch {
    return {
      limitation:
        'Evidence could not be read. No compliance conclusion can be drawn from this file.',
    };
  }
}
