import { hash, verify } from '@node-rs/argon2';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { LoginInput, RegisterInput } from '@paysplit/contracts';
import { IsNull, MoreThan } from 'typeorm';
import { AppError } from '../../common/errors';
import { randomToken, safeEqualHex, sha256, sixDigitCode } from '../../common/crypto';
import { ENV, Env } from '../../config/env';
import { AuditService } from '../../core/audit.service';
import { NotificationsService } from '../../core/notifications.service';
import { TxService } from '../../core/tx.service';
import { EmailCode, Session, User } from '../../entities';

/** Unticked "Remember for 30 days": a browser-session cookie backed by a 1-day server session. */
const SESSION_DAYS = 1;
const REMEMBER_DAYS = 30;
const CODE_MINUTES = 15;
const MAX_CODE_ATTEMPTS = 5;
const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;
const ARGON = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };
/** Hash of a random password, compared against when the email is unknown so timing does not leak. */
let dummyHash: Promise<string> | undefined;

export interface SessionMeta {
  ip: string | null;
  userAgent: string | null;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly tx: TxService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  hashPassword(pw: string) {
    return hash(pw, ARGON);
  }

  async register(input: RegisterInput, meta: SessionMeta) {
    const existing = await this.tx.manager.getRepository(User).findOne({ where: { email: input.email } });
    if (existing) {
      // Unverified duplicate: resend the code instead of leaking whether the email exists.
      if (!existing.emailVerifiedAt) await this.sendCode(existing, 'VERIFY');
      return { email: input.email };
    }
    const user = await this.tx.run(async (m) => {
      // No password yet: it is set with POST /auth/set-password once the email code is confirmed.
      const u = await m.getRepository(User).save(
        m.getRepository(User).create({ email: input.email, firstName: input.firstName, lastName: input.lastName, passwordHash: null, country: 'NG' }),
      );
      await this.audit.log({ actorId: u.id, userId: u.id, action: 'auth.register', ip: meta.ip }, m);
      return u;
    });
    await this.sendCode(user, 'VERIFY');
    return { email: user.email };
  }

  async resendCode(email: string, purpose: 'VERIFY' | 'RESET') {
    const user = await this.tx.manager.getRepository(User).findOne({ where: { email } });
    if (!user) return;
    if (purpose === 'VERIFY' && user.emailVerifiedAt) return;
    // Public route: a "wait a minute" answer would only come back for real accounts and reveal them.
    // The earlier code is still valid, so a silent no-op loses nothing.
    await this.sendCode(user, purpose).catch((e: unknown) => {
      if (e instanceof AppError && e.code === 'CODE_RECENTLY_SENT') return;
      throw e;
    });
  }

  private async sendCode(user: User, purpose: 'VERIFY' | 'RESET') {
    // Resend limit: one code per minute per purpose.
    const recent = await this.tx.manager.getRepository(EmailCode).findOne({
      where: { userId: user.id, purpose, createdAt: MoreThan(new Date(Date.now() - 60_000)) },
    });
    if (recent) throw new AppError('CODE_RECENTLY_SENT', 'We just sent a code. Please wait a minute before asking for another.', HttpStatus.TOO_MANY_REQUESTS);
    const code = sixDigitCode();
    await this.tx.run(async (m) => {
      await m.getRepository(EmailCode).update({ userId: user.id, purpose, usedAt: IsNull() }, { usedAt: new Date() });
      await m.getRepository(EmailCode).insert({ userId: user.id, purpose, codeHash: sha256(code), expiresAt: new Date(Date.now() + CODE_MINUTES * 60_000) });
    });
    const verify = purpose === 'VERIFY';
    await this.notifications.sendDirect(user.email, verify ? 'Verify your PaySplit email' : 'Reset your PaySplit password', {
      title: verify ? 'Confirm your email' : 'Reset your password',
      paragraphs: [
        `Hi ${user.firstName},`,
        verify ? 'Enter this code in PaySplit to confirm your email address.' : 'Enter this code in PaySplit to choose a new password.',
        `It expires in ${CODE_MINUTES} minutes. If you did not ask for it, you can ignore this email.`,
      ],
      code,
    });
  }

  /** Redeems a one-use code under a row lock so two parallel submits cannot both succeed. */
  private async redeemCode(userId: string, purpose: 'VERIFY' | 'RESET', code: string) {
    return this.tx.run(async (m) => {
      const row = await m
        .getRepository(EmailCode)
        .createQueryBuilder('c')
        .setLock('pessimistic_write')
        .where('c.user_id = :userId AND c.purpose = :purpose AND c.used_at IS NULL', { userId, purpose })
        .orderBy('c.created_at', 'DESC')
        .getOne();
      if (!row || row.expiresAt < new Date()) throw new AppError('CODE_EXPIRED', 'This code has expired. Ask for a new one.', 400, { code: 'This code has expired' });
      if (row.attempts >= MAX_CODE_ATTEMPTS) throw new AppError('CODE_LOCKED', 'Too many wrong attempts. Ask for a new code.', 400, { code: 'Too many attempts' });
      if (!safeEqualHex(row.codeHash, sha256(code))) {
        await m.getRepository(EmailCode).increment({ id: row.id }, 'attempts', 1);
        throw new AppError('CODE_INVALID', 'That code is not right. Check the email and try again.', 400, { code: 'That code is not right' });
      }
      await m.getRepository(EmailCode).update({ id: row.id }, { usedAt: new Date() });
    });
  }

