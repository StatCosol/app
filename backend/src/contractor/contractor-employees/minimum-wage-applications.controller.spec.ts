import {
  INestApplication,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request = require('supertest');
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { AccessScopeService } from '../../access/access-scope.service';
import { MinimumWageApplicationsController } from './minimum-wage-applications.controller';
import { MinimumWageApplicationsService } from './minimum-wage-applications.service';

describe('Published wage application HTTP permissions', () => {
  let app: INestApplication;
  const id = '30d89168-3842-4e75-ad5b-b7af40ec9912';
  const svc = {
    publish: jest.fn(async () => ({ id })),
    publications: jest.fn(async () => []),
    apply: jest.fn(async () => ({ id })),
    history: jest.fn(async () => []),
  };
  const access = {
    listAllowedClients: jest.fn(async () => []),
    listAllowedBranches: jest.fn(async () => []),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [MinimumWageApplicationsController],
      providers: [
        { provide: MinimumWageApplicationsService, useValue: svc },
        { provide: AccessScopeService, useValue: access },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication();
    app.enableVersioning({ type: VersioningType.URI });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.use((req, _res, next) => {
      req.user = { id, roleCode: req.headers['x-test-role'] };
      next();
    });
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => jest.clearAllMocks());
  const body = {
    clientId: id,
    branchId: id,
    publicationId: id,
    effectiveFrom: '2030-01-01',
    reason: 'TEST ONLY applicability',
  };
  it.each([
    'CRM',
    'CLIENT',
    'CONTRACTOR',
    'AUDITOR',
    'CCO',
    'PAYROLL',
    'UNKNOWN',
  ])('%s cannot publish', async (role) => {
    await request(app.getHttpServer())
      .post('/v1/minimum-wage-applications/publish/' + id)
      .set('x-test-role', role)
      .send({})
      .expect(403);
    expect(svc.publish).not.toHaveBeenCalled();
  });
  it('Admin can publish and CRM can submit a scoped application', async () => {
    await request(app.getHttpServer())
      .post('/v1/minimum-wage-applications/publish/' + id)
      .set('x-test-role', 'ADMIN')
      .send({})
      .expect(201);
    await request(app.getHttpServer())
      .post('/v1/minimum-wage-applications')
      .set('x-test-role', 'CRM')
      .send(body)
      .expect(201);
    expect(svc.apply).toHaveBeenCalledWith(
      expect.objectContaining({ roleCode: 'CRM' }),
      body,
    );
  });
  it.each(['CLIENT', 'CONTRACTOR', 'AUDITOR', 'CCO', 'PAYROLL', 'UNKNOWN'])(
    '%s cannot apply',
    async (role) => {
      await request(app.getHttpServer())
        .post('/v1/minimum-wage-applications')
        .set('x-test-role', role)
        .send(body)
        .expect(403);
      expect(svc.apply).not.toHaveBeenCalled();
    },
  );
  it.each([
    { ...body, clientId: 'bad' },
    { ...body, branchId: 'bad' },
    { ...body, monthlyWage: 1 },
    { ...body, publicationId: '' },
    { ...body, effectiveFrom: 'yesterday' },
  ])('rejects invalid scope or caller-supplied amounts', async (payload) => {
    await request(app.getHttpServer())
      .post('/v1/minimum-wage-applications')
      .set('x-test-role', 'CRM')
      .send(payload)
      .expect(400);
    expect(svc.apply).not.toHaveBeenCalled();
  });
});
