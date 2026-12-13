import { Logger } from '@nestjs/common';
import { Resend } from 'resend';
import { MailMessage, MailProvider, ProviderError } from './ports';

export class ResendMailProvider implements MailProvider {
  readonly name = 'resend';
  private readonly client: Resend;
  constructor(
    apiKey: string,
    private readonly from: string,
  ) {
    this.client = new Resend(apiKey);
  }
  async send(msg: MailMessage) {
    const { data, error } = await this.client.emails.send({ from: this.from, to: msg.to, subject: msg.subject, html: msg.html, text: msg.text });
    if (error) throw new ProviderError(this.name, error.message, true);
    return { id: data?.id ?? null };
  }
}

/** Local/test only: writes the subject to the log (never the body, which may hold codes). */
export class LogMailProvider implements MailProvider {
  readonly name = 'log';
  private readonly logger = new Logger('Mail');
  readonly outbox: MailMessage[] = [];
  async send(msg: MailMessage) {
    this.outbox.push(msg);
    this.logger.log(`mail to=${msg.to.replace(/(^.).*(@.*$)/, '$1***$2')} subject="${msg.subject}"`);
    return { id: null };
  }
}
