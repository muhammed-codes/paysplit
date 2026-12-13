import { decodeAvatar } from './avatar';
import { Inject, Injectable } from '@nestjs/common';
import type { KycIdentityInput, KycStatus } from '@paysplit/contracts';
import { AppError } from '../../common/errors';
import { decrypt, encrypt, idFingerprint } from '../../common/crypto';
import { ENV, Env } from '../../config/env';
import { AuditService } from '../../core/audit.service';
import { JOB, JobsService } from '../../core/jobs.service';
import { NotificationsService } from '../../core/notifications.service';
import { ProvidersService } from '../../core/providers.service';
import { TxService } from '../../core/tx.service';
import { KycCheck, User } from '../../entities';
import { In, MoreThan, Not } from 'typeorm';
import { ProviderError } from '../../providers/ports';

const SELFIE_CONFIDENCE = 70;
/** Identity lookups are paid provider calls: cap them per account per day. */
export const KYC_ATTEMPTS_PER_DAY = 5;
const norm = (s: string) => s.normalize('NFKD').replace(/[^a-z]/gi, '').toLowerCase();

/** The id record matches when both registered names appear among the names on the record (any order). */
export function namesMatch(user: { firstName: string; lastName: string }, record: { firstName: string; lastName: string }) {
  const onRecord = new Set([record.firstName, record.lastName].flatMap((n) => n.split(/\s+/)).map(norm).filter(Boolean));
  return onRecord.has(norm(user.firstName)) && onRecord.has(norm(user.lastName));
}

