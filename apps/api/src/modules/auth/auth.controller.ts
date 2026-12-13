import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resendCodeSchema,
  resetPasswordSchema,
  setPasswordSchema,
  verifyEmailSchema,
} from '@paysplit/contracts';
import type { Response } from 'express';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod.pipe';
import type { User } from '../../entities';
import { SESSION_COOKIE } from './auth.guard';
import { AuthService, SessionMeta } from './auth.service';
import { AuthedRequest, CurrentUser, Public } from './decorators';

const meta = (req: AuthedRequest): SessionMeta => ({ ip: req.ip ?? null, userAgent: (req.headers['user-agent'] as string) ?? null });
const strict = { default: { limit: 5, ttl: 60_000 } };

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public() @Throttle(strict) @Post('register')
  register(@Body(new ZodPipe(registerSchema)) body: z.infer<typeof registerSchema>, @Req() req: AuthedRequest) {
    return this.auth.register(body, meta(req));
  }

  @Public() @Throttle(strict) @Post('verify-email')
  async verify(@Body(new ZodPipe(verifyEmailSchema)) body: z.infer<typeof verifyEmailSchema>, @Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    const s = await this.auth.verifyEmail(body.email, body.code, meta(req));
    res.cookie(SESSION_COOKIE, s.token, this.auth.cookieOptions(s.expiresAt));
    return { ok: true };
  }

  @Public() @Throttle(strict) @HttpCode(200) @Post('resend-code')
  async resend(@Body(new ZodPipe(resendCodeSchema)) body: z.infer<typeof resendCodeSchema>) {
    await this.auth.resendCode(body.email, 'VERIFY');
    return { ok: true };
  }

  @Public() @Throttle(strict) @HttpCode(200) @Post('login')
  async login(@Body(new ZodPipe(loginSchema)) body: z.infer<typeof loginSchema>, @Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    const s = await this.auth.login(body, meta(req));
    res.cookie(SESSION_COOKIE, s.token, this.auth.cookieOptions(s.expiresAt, body.remember));
    return { ok: true };
  }

  @Public() @HttpCode(200) @Post('logout')
  async logout(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(req.sessionId);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  }

  @Public() @Throttle(strict) @HttpCode(200) @Post('forgot-password')
  async forgot(@Body(new ZodPipe(forgotPasswordSchema)) body: z.infer<typeof forgotPasswordSchema>) {
    await this.auth.resendCode(body.email, 'RESET').catch(() => undefined);
    return { ok: true };
  }

  @Public() @Throttle(strict) @HttpCode(200) @Post('reset-password')
  async reset(@Body(new ZodPipe(resetPasswordSchema)) body: z.infer<typeof resetPasswordSchema>, @Req() req: AuthedRequest) {
    await this.auth.resetPassword(body.email, body.code, body.password, meta(req));
    return { ok: true };
  }

  @Throttle(strict) @HttpCode(200) @Post('set-password')
  async setPassword(@CurrentUser() user: User, @Body(new ZodPipe(setPasswordSchema)) body: z.infer<typeof setPasswordSchema>) {
    await this.auth.setPassword(user.id, body.password);
    return { ok: true };
  }

  @Throttle(strict) @HttpCode(200) @Post('change-password')
  async change(@CurrentUser() user: User, @Body(new ZodPipe(changePasswordSchema)) body: z.infer<typeof changePasswordSchema>, @Req() req: AuthedRequest) {
    await this.auth.changePassword(user, body.currentPassword, body.newPassword, req.sessionId);
    return { ok: true };
  }

  @Get('sessions') sessions(@CurrentUser() user: User, @Req() req: AuthedRequest) {
    return this.auth.listSessions(user.id, req.sessionId);
  }

  @Throttle(strict) @HttpCode(200) @Post('sessions/revoke-others') revokeOthers(@CurrentUser() user: User, @Req() req: AuthedRequest) {
    return this.auth.revokeOtherSessions(user.id, req.sessionId);
  }

  @Throttle(strict) @HttpCode(200) @Post('sessions/:id/revoke') async revoke(@CurrentUser() user: User, @Param('id', new ParseUUIDPipe()) sid: string) {
    await this.auth.revokeSession(user.id, sid);
    return { ok: true };
  }
}
