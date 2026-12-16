import { ConflictException, ForbiddenException } from '@nestjs/common';
import { AuditReportQaController } from './audit-report-qa.controller';
import * as qa from './audit-report-qa';
import * as issued from './issued-report';

describe('CCO full report preview', () => {
  const user: any = { userId: 'cco-1', roleCode: 'CCO' };
  let output: { generateReportVersion: jest.Mock };
  let res: any;
  let controller: AuditReportQaController;

  beforeEach(() => {
    output = {
      generateReportVersion: jest.fn(async () => ({
        version: 2,
        pdfBuffer: Buffer.from('current'),
      })),
    };
    res = { setHeader: jest.fn(), send: jest.fn() };
    controller = new (AuditReportQaController as any)(
      {},
      { getCcoClientIds: jest.fn(async () => ['client-1']) },
      {},
      output,
    );
    jest
      .spyOn(issued, 'readIssuedReport')
      .mockResolvedValue(Buffer.from('issued'));
  });
  afterEach(() => jest.restoreAllMocks());
  const detail = (value: any) =>
    jest.spyOn(qa, 'reportQaDetail').mockResolvedValue(value);

  it('renders the approved revision the CCO is judging', async () => {
    detail({ status: 'APPROVED', auditId: 'audit-1', versionNo: 2 });
    await controller.preview(user, 'report-1', res);
    expect(output.generateReportVersion).toHaveBeenCalledWith('audit-1');
    expect(res.send).toHaveBeenCalledWith(Buffer.from('current'));
  });

  it('refuses when a newer revision has replaced it', async () => {
    detail({ status: 'APPROVED', auditId: 'audit-1', versionNo: 1 });
    await expect(
      controller.preview(user, 'report-1', res),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(res.send).not.toHaveBeenCalled();
  });

  it('serves the issued copy, not a draft correction, once published', async () => {
    detail({ status: 'PUBLISHED', auditId: 'audit-1', versionNo: 1 });
    await controller.preview(user, 'report-1', res);
    expect(issued.readIssuedReport).toHaveBeenCalledWith({}, 'report-1');
    expect(output.generateReportVersion).not.toHaveBeenCalled();
    expect(res.send).toHaveBeenCalledWith(Buffer.from('issued'));
  });

  it('keeps the same access rule as reading the text', async () => {
    jest
      .spyOn(qa, 'reportQaDetail')
      .mockRejectedValue(new ForbiddenException('Client not in CCO scope'));
    await expect(
      controller.preview(user, 'report-1', res),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(res.send).not.toHaveBeenCalled();
  });
});