  async verifyEmail(email: string, code: string, meta: SessionMeta) {
    const user = await this.tx.manager.getRepository(User).findOne({ where: { email } });
    if (!user) throw new AppError('CODE_INVALID', 'That code is not right. Check the email and try again.', 400, { code: 'That code is not right' });
    if (user.emailVerifiedAt) throw new AppError('ALREADY_VERIFIED', 'This email is already confirmed. Please sign in.', 409);
    await this.redeemCode(user.id, 'VERIFY', code);
    await this.tx.run(async (m, after) => {
      await m.getRepository(User).update({ id: user.id }, { emailVerifiedAt: new Date() });
      await this.audit.log({ actorId: user.id, userId: user.id, action: 'auth.email_verified', ip: meta.ip }, m);
      await this.notifications.notify(m, after, {
        userId: user.id,
        kind: 'WELCOME',
        title: 'Welcome to PaySplit',
        body: 'Your email is confirmed. Finish your profile and identity check to get your salary account.',
        link: '/kyc',
        dedupeKey: `welcome:${user.id}`,
      });
    });
    return this.createSession(user.id, meta);
  }

  async login(input: LoginInput, meta: SessionMeta) {
    const invalid = new AppError('INVALID_CREDENTIALS', 'Email or password is not right.', 401);
    const user = await this.tx.manager.getRepository(User).findOne({ where: { email: input.email } });
    if (!user || !user.passwordHash) {
      dummyHash ??= this.hashPassword(randomToken());
      await verify(await dummyHash, input.password).catch(() => false);
      throw invalid;
    }
    const ok = await verify(user.passwordHash, input.password).catch(() => false);
    const locked = Boolean(user.lockedUntil && user.lockedUntil > new Date());
    // A wrong password on a locked account gets the same answer as an unknown email, and is not counted,
    // so lock and disabled states are only revealed to someone who already knows the password.
    if (!ok && locked) throw invalid;
    if (ok && locked) throw new AppError('ACCOUNT_LOCKED', 'Too many wrong passwords. Try again in 15 minutes or reset your password.', 423);
    if (ok && user.disabledAt) throw new AppError('ACCOUNT_DISABLED', 'This account is disabled. Contact support.', 403);
    if (!ok) {
      await this.tx.run(async (m) => {
        // Lock the row so parallel guesses are all counted.
        const u = await m.getRepository(User).createQueryBuilder('u').setLock('pessimistic_write').where('u.id = :id', { id: user.id }).getOneOrFail();
        const failed = u.failedLogins + 1;
        await m.getRepository(User).update(
          { id: u.id },
          { failedLogins: failed >= MAX_FAILED_LOGINS ? 0 : failed, lockedUntil: failed >= MAX_FAILED_LOGINS ? new Date(Date.now() + LOCK_MINUTES * 60_000) : u.lockedUntil },
        );
        await this.audit.log({ actorId: null, userId: u.id, action: 'auth.login_failed', ip: meta.ip }, m);
      });
      throw invalid;
    }
    if (!user.emailVerifiedAt) {
      await this.sendCode(user, 'VERIFY').catch(() => undefined);
      throw new AppError('EMAIL_NOT_VERIFIED', 'Please confirm your email first. We sent you a new code.', 403);
    }
    await this.tx.manager.getRepository(User).update({ id: user.id }, { failedLogins: 0, lockedUntil: null });
    const session = await this.createSession(user.id, meta, input.remember);
    await this.tx.run(async (m, after) => {
      await this.audit.log({ actorId: user.id, userId: user.id, action: 'auth.login', ip: meta.ip }, m);
      await this.notifications.notify(m, after, {
          userId: user.id,
          kind: 'NEW_LOGIN',
          title: 'New sign-in to your account',
          body: `We noticed a sign-in from ${meta.userAgent ? describeAgent(meta.userAgent) : 'a new device'}. If this was not you, reset your password now.`,
          link: '/settings',
        });
    });
    return session;
  }

  async createSession(userId: string, meta: SessionMeta, remember = false) {
    const token = randomToken();
    const expiresAt = new Date(Date.now() + (remember ? REMEMBER_DAYS : SESSION_DAYS) * 86_400_000);
    await this.tx.manager.getRepository(Session).insert({ userId, tokenHash: sha256(token), expiresAt, ip: meta.ip, userAgent: meta.userAgent?.slice(0, 300) ?? null });
    return { token, expiresAt };
  }

  async logout(sessionId: string | undefined) {
    if (sessionId) await this.tx.manager.getRepository(Session).update({ id: sessionId }, { revokedAt: new Date() });
  }

