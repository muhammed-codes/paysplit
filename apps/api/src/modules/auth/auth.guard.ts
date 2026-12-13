import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Role } from '@paysplit/contracts';
import { IsNull, MoreThan } from 'typeorm';
import { AppError, forbidden } from '../../common/errors';
import { sha256 } from '../../common/crypto';
import { TxService } from '../../core/tx.service';
import { Session, User } from '../../entities';
import { AuthedRequest, IS_PUBLIC, ROLES, SKIP_CSRF } from './decorators';

export const SESSION_COOKIE = 'ps_session';
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Global guard: default deny. Checks the session row on every request (so revoking or disabling works at
 * once), enforces roles, and requires a custom header on mutations so a cross-site form cannot post.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tx: TxService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const targets = [ctx.getHandler(), ctx.getClass()];
    const skipCsrf = this.reflector.getAllAndOverride<boolean>(SKIP_CSRF, targets);
    if (MUTATING.has(req.method) && !skipCsrf && req.headers['x-requested-with'] !== 'paysplit') {
      throw forbidden('CSRF', 'Request blocked. Please refresh the page and try again.');
    }

    const token: string | undefined = req.cookies?.[SESSION_COOKIE];
    if (token) {
      const session = await this.tx.manager.getRepository(Session).findOne({
        where: { tokenHash: sha256(token), revokedAt: IsNull(), expiresAt: MoreThan(new Date()) },
      });
      if (session) {
        const user = await this.tx.manager.getRepository(User).findOne({ where: { id: session.userId } });
        if (user && !user.disabledAt) {
          req.user = user;
          req.sessionId = session.id;
        }
      }
    }

    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    if (!req.user) throw new AppError('UNAUTHENTICATED', 'Please sign in to continue.', 401);
    const roles = this.reflector.getAllAndOverride<Role[]>(ROLES, targets);
    // Admin routes return 404 to non-admins so their existence is not advertised.
    if (roles?.length && !roles.includes(req.user.role)) throw new AppError('NOT_FOUND', 'Not found', 404);
    if (!roles?.includes('ADMIN') && req.user.role === 'ADMIN' && !/^\/(auth|me$)/.test(req.path))
      throw forbidden('ADMIN_ACCOUNT', 'Admin accounts use the admin dashboard.');
    return true;
  }
}
