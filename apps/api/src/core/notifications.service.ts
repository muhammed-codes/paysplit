import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { NotificationKind } from '@paysplit/contracts';
import { EntityManager } from 'typeorm';
import { returnedRows } from '../common/pagination';
import { ENV, Env } from '../config/env';
import { Notification, User } from '../entities';
import { MAIL_PROVIDER, MailProvider } from '../providers/ports';
import { JOB, JobsService } from './jobs.service';
import { renderEmail } from './mail-templates';
import { AfterCommit, TxService } from './tx.service';

/** Kinds that always email, whatever the person's preference (security and account access). */
const ALWAYS_EMAIL: NotificationKind[] = ['NEW_LOGIN', 'KYC_RESULT', 'WELCOME'];

export interface NotifyInput {
  userId: string;
  kind: NotificationKind;
  title: string;
  body: string;
  link?: string;
  email?: boolean;
  dedupeKey?: string;
}

@Injectable()
export class NotificationsService implements OnModuleInit {
  private readonly logger = new Logger('Notifications');
  constructor(
    private readonly tx: TxService,
    private readonly jobs: JobsService,
    @Inject(MAIL_PROVIDER) private readonly mail: MailProvider,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit() {
    this.jobs.register(JOB.sendEmail, (d: { notificationId: string }) => this.deliverEmail(d.notificationId));
  }

  /** Records an in-app notification inside the caller's transaction; email is queued after commit. */
  async notify(m: EntityManager, after: AfterCommit, input: NotifyInput): Promise<void> {
    const res = await m
      .createQueryBuilder()
      .insert()
      .into(Notification)
      .values({
        userId: input.userId,
        kind: input.kind,
        title: input.title,
        body: input.body,
        link: input.link ?? null,
        emailStatus: input.email === false ? 'NONE' : 'QUEUED',
        dedupeKey: input.dedupeKey ?? null,
      })
      .orIgnore()
      .returning(['id'])
      .execute();
    const id: string | undefined = res.raw?.[0]?.id;
    if (id && input.email !== false) after(() => this.jobs.enqueue(JOB.sendEmail, { notificationId: id }, { jobId: `email:${id}` }));
  }

  /** Sends an email directly (verification codes, password reset) — not stored as an in-app item. */
  async sendDirect(to: string, subject: string, content: Parameters<typeof renderEmail>[0]) {
    const { html, text } = renderEmail(content);
    await this.mail.send({ to, subject, html, text });
  }

  private async deliverEmail(id: string) {
    // Claim before calling the provider so a retry or a second worker cannot send twice.
    const claimed = await this.tx.manager.query(
      `UPDATE notifications SET email_status = 'SENDING', updated_at = now() WHERE id = $1 AND email_status IN ('QUEUED','FAILED') RETURNING user_id, kind, title, body, link`,
      [id],
    );
    const row = returnedRows<{ user_id: string; kind: NotificationKind; title: string; body: string; link: string | null }>(claimed)[0];
    if (!row) return;
    const user = await this.tx.manager.getRepository(User).findOne({ where: { id: row.user_id } });
    const wants = user && (user.emailNotifications || ALWAYS_EMAIL.includes(row.kind));
    if (!wants) {
      await this.tx.manager.update(Notification, { id }, { emailStatus: 'SKIPPED' });
      return;
    }
    try {
      await this.sendDirect(user.email, row.title, {
        title: row.title,
        paragraphs: [`Hi ${user.firstName},`, row.body],
        cta: row.link ? { label: 'Open PaySplit', url: this.env.WEB_ORIGIN + row.link } : undefined,
      });
      await this.tx.manager.update(Notification, { id }, { emailStatus: 'SENT' });
    } catch (err) {
      await this.tx.manager.update(Notification, { id }, { emailStatus: 'FAILED' });
      this.logger.warn(`email ${id} failed: ${err instanceof Error ? err.message : err}`);
      throw err; // let the queue retry with backoff
    }
  }
}