@Injectable()
export class KycService {
  constructor(
    private readonly tx: TxService,
    private readonly providers: ProvidersService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly jobs: JobsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  latest(userId: string) {
    return this.tx.manager.getRepository(KycCheck).findOne({ where: { userId }, order: { createdAt: 'DESC' } });
  }

  async status(user: User) {
    const check = await this.latest(user.id);
    const provider = this.providers.verificationFor(user);
    return {
      status: user.kycStatus,
      providerConfigured: provider.configured,
      step: !user.phoneNumber ? 'PROFILE' : user.kycStatus === 'APPROVED' ? 'DONE' : check?.status === 'IN_PROGRESS' ? 'LIVENESS' : 'IDENTITY',
      check: check && { idType: check.idType, idLast4: check.idLast4, status: check.status, reason: check.reason, updatedAt: check.updatedAt },
    };
  }

  private providerFail(err: unknown): never {
    if (err instanceof ProviderError) throw new AppError('KYC_PROVIDER', err.userMessage, err.retryable ? 503 : 422);
    throw err;
  }

  async submitIdentity(user: User, input: KycIdentityInput) {
    if (!user.phoneNumber) throw new AppError('PROFILE_INCOMPLETE', 'Add your country and phone number first.', 409);
    if (user.kycStatus === 'APPROVED') throw new AppError('ALREADY_VERIFIED', 'Your identity is already verified.', 409);
    if (user.kycStatus === 'REJECTED') throw new AppError('KYC_REJECTED', 'Your verification was declined. Contact support to review it.', 409);
    if (user.kycStatus === 'PENDING_REVIEW')
      throw new AppError('KYC_IN_REVIEW', 'Your verification is being reviewed. We will email you when it is done.', 409);
    const checks = this.tx.manager.getRepository(KycCheck);
    const recent = await checks.count({ where: { userId: user.id, createdAt: MoreThan(new Date(Date.now() - 86_400_000)) } });
    if (recent >= KYC_ATTEMPTS_PER_DAY)
      throw new AppError('KYC_TOO_MANY_ATTEMPTS', 'You have tried to verify too many times today. Please try again tomorrow.', 429);
    const provider = this.providers.verificationFor(user);
    // A sandbox test number is shared by every tester, so it gets no fingerprint and skips the one-ID rule.
    const sharedTestId = provider.isSharedTestId?.(input.idType, input.idNumber) ?? false;
    const idHash = sharedTestId ? null : idFingerprint(input.idType, input.idNumber, this.env.DATA_ENCRYPTION_KEY);
    if (idHash && (await checks.exist({ where: { idHash, userId: Not(user.id), status: In(['APPROVED', 'IN_PROGRESS', 'PENDING_REVIEW']) } })))
      throw new AppError('ID_ALREADY_USED', 'This ID is already linked to another PaySplit account. Contact support if this is your ID.', 409, {
        idNumber: 'Already linked to another account',
      });
    const record = await provider.lookupIdentity(input.idType, input.idNumber).catch((e) => this.providerFail(e));
    // The noop adapter deliberately returns no personal data. Treat it as a successful
    // local identity check; comparing its empty names would incorrectly reject every
    // local submission as a name mismatch. Production config refuses this adapter.
    const matched = provider.name === 'noop' || namesMatch(user, record);
    const status: KycStatus = matched ? 'IN_PROGRESS' : 'ACTION_REQUIRED';
    await this.tx.run(async (m) => {
      await m.getRepository(KycCheck).insert({
        userId: user.id,
        provider: provider.name,
        idType: input.idType,
        idLast4: input.idNumber.slice(-4),
        idNumberEnc: matched ? encrypt(input.idNumber, this.env.DATA_ENCRYPTION_KEY) : null,
        idHash,
        providerRef: record.providerRef,
        status,
        reason: matched ? null : 'The name on this ID does not match your account name.',
      });
      await m.getRepository(User).update({ id: user.id }, { kycStatus: status });
      await this.audit.log({ actorId: user.id, userId: user.id, action: 'kyc.identity_submitted', meta: { idType: input.idType, matched } }, m);
    });
    if (!matched)
      throw new AppError('NAME_MISMATCH', 'The name on this ID does not match your account name. Check the number. If your name is spelled differently on your ID, contact support from Settings.', 422, {
        idNumber: 'Name on this ID does not match',
      });
    return this.status({ ...user, kycStatus: status } as User);
  }

  async submitLiveness(user: User, selfieImage: string, avatarImage?: string) {
    const check = await this.latest(user.id);
    if (!check || check.status !== 'IN_PROGRESS' || !check.idNumberEnc)
      throw new AppError('IDENTITY_FIRST', 'Verify your BVN or NIN before the selfie step.', 409);
    const provider = this.providers.verificationFor(user);
    const idNumber = decrypt(check.idNumberEnc, this.env.DATA_ENCRYPTION_KEY);
    const result = await provider.verifySelfie(check.idType, idNumber, selfieImage).catch((e) => this.providerFail(e));
    let status: KycStatus;
    let reason: string | null = null;
    if (!result.live) {
      status = 'IN_PROGRESS';
      reason = 'We could not confirm a live selfie. Face the camera in good light and try again.';
    } else if (result.match && result.confidence >= SELFIE_CONFIDENCE) status = 'APPROVED';
    else {
      status = 'PENDING_REVIEW';
      reason = 'Your selfie needs a manual check. We will email you the result.';
    }
    await this.decide(user.id, status, reason, null, check.id);
    if (!result.live) throw new AppError('LIVENESS_FAILED', reason!, 422);
    // Only a live selfie becomes the profile photo; a broken thumbnail is skipped, never an error.
    const avatar = decodeAvatar(avatarImage);
    if (avatar) await this.tx.manager.getRepository(User).update({ id: user.id }, { avatarJpeg: avatar, avatarUpdatedAt: new Date() });
    return this.status({ ...user, kycStatus: status } as User);
  }

  /** Single place a KYC status changes; used by the selfie flow and the admin review. */
  async decide(userId: string, status: KycStatus, reason: string | null, decidedBy: string | null, checkId?: string) {
    await this.tx.run(async (m, after) => {
      const check = checkId ? await m.getRepository(KycCheck).findOneByOrFail({ id: checkId }) : await m.getRepository(KycCheck).findOne({ where: { userId }, order: { createdAt: 'DESC' } });
      const final = status === 'APPROVED' || status === 'REJECTED';
      if (check)
        await m.getRepository(KycCheck).update(
          { id: check.id },
          { status, reason, decidedBy, livenessPassedAt: status === 'APPROVED' ? new Date() : check.livenessPassedAt, idNumberEnc: final ? null : check.idNumberEnc },
        );
      await m.getRepository(User).update({ id: userId }, { kycStatus: status });
      await this.audit.log({ actorId: decidedBy ?? userId, userId, action: 'kyc.status_changed', meta: { status, by: decidedBy ? 'admin' : 'provider' } }, m);
      if (status !== 'IN_PROGRESS') {
        const copy: Record<string, [string, string]> = {
          APPROVED: ['Your identity is verified', 'You can now activate split rules. We are creating your salary account.'],
          REJECTED: ['We could not verify your identity', reason ?? 'Your verification was declined.'],
          PENDING_REVIEW: ['Your verification is being reviewed', reason ?? 'We will email you when it is done.'],
          ACTION_REQUIRED: ['Action needed on your verification', reason ?? 'Please check your details and try again.'],
        };
        const [title, body] = copy[status] ?? ['Verification update', reason ?? ''];
        await this.notifications.notify(m, after, { userId, kind: 'KYC_RESULT', title, body, link: '/kyc' });
      }
      if (status === 'APPROVED') after(() => this.jobs.enqueue(JOB.createCollectionAccount, { userId }, { jobId: `dva:${userId}` }));
    });
  }
}