  async resetPassword(email: string, code: string, password: string, meta: SessionMeta) {
    const user = await this.tx.manager.getRepository(User).findOne({ where: { email } });
    if (!user) throw new AppError('CODE_INVALID', 'That code is not right.', 400, { code: 'That code is not right' });
    await this.redeemCode(user.id, 'RESET', code);
    const passwordHash = await this.hashPassword(password);
    await this.tx.run(async (m) => {
      await m.getRepository(User).update({ id: user.id }, { passwordHash, failedLogins: 0, lockedUntil: null, emailVerifiedAt: user.emailVerifiedAt ?? new Date() });
      await m.getRepository(Session).update({ userId: user.id, revokedAt: IsNull() }, { revokedAt: new Date() });
      await this.audit.log({ actorId: user.id, userId: user.id, action: 'auth.password_reset', ip: meta.ip }, m);
    });
  }

  /** First password for a verified account that has none. Row lock so two submits cannot both win. */
  async setPassword(userId: string, password: string) {
    const passwordHash = await this.hashPassword(password);
    await this.tx.run(async (m) => {
      const u = await m.getRepository(User).findOne({ where: { id: userId }, lock: { mode: 'pessimistic_write' } });
      if (!u) throw new AppError('NOT_ALLOWED', 'This account cannot set a password.', 403);
      if (u.passwordHash) throw new AppError('PASSWORD_ALREADY_SET', 'Your password is already set. Use Change password in Settings.', 409);
      await m.getRepository(User).update({ id: u.id }, { passwordHash });
      await this.audit.log({ actorId: u.id, userId: u.id, action: 'auth.password_set' }, m);
    });
  }

  async changePassword(user: User, current: string, next: string, keepSessionId: string | undefined) {
    if (!user.passwordHash || !(await verify(user.passwordHash, current).catch(() => false)))
      throw new AppError('INVALID_CREDENTIALS', 'Your current password is not right.', 400, { currentPassword: 'Current password is not right' });
    const passwordHash = await this.hashPassword(next);
    await this.tx.run(async (m) => {
      await m.getRepository(User).update({ id: user.id }, { passwordHash });
      // A reset code sent before the change must not work after it.
      await m.getRepository(EmailCode).update({ userId: user.id, purpose: 'RESET', usedAt: IsNull() }, { usedAt: new Date() });
      await m
        .createQueryBuilder()
        .update(Session)
        .set({ revokedAt: new Date() })
        .where('user_id = :uid AND revoked_at IS NULL AND id <> :keep', { uid: user.id, keep: keepSessionId ?? '00000000-0000-0000-0000-000000000000' })
        .execute();
      await this.audit.log({ actorId: user.id, userId: user.id, action: 'auth.password_changed' }, m);
    });
  }

  /** `persist: false` leaves out `expires`, so the browser drops the cookie when it closes. */
  cookieOptions(expires: Date, persist = true) {
    const secure = this.env.APP_ENV !== 'local' && this.env.APP_ENV !== 'test';
    return { httpOnly: true, secure, sameSite: 'lax' as const, path: '/', ...(persist ? { expires } : {}), domain: this.env.COOKIE_DOMAIN || undefined };
  }

  /** Signed-in devices for the device list. Only this user's live sessions; never returns token hashes. */
  async listSessions(userId: string, currentId?: string) {
    const rows = await this.tx.manager.getRepository(Session).find({
      where: { userId, revokedAt: IsNull(), expiresAt: MoreThan(new Date()) },
      order: { createdAt: 'DESC' },
      take: 20,
    });
    return rows.map((r) => ({ id: r.id, device: describeAgent(r.userAgent), signedInAt: r.createdAt, current: r.id === currentId }));
  }

  /** Signs out one device. Another user's session id is treated as not found. */
  async revokeSession(userId: string, sessionId: string) {
    const res = await this.tx.manager.getRepository(Session).update({ id: sessionId, userId, revokedAt: IsNull() }, { revokedAt: new Date() });
    if (!res.affected) throw new AppError('NOT_FOUND', 'That device is already signed out.', HttpStatus.NOT_FOUND);
    await this.audit.log({ actorId: userId, userId, action: 'auth.session_revoked', entity: 'session', entityId: sessionId });
  }

  /** Signs out every device except the one making the request. */
  async revokeOtherSessions(userId: string, keepId?: string) {
    const q = this.tx.manager.createQueryBuilder().update(Session).set({ revokedAt: new Date() }).where('user_id = :userId AND revoked_at IS NULL', { userId });
    if (keepId) q.andWhere('id <> :keepId', { keepId });
    const res = await q.execute();
    await this.audit.log({ actorId: userId, userId, action: 'auth.sessions_revoked', meta: { count: res.affected ?? 0 } });
    return { signedOut: res.affected ?? 0 };
  }
}

/** Plain-words device name from a user agent, e.g. "Chrome on Android". No fingerprinting beyond what the list needs. */
export function describeAgent(ua: string | null): string {
  if (!ua) return 'Unknown device';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Unknown system';
  const br = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return `${br} on ${os}`;
}
