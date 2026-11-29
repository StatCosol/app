import { INestApplication, VersioningType } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request = require('supertest');
import { DeviceService } from './devices/device.service';
import { MobileAttendancePunchesController } from './mobile-attendance-punches.controller';
import { PunchContractorAdminService } from './punch/punch-contractor-admin.service';
import { PunchService } from './punch/punch.service';
import { createGlobalValidationPipe } from '../common/validators/global-validation-pipe';

describe('Contractor attendance export query validation', () => {
  let app: INestApplication;
  const service = new PunchContractorAdminService({} as never);
  const read = jest
    .spyOn(service, 'listContractorPunches')
    .mockResolvedValue([]);
  const path = '/v1/mobile-attendance/punches/contractor/export.xlsx';
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [MobileAttendancePunchesController],
      providers: [
        { provide: DeviceService, useValue: {} },
        {
          provide: PunchService,
          useValue: {
            exportContractorAttendance:
              service.exportContractorAttendance.bind(service),
          },
        },
      ],
    }).compile();
    app = module.createNestApplication();
    app.enableVersioning({ type: VersioningType.URI });
    app.useGlobalPipes(createGlobalValidationPipe());
    // Synthetic identity and empty read stub. No device, database or record mutation.
    app.use((req, _res, next) => {
      req.user = {
        clientId: 'test-client',
        roleCode: 'CLIENT',
        userType: 'BRANCH',
        branchIds: ['test-branch'],
      };
      next();
    });
    await app.init();
  });
  afterAll(async () => app.close());
  beforeEach(() => read.mockClear());

  it.each([
    'from',
    'to',
    'branchId',
    'contractorEmployeeId',
    'contractorUserId',
  ])(
    'rejects repeated %s query parameters before reading attendance',
    async (field) => {
      await request(app.getHttpServer())
        .get(`${path}?${field}=2026-11-01&${field}=2026-11-02`)
        .expect(400);
      expect(read).not.toHaveBeenCalled();
    },
  );
  it.each([
    '2026-02-30',
    '2026-13-01',
    'not-a-date',
    '2026-11-01bad',
    '0099-01-01',
    '2026-11-01T25:00:00Z',
  ])('rejects invalid date %s before reading attendance', async (from) => {
    await request(app.getHttpServer()).get(path).query({ from }).expect(400);
    expect(read).not.toHaveBeenCalled();
  });
  it('rejects a reversed date range', async () => {
    await request(app.getHttpServer())
      .get(path)
      .query({ from: '2026-11-02', to: '2026-11-01' })
      .expect(400);
    expect(read).not.toHaveBeenCalled();
  });
  it.each([
    { from: '2026-11-01', to: '2026-11-30' },
    { from: '2026-11-01T00:00:00.000Z', to: '2026-11-30T23:59:59.999Z' },
  ])(
    'preserves India-day filtering, branch scope and XLSX headers for %j',
    async (query) => {
      const response = await request(app.getHttpServer())
        .get(path)
        .query(query)
        .expect(200);
      expect(response.headers['content-type']).toContain('spreadsheetml.sheet');
      expect(response.headers['content-disposition']).toContain(
        '2026-11-01-to-2026-11-30.xlsx',
      );
      expect(read).toHaveBeenCalledWith(
        'test-client',
        expect.objectContaining({
          from: '2026-10-31T18:30:00.000Z',
          to: '2026-11-30T18:29:59.999Z',
        }),
        ['test-branch'],
      );
    },
  );
  it('keeps omitted dates optional', async () => {
    await request(app.getHttpServer()).get(path).expect(200);
    expect(read).toHaveBeenCalledWith(
      'test-client',
      expect.objectContaining({ from: undefined, to: undefined }),
      ['test-branch'],
    );
  });
  it.each(['branchId', 'contractorEmployeeId', 'contractorUserId'])(
    'rejects malformed %s identifiers before reading',
    async (field) => {
      await request(app.getHttpServer())
        .get(path)
        .query({ [field]: 'not-a-uuid' })
        .expect(400);
      expect(read).not.toHaveBeenCalled();
    },
  );
  it('retains valid scoped UUID filters', async () => {
    const id = '00000000-0000-4000-8000-000000000111';
    await request(app.getHttpServer())
      .get(path)
      .query({ branchId: id, contractorEmployeeId: id, contractorUserId: id })
      .expect(200);
    expect(read).toHaveBeenCalledWith(
      'test-client',
      expect.objectContaining({
        branchId: id,
        contractorEmployeeId: id,
        contractorUserId: id,
      }),
      ['test-branch'],
    );
  });
  it.each([
    'from',
    'to',
    'branchId',
    'contractorEmployeeId',
    'contractorUserId',
  ])('rejects object-valued %s at the service boundary', async (field) => {
    await expect(
      service.exportContractorAttendance('test-client', {
        [field]: { date: '2026-11-01' },
      } as never),
    ).rejects.toMatchObject({ status: 400 });
    expect(read).not.toHaveBeenCalled();
  });
});
