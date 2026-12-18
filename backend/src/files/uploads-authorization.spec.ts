import { ThrottlerModule, ThrottlerStorage } from '@nestjs/throttler';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import request from 'supertest';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { uploadsAuthorization } from './uploads-authorization';

describe('static upload authorization', () => {
  let server: NestExpressApplication;
  let storage: ThrottlerStorage;
  afterEach(async () => {
    await server?.close();
  });

  async function appFor(roleCode = 'CLIENT', denied = true, limit = 120) {
    const files = {
      assertCanDownload: jest.fn(async () => {
        if (denied) throw new ForbiddenException();
      }),
    };
    const strategy = {
      validate: jest.fn().mockResolvedValue({
        id: 'client-b-user',
        roleCode,
        clientId: 'client-b',
      }),
    };
    const jwt = {
      verify: jest
        .fn()
        .mockReturnValue({ sub: 'client-b-user', type: 'access' }),
    };
    // Resolve the limiter through the same Nest module and injection token as
    // the production bootstrap. Supertest uses an isolated in-process server.
    const module = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60000, limit }])],
    }).compile();
    server = module.createNestApplication<NestExpressApplication>();
    storage = server.get<ThrottlerStorage>(ThrottlerStorage);
    server.use(
      '/uploads',
      uploadsAuthorization(jwt as any, strategy as any, files as any, storage, {
        limit,
        ttl: 60000,
      }),
    );
    server.use('/uploads', (_req: Request, res: Response) =>
      res.send('file bytes'),
    );
    await server.init();
    return { app: server.getHttpServer(), files, strategy, jwt };
  }

  it.each([
    'invoices/a.pdf',
    'forms/a.pdf',
    'notices/a.pdf',
    'registrations/a.pdf',
    'returns/a.pdf',
    'compliance-docs/a.pdf',
  ])('does not bypass ownership for %s', async (p) => {
    const { app, files } = await appFor();
    await request(app)
      .get('/uploads/' + p)
      .set('Authorization', 'Bearer test')
      .expect(403);
    expect(files.assertCanDownload).toHaveBeenCalled();
  });
  it.each([
    'payroll-breakups/a.xlsx',
    'payroll-run-employees/a.xlsx',
    'temp/a.pdf',
    'face-photos/a.jpg',
    'audit-evidence/a.pdf',
  ])('does not expose scratch or biometric files: %s', async (p) => {
    await request((await appFor()).app)
      .get('/uploads/' + p)
      .set('Authorization', 'Bearer test')
      .expect(404);
  });
  it('shares the limit across paths and token renewal, but not between users', async () => {
    const { app, jwt, strategy, files } = await appFor('CLIENT', false, 1);
    await request(app)
      .get('/uploads/forms/a.pdf')
      .set('Authorization', 'Bearer first')
      .expect(200);
    await request(app)
      .get('/uploads/notices/b.pdf')
      .set('Authorization', 'Bearer renewed')
      .expect('Retry-After', /^[1-9][0-9]*$/)
      .expect(429);
    expect(strategy.validate).toHaveBeenCalledTimes(1);
    expect(files.assertCanDownload).toHaveBeenCalledTimes(1);
    jwt.verify.mockReturnValueOnce({ sub: 'other', type: 'access' });
    await request(app)
      .get('/uploads/forms/b.pdf')
      .set('Authorization', 'Bearer other')
      .expect(200);
    await request(app).get('/uploads/logos/logo.png').expect(200);
  });
  it('rejects non-access tokens before counting and fails closed on storage errors', async () => {
    const { app, jwt, strategy, files } = await appFor('CLIENT', false);
    const counter = jest.spyOn(storage, 'increment');
    jwt.verify.mockReturnValueOnce({ sub: 'other', type: 'refresh' });
    await request(app)
      .get('/uploads/forms/a.pdf')
      .set('Authorization', 'Bearer wrong')
      .expect(401);
    expect(counter).not.toHaveBeenCalled();
    counter.mockRejectedValueOnce(new Error('unavailable'));
    await request(app)
      .get('/uploads/forms/a.pdf')
      .set('Authorization', 'Bearer valid')
      .expect(503);
    expect(files.assertCanDownload).not.toHaveBeenCalled();
    expect(strategy.validate).not.toHaveBeenCalled();
  });
  it('allows an authorized document and rejects an unregistered document', async () => {
    const { app, files } = await appFor('CLIENT', false);
    await request(app)
      .get('/uploads/forms/a.pdf')
      .set('Authorization', 'Bearer test')
      .expect(200);
    files.assertCanDownload.mockRejectedValueOnce(new BadRequestException());
    await request(app)
      .get('/uploads/forms/missing.pdf')
      .set('Authorization', 'Bearer test')
      .expect(404);
  });
  it('rechecks active user status rather than trusting a signed token alone', async () => {
    const { app, strategy } = await appFor();
    strategy.validate.mockRejectedValueOnce(new Error('Inactive user'));
    await request(app)
      .get('/uploads/forms/a.pdf')
      .set('Authorization', 'Bearer test')
      .expect(401);
  });
  it('only serves public images without authentication', async () => {
    const { app } = await appFor();
    await request(app).get('/uploads/logos/a.png').expect(200);
    await request(app).get('/uploads/forms/a.pdf').expect(401);
    await request(app)
      .get('/uploads/logos/%2e%2e%2finvoices/a.pdf')
      .expect(404);
  });
});
