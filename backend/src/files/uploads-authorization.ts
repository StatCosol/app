import type { ThrottlerStorage } from '@nestjs/throttler';
import { requestLimits } from '../common/guards/request-limits';
import type { RequestHandler } from 'express';
import { JwtService } from '@nestjs/jwt';
import { JwtStrategy } from '../auth/jwt.strategy';
import { FilesService } from './files.service';

/** Static files must use the same current user and ownership checks as APIs. */
export function uploadsAuthorization(
  jwt: JwtService,
  strategy: JwtStrategy,
  files: FilesService,
  storage: ThrottlerStorage,
  { ttl, limit } = requestLimits(),
): RequestHandler {
  return async (req, res, next) => {
    let relative: string;
    try {
      relative = decodeURIComponent(req.path)
        .replace(/\\/g, '/')
        .replace(/^\/+/, '');
      if (
        relative.split('/').some((p) => p === '..' || p === '.') ||
        relative.includes('\0')
      ) {
        res.status(404).json({ message: 'Not found' });
        return;
      }
    } catch {
      res.status(404).json({ message: 'Not found' });
      return;
    }
    if (/^(logos|news)\//.test(relative)) return next();
    // Biometric photos have dedicated scoped endpoints, never static delivery.
    if (
      /^(face-photos|temp|payroll-breakups|payroll-run-employees|audit-evidence)\//.test(
        relative,
      )
    ) {
      res.status(404).json({ message: 'Not found' });
      return;
    }
    // Express static middleware runs outside the Nest controller guards.
    // Reject invalid tokens before allocating a bucket or querying the database.
    let payload: Parameters<JwtStrategy['validate']>[0];
    try {
      const header = req.headers.authorization ?? '';
      if (!header.startsWith('Bearer ')) throw new Error('Missing token');
      payload = jwt.verify(header.slice(7));
      if (payload?.type !== 'access' || !payload.sub)
        throw new Error('Invalid token');
    } catch {
      res.status(401).json({ message: 'Authentication required' });
      return;
    }
    try {
      // Separate the download budget from API calls and other users, even
      // behind one proxy. All paths and refreshed tokens share this budget.
      const key = 'protected-uploads:' + payload.sub;
      const result = await storage.increment(key, ttl, limit, ttl, key);
      if (result.isBlocked) {
        res.setHeader(
          'Retry-After',
          String(Math.max(1, result.timeToBlockExpire)),
        );
        res
          .status(429)
          .json({ message: 'Too many downloads. Please try again later.' });
        return;
      }
    } catch {
      res.status(503).json({ message: 'File access temporarily unavailable' });
      return;
    }
    let user: Awaited<ReturnType<JwtStrategy['validate']>>;
    try {
      user = await strategy.validate(payload);
    } catch {
      res.status(401).json({ message: 'Authentication required' });
      return;
    }
    try {
      await files.assertCanDownload(user, relative);
      next();
    } catch (err) {
      const status = (err as { status?: number })?.status === 400 ? 404 : 403;
      res
        .status(status)
        .json({ message: status === 404 ? 'Not found' : 'File access denied' });
    }
  };
}
