import { mkdtemp, mkdir, readFile, rm, writeFile } from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { carryForwardAuditDocuments } from './audit-document-carry-forward';

describe('Documents carried to the next audit', () => {
  let root: string;
  let cwd: jest.SpyInstance;
  const corrected = {
    resubmission_id: 'resubmission',
    document_id: 'doc',
    file_path: 'C:\\app\\uploads\\audit-nc\\fixed.pdf',
    file_name: 'fixed.pdf',
    mime_type: 'application/pdf',
    file_size: '9',
    resubmitted_by: 'contractor',
  };
  const run = async (corrections: any[]) => {
    const query = jest.fn(async (sql: string, _params?: any[]) => {
      if (sql.includes('FROM audits a')) return [{ id: 'previous' }];
      if (sql.includes('FROM audit_resubmissions')) return corrections;
      return [];
    });
    await carryForwardAuditDocuments(
      { query },
      { id: 'next', clientId: 'client', contractorUserId: 'contractor' },
    );
    const insert = query.mock.calls.find(([sql]) =>
      sql.startsWith('INSERT INTO contractor_documents'),
    )!;
    const read = query.mock.calls.find(([sql]) =>
      sql.includes('FROM audit_resubmissions'),
    );
    return { insert, read, carried: JSON.parse(insert[1]![6] || '[]') };
  };

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'carry-'));
    await mkdir(path.join(root, 'uploads', 'audit-nc'), { recursive: true });
    cwd = jest.spyOn(process, 'cwd').mockReturnValue(root);
  });
  afterEach(async () => {
    cwd.mockRestore();
    await rm(root, { recursive: true, force: true });
  });

  it('carries the corrected file the auditor last decided on, as its own copy', async () => {
    await writeFile(
      path.join(root, 'uploads', 'audit-nc', 'fixed.pdf'),
      'corrected',
    );
    const h = await run([{ ...corrected }]);
    expect(h.carried).toEqual([
      expect.objectContaining({
        document_id: 'doc',
        file_name: 'fixed.pdf',
        resubmitted_by: 'contractor',
        file_path: 'contractor-documents/next-resubmission.pdf',
      }),
    ]);
    expect(
      await readFile(
        path.join(root, 'uploads', h.carried[0].file_path),
        'utf8',
      ),
    ).toBe('corrected');
    expect(h.insert[0]).toContain('COALESCE(c.file_path,d.file_path)');
    expect(h.read![1]).toEqual(['previous', 'contractor']);
    // Only a reviewed correction, and not one the contractor replaced since.
    expect(h.read![0]).toContain('r.reviewed_at IS NOT NULL');
    expect(h.read![0]).toContain('EVIDENCE_RESUBMITTED');
  });

  it('still names the corrected file, never the rejected one, when it cannot be copied', async () => {
    const h = await run([{ ...corrected }]);
    expect(h.carried[0].file_path).toBe(corrected.file_path);
  });

  it('leaves documents without a correction as they were', async () => {
    const h = await run([]);
    expect(h.carried).toEqual([]);
  });
});
