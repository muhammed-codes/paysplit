import { Body, Controller, Get, HttpCode, NotFoundException, Patch, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { kycIdentitySchema, kycLivenessSchema, nextSalaryDate, profileSchema } from '@paysplit/contracts';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod.pipe';
import { TxService } from '../../core/tx.service';
import { SplitRule, User, Wallet, Beneficiary } from '../../entities';
import { CurrentUser } from '../auth/decorators';
import { AccountService } from './account.service';
import { KycService } from './kyc.service';
import { IsNull } from 'typeorm';

@ApiTags('profile')
@Controller()
export class OnboardingController {
  constructor(
    private readonly tx: TxService,
    private readonly kyc: KycService,
    private readonly accounts: AccountService,
  ) {}

  @Get('me')
  async me(@CurrentUser() user: User) {
    const [account, wallets, beneficiaries, activeRules] = await Promise.all([
      this.accounts.get(user.id),
      this.tx.manager.getRepository(Wallet).count({ where: { userId: user.id, archivedAt: IsNull() } }),
      this.tx.manager.getRepository(Beneficiary).count({ where: { userId: user.id, archivedAt: IsNull() } }),
      this.tx.manager.getRepository(SplitRule).count({ where: { userId: user.id, status: 'ACTIVE', deletedAt: IsNull() } }),
    ]);
    // Checklist is computed from records, never stored, so it cannot drift.
    const checklist = [
      { key: 'signup', label: 'Sign up', done: true },
      { key: 'profile', label: 'Add country and phone', done: Boolean(user.phoneNumber) },
      { key: 'kyc', label: 'Verify your identity', done: user.kycStatus === 'APPROVED' },
      { key: 'salaryDay', label: 'Set your expected salary day', done: Boolean(user.expectedSalaryDay) },
      { key: 'destination', label: 'Add a wallet or beneficiary', done: wallets + beneficiaries > 0 },
      { key: 'rule', label: 'Activate your first split rule', done: activeRules > 0 },
    ];
    return {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      role: user.role,
      hasPassword: Boolean(user.passwordHash),
      memberSince: user.createdAt,
      // Versioned so the browser refetches the photo only after it changes.
      avatarUrl: user.avatarUpdatedAt ? `/api/me/avatar?v=${user.avatarUpdatedAt.getTime()}` : null,
      country: user.country,
      phoneNumber: user.phoneNumber,
      expectedSalaryDay: user.expectedSalaryDay,
      employerName: user.employerName,
      monthlySalaryKobo: user.monthlySalaryKobo,
      nextSalaryDate: user.expectedSalaryDay ? nextSalaryDate(user.expectedSalaryDay).toISOString() : null,
      emailNotifications: user.emailNotifications,
      kycStatus: user.kycStatus,
      collectionAccount: account && {
        status: account.status,
        accountNumber: account.accountNumber,
        accountName: account.accountName,
        bankName: account.bankName,
        failureReason: account.failureReason,
      },
      checklist,
    };
  }

  @Patch('me/profile')
  async profile(@CurrentUser() user: User, @Body(new ZodPipe(profileSchema)) body: z.infer<typeof profileSchema>) {
    await this.tx.manager.getRepository(User).update({ id: user.id }, body);
    return this.me({ ...user, ...body } as User);
  }

  /** The caller's own profile photo. Private: never shared caches, and only ever the signed-in user's own row. */
  @Get('me/avatar')
  async avatar(@CurrentUser() user: User, @Res() res: Response) {
    const row = await this.tx.manager.getRepository(User).createQueryBuilder('u').addSelect('u.avatarJpeg').where('u.id = :id', { id: user.id }).getOne();
    if (!row?.avatarJpeg) throw new NotFoundException('No profile photo yet');
    res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' }).send(row.avatarJpeg);
  }

  @Get('kyc')
  status(@CurrentUser() user: User) {
    return this.kyc.status(user);
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } }) @HttpCode(200) @Post('kyc/identity')
  identity(@CurrentUser() user: User, @Body(new ZodPipe(kycIdentitySchema)) body: z.infer<typeof kycIdentitySchema>) {
    return this.kyc.submitIdentity(user, body);
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } }) @HttpCode(200) @Post('kyc/liveness')
  liveness(@CurrentUser() user: User, @Body(new ZodPipe(kycLivenessSchema)) body: z.infer<typeof kycLivenessSchema>) {
    return this.kyc.submitLiveness(user, body.selfieImage, body.avatarImage);
  }

  @Get('account')
  account(@CurrentUser() user: User) {
    return this.accounts.get(user.id);
  }

  @Throttle({ default: { limit: 3, ttl: 60_000 } }) @HttpCode(200) @Post('account')
  requestAccount(@CurrentUser() user: User) {
    return this.accounts.request(user);
  }
}
