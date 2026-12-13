import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Role } from '@paysplit/contracts';
import type { Request } from 'express';
import type { User } from '../../entities';

export const IS_PUBLIC = 'isPublic';
export const ROLES = 'roles';
export const SKIP_CSRF = 'skipCsrf';

/** No session required. */
export const Public = () => SetMetadata(IS_PUBLIC, true);
export const Roles = (...roles: Role[]) => SetMetadata(ROLES, roles);
/** Server-to-server routes (webhooks) that cannot send the CSRF header. */
export const SkipCsrf = () => SetMetadata(SKIP_CSRF, true);

export interface AuthedRequest extends Request {
  user?: User;
  sessionId?: string;
  rawBody?: Buffer;
}

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<AuthedRequest>().user!);
export const ClientIp = createParamDecorator((_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<AuthedRequest>().ip ?? null);
