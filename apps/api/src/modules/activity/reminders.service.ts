import { Injectable, OnModuleInit } from '@nestjs/common';
import { formatDate, formatNaira, nextSalaryDate } from '@paysplit/contracts';
import { IsNull, Not } from 'typeorm';
import { JOB, JobsService } from '../../core/jobs.service';
import { NotificationsService } from '../../core/notifications.service';
import { TxService } from '../../core/tx.service';
import { SplitRule, User } from '../../entities';

/** Scheduled notices. Dedupe keys make each one at-most-once even if the job runs twice. */
@Injectable()
export class RemindersService implements OnModuleInit {
  constructor(
    private readonly tx: TxService,
    private readonly jobs: JobsService,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit() {
    this.jobs.register(JOB.upcomingSalaryReminders, () => this.upcoming());
    this.jobs.register(JOB.monthlySummary, () => this.monthly());
  }

  async upcoming(now = new Date()) {
    const users = await this.tx.manager.getRepository(User).find({ where: { expectedSalaryDay: Not(IsNull()), kycStatus: 'APPROVED' } });
    for (const u of users) {
      const next = nextSalaryDate(u.expectedSalaryDay!, now);
      const days = Math.round((next.getTime() - Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())) / 86_400_000);
      if (days !== 3) continue;
      const rules = await this.tx.manager.getRepository(SplitRule).count({ where: { userId: u.id, status: 'ACTIVE', deletedAt: IsNull() } });
      await this.tx.run((m, after) =>
        this.notifications.notify(m, after, {
          userId: u.id,
          kind: 'UPCOMING_SPLIT',
          title: 'Salary expected in 3 days',
          body: rules
            ? `Your salary is expected around ${formatDate(next)}. ${rules} active rule${rules > 1 ? 's' : ''} will split it when it arrives.`
            : `Your salary is expected around ${formatDate(next)}. You have no active rules, so it will stay in your salary account.`,
          link: '/rules',
          dedupeKey: `upcoming:${u.id}:${next.toISOString().slice(0, 7)}`,
        }),
      );
    }
  }

  async monthly(now = new Date()) {
    const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const label = month.toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const rows: Array<{ user_id: string; salary: string; wallets: string; transfers: string }> = await this.tx.manager.query(
      `SELECT t.user_id,
              COALESCE(SUM(amount_kobo) FILTER (WHERE kind='PAY_IN'),0) AS salary,
              COALESCE(SUM(amount_kobo) FILTER (WHERE kind='SPLIT_TO_WALLET'),0) AS wallets,
              COALESCE(SUM(amount_kobo) FILTER (WHERE kind='SPLIT_TO_BENEFICIARY' AND status='SUCCESS'),0) AS transfers
         FROM ledger_transactions t JOIN users u ON u.id = t.user_id
        WHERE t.created_at >= $1 AND t.created_at < ($1::timestamptz + interval '1 month')
        GROUP BY t.user_id`,
      [month.toISOString()],
    );
    for (const r of rows) {
      await this.tx.run((m, after) =>
        this.notifications.notify(m, after, {
          userId: r.user_id,
          kind: 'MONTHLY_SUMMARY',
          title: `Your ${label} summary`,
          body: `Salary in: ${formatNaira(Number(r.salary))}. Saved to wallets: ${formatNaira(Number(r.wallets))}. Sent to beneficiaries: ${formatNaira(Number(r.transfers))}.`,
          link: '/transactions',
          dedupeKey: `monthly:${r.user_id}:${month.toISOString().slice(0, 7)}`,
        }),
      );
    }
  }
}
