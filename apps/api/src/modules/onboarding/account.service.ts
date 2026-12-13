import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { AppError } from '../../common/errors';
import { JOB, JobsService } from '../../core/jobs.service';
import { NotificationsService } from '../../core/notifications.service';
import { ProvidersService } from '../../core/providers.service';
import { TxService } from '../../core/tx.service';
import { CollectionAccount, User } from '../../entities';
import { ProviderError } from '../../providers/ports';
import { assertKycApproved } from './kyc-gate';

@Injectable()
export class AccountService implements OnModuleInit {
  private readonly logger = new Logger('CollectionAccount');
  constructor(
    private readonly tx: TxService,
    private readonly jobs: JobsService,
    private readonly providers: ProvidersService,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit() {
    this.jobs.register(JOB.createCollectionAccount, (d: { userId: string }) => this.provision(d.userId));
  }

  get(userId: string) {
    return this.tx.manager.getRepository(CollectionAccount).findOne({ where: { userId } });
  }

  async request(user: User) {
    assertKycApproved(user);
    const existing = await this.get(user.id);
    if (existing?.status === 'ACTIVE') return existing;
    if (existing?.status === 'PENDING' && existing.updatedAt > new Date(Date.now() - 2 * 60_000))
      throw new AppError('ACCOUNT_PENDING', 'Your account is being set up. This usually takes a minute.', 409);
    await this.jobs.enqueue(JOB.createCollectionAccount, { userId: user.id }, { jobId: `dva:${user.id}:${Date.now()}` });
    return this.get(user.id);
  }

  /** Idempotent: one row per user (unique), provider called only while the row is not ACTIVE. */
  async provision(userId: string) {
    const user = await this.tx.manager.getRepository(User).findOneOrFail({ where: { id: userId } });
    if (user.kycStatus !== 'APPROVED') return;
    const provider = this.providers.paymentFor(user);
    await this.tx.manager
      .createQueryBuilder()
      .insert()
      .into(CollectionAccount)
      .values({ userId, provider: provider.name, status: 'PENDING' })
      .orIgnore()
      .execute();
    const row = await this.get(userId);
    if (!row || row.status === 'ACTIVE') return;
    try {
      const res = await provider.createCollectionAccount({ email: user.email, firstName: user.firstName, lastName: user.lastName, phone: user.phoneNumber });
      await this.tx.run(async (m, after) => {
        await m.getRepository(CollectionAccount).update(
          { userId },
          {
            provider: provider.name,
            providerCustomerCode: res.customerRef,
            accountNumber: res.accountNumber,
            accountName: res.accountName,
            bankName: res.bankName,
            status: res.ready ? 'ACTIVE' : 'PENDING',
            failureReason: null,
          },
        );
        if (res.ready)
          await this.notifications.notify(m, after, {
            userId,
            kind: 'KYC_RESULT',
            title: 'Your salary account is ready',
            body: `Share ${res.accountNumber} (${res.bankName}) with your employer. Salary paid into it is split by your rules.`,
            link: '/dashboard',
            dedupeKey: `dva-ready:${userId}`,
          });
      });
    } catch (err) {
      const reason = err instanceof ProviderError ? err.userMessage : 'We could not create your account right now.';
      await this.tx.manager.getRepository(CollectionAccount).update({ userId }, { status: 'FAILED', failureReason: reason.slice(0, 300) });
      this.logger.warn(`provision ${userId} failed: ${err instanceof Error ? err.message : err}`);
      if (err instanceof ProviderError && err.retryable) throw err;
    }
  }

  /** Webhook path for providers that assign the account asynchronously. */
  async markAssigned(customerRef: string, data: { accountNumber: string; accountName: string; bankName: string }) {
    await this.tx.manager.getRepository(CollectionAccount).update({ providerCustomerCode: customerRef }, { ...data, status: 'ACTIVE', failureReason: null });
  }

  async markFailed(customerRef: string, reason: string) {
    await this.tx.manager.getRepository(CollectionAccount).update({ providerCustomerCode: customerRef }, { status: 'FAILED', failureReason: reason });
  }
}
