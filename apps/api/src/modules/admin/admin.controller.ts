import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { adminKycDecisionSchema, adminProfileSchema, type AdminProfileInput, adminTestPayInSchema, listQuerySchema, metricsQuerySchema, SUPPORT_CATEGORIES } from '@paysplit/contracts';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod.pipe';
import { ENV, Env } from '../../config/env';
import type { User } from '../../entities';
import { ClientIp, CurrentUser, Roles } from '../auth/decorators';
import { SupportService } from '../support/support.service';
import { AdminService } from './admin.service';
import { MetricsService } from './metrics.service';
import { ReconciliationService } from './reconciliation.service';

const id = new ParseUUIDPipe({ version: '4' });
const usersQuery = listQuerySchema.extend({ kycStatus: z.string().max(30).optional() });
const statusQuery = listQuerySchema.extend({ status: z.string().max(30).optional() });
const supportQuery = listQuerySchema.extend({ category: z.enum(SUPPORT_CATEGORIES).optional() });

@ApiTags('admin')
@Roles('ADMIN')
@Controller('admin')
export class AdminController {
  constructor(
    private readonly svc: AdminService,
    private readonly metrics: MetricsService,
    private readonly reconciliation: ReconciliationService,
    private readonly support: SupportService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Get('stats') stats(@CurrentUser() a: User) {
    return this.svc.stats(a);
  }
  /** FR-33: the signed-in admin's own name and phone. */
  @Patch('me') updateMe(@CurrentUser() a: User, @Body(new ZodPipe(adminProfileSchema)) b: AdminProfileInput, @ClientIp() ip: string | null) {
    return this.svc.updateOwnProfile(a, b, ip);
  }
  /** PRD 4.2 success metrics for a reporting window. */
  @Get('metrics') metricsReport(@Query(new ZodPipe(metricsQuerySchema)) q: z.infer<typeof metricsQuerySchema>) {
    return this.metrics.report(q.window);
  }
  /** Scope §5: held and stuck transfers, provider event errors and ledger checks. */
  @Get('reconciliation') reconcile() {
    return this.reconciliation.report();
  }
  @Get('support-requests') supportRequests(@Query(new ZodPipe(supportQuery)) q: z.infer<typeof supportQuery>) {
    return this.support.list(q);
  }
  @Get('users') users(@CurrentUser() a: User, @Query(new ZodPipe(usersQuery)) q: z.infer<typeof usersQuery>) {
    return this.svc.users(a, q);
  }
  @Get('users/:id') user(@CurrentUser() a: User, @Param('id', id) uid: string) {
    return this.svc.user(a, uid);
  }
  @HttpCode(200) @Post('users/:id/kyc')
  kyc(@CurrentUser() a: User, @Param('id', id) uid: string, @Body(new ZodPipe(adminKycDecisionSchema)) b: z.infer<typeof adminKycDecisionSchema>, @ClientIp() ip: string | null) {
    return this.svc.decideKyc(a, uid, b.decision, b.reason, ip);
  }
  @HttpCode(200) @Post('users/:id/disable') disable(@CurrentUser() a: User, @Param('id', id) uid: string, @ClientIp() ip: string | null) {
    return this.svc.setDisabled(a, uid, true, ip);
  }
  @HttpCode(200) @Post('users/:id/enable') enable(@CurrentUser() a: User, @Param('id', id) uid: string, @ClientIp() ip: string | null) {
    return this.svc.setDisabled(a, uid, false, ip);
  }
  @Get('salary-payments') payments(@CurrentUser() a: User, @Query(new ZodPipe(listQuerySchema)) q: z.infer<typeof listQuerySchema>) {
    return this.svc.salaryPayments(a, q);
  }
  @Get('runs') runs(@CurrentUser() a: User, @Query(new ZodPipe(statusQuery)) q: z.infer<typeof statusQuery>) {
    return this.svc.runs(a, q);
  }
  @Get('transfers') transfers(@CurrentUser() a: User, @Query(new ZodPipe(statusQuery)) q: z.infer<typeof statusQuery>) {
    return this.svc.transfers(a, q);
  }
  @HttpCode(200) @Post('test-pay-in')
  payIn(@CurrentUser() a: User, @Body(new ZodPipe(adminTestPayInSchema)) b: z.infer<typeof adminTestPayInSchema>, @ClientIp() ip: string | null) {
    return this.svc.testPayIn(a, b, this.env.APP_ENV, ip, Boolean(this.env.PAYSTACK_SECRET_KEY?.startsWith('sk_live_')));
  }
}
