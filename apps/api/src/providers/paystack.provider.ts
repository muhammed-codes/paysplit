import { createHmac, timingSafeEqual } from 'node:crypto';
import { callJson } from './http';
import { Bank, CollectionAccountResult, NormalisedEvent, PaymentProvider, ProviderError, TransferOutcome } from './ports';

interface PsResponse<T> {
  status: boolean;
  message: string;
  data: T;
}

const BASE = 'https://api.paystack.co';

/** Paystack adapter: dedicated virtual accounts (pay-in), transfer recipients and transfers (payouts). */
export class PaystackPaymentProvider implements PaymentProvider {
  readonly name = 'paystack';
  private banksCache: { at: number; banks: Bank[] } | null = null;

  constructor(
    private readonly secretKey: string,
    private readonly preferredBank: string,
  ) {}

  private async req<T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: PsResponse<T> }> {
    return callJson<PsResponse<T>>(this.name, BASE + path, {
      method,
      headers: { Authorization: `Bearer ${this.secretKey}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  private ok<T>(r: { status: number; body: PsResponse<T> }, what: string): T {
    if (r.status >= 400 || !r.body?.status) {
      throw new ProviderError(this.name, `${what} failed: ${r.body?.message ?? r.status}`, false, r.body?.message ?? `${what} failed`);
    }
    return r.body.data;
  }

  async createCollectionAccount(input: { email: string; firstName: string; lastName: string; phone: string | null }): Promise<CollectionAccountResult> {
    const customer = this.ok(
      await this.req<{ customer_code: string }>('POST', '/customer', {
        email: input.email,
        first_name: input.firstName,
        last_name: input.lastName,
        phone: input.phone ?? undefined,
      }),
      'Create customer',
    );
    const r = await this.req<{ account_number: string; account_name: string; bank: { name: string } }>('POST', '/dedicated_account', {
      customer: customer.customer_code,
      preferred_bank: this.preferredBank,
    });
    const data = this.ok(r, 'Create dedicated account');
    return {
      customerRef: customer.customer_code,
      accountNumber: data?.account_number ?? null,
      accountName: data?.account_name ?? null,
      bankName: data?.bank?.name ?? null,
      ready: Boolean(data?.account_number),
    };
  }

  async listBanks(): Promise<Bank[]> {
    if (this.banksCache && Date.now() - this.banksCache.at < 6 * 3600_000) return this.banksCache.banks;
    const data = this.ok(await this.req<{ name: string; code: string; active: boolean }[]>('GET', '/bank?country=nigeria&perPage=200'), 'List banks');
    const banks = data.filter((b) => b.active !== false).map((b) => ({ code: b.code, name: b.name }));
    this.banksCache = { at: Date.now(), banks };
    return banks;
  }

  async resolveAccount(bankCode: string, accountNumber: string) {
    const r = await this.req<{ account_name: string }>('GET', `/bank/resolve?account_number=${encodeURIComponent(accountNumber)}&bank_code=${encodeURIComponent(bankCode)}`);
    if (r.status === 422 || r.status === 400 || !r.body?.status)
      throw new ProviderError(this.name, 'resolve failed', false, 'We could not find that account. Check the bank and account number.');
    return { accountName: r.body.data.account_name };
  }

  async createRecipient(input: { name: string; accountNumber: string; bankCode: string }) {
    const data = this.ok(
      await this.req<{ recipient_code: string }>('POST', '/transferrecipient', {
        type: 'nuban',
        name: input.name,
        account_number: input.accountNumber,
        bank_code: input.bankCode,
        currency: 'NGN',
      }),
      'Create recipient',
    );
    return { recipientCode: data.recipient_code };
  }

  private toOutcome(status: string | undefined, providerRef: string | null, reason?: string): TransferOutcome {
    if (status === 'success') return { state: 'success', providerRef };
    if (status === 'failed' || status === 'reversed' || status === 'abandoned' || status === 'rejected')
      return { state: 'failed', providerRef, reason: reason ?? `Transfer ${status}` };
    return { state: 'pending', providerRef };
  }

  async transfer(input: { amountKobo: number; recipientCode: string; reference: string; narration: string }): Promise<TransferOutcome> {
    try {
      const r = await this.req<{ status: string; transfer_code: string; reason?: string }>('POST', '/transfer', {
        source: 'balance',
        amount: input.amountKobo,
        recipient: input.recipientCode,
        reference: input.reference,
        reason: input.narration,
        currency: 'NGN',
      });
      if (r.status >= 400 || !r.body?.status) {
        const msg = r.body?.message ?? `HTTP ${r.status}`;
        // Paystack rejects a reused reference; the original attempt is the truth, so reconcile instead.
        if (/duplicate|already/i.test(msg)) return { state: 'unknown', reason: msg };
        return { state: 'failed', providerRef: null, reason: msg };
      }
      if (r.body.data.status === 'otp') return { state: 'failed', providerRef: r.body.data.transfer_code, reason: 'Transfers need OTP disabled on the Paystack integration' };
      return this.toOutcome(r.body.data.status, r.body.data.transfer_code, r.body.data.reason);
    } catch (err) {
      return { state: 'unknown', reason: err instanceof Error ? err.message : 'unknown' };
    }
  }

  async getTransfer(reference: string): Promise<TransferOutcome> {
    try {
      const r = await this.req<{ status: string; transfer_code: string; reason?: string }>('GET', `/transfer/verify/${encodeURIComponent(reference)}`);
      if (r.status === 404 || (r.status === 400 && /not found/i.test(r.body?.message ?? ''))) return { state: 'not_found' };
      if (!r.body?.status) return { state: 'unknown', reason: r.body?.message ?? `HTTP ${r.status}` };
      return this.toOutcome(r.body.data.status, r.body.data.transfer_code, r.body.data.reason);
    } catch (err) {
      return { state: 'unknown', reason: err instanceof Error ? err.message : 'unknown' };
    }
  }

  /** x-paystack-signature is HMAC-SHA512 of the exact raw body bytes with the secret key. */
  verifyWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): boolean {
    const sig = headers['x-paystack-signature'];
    if (typeof sig !== 'string' || !/^[a-f0-9]{128}$/.test(sig)) return false;
    const expected = createHmac('sha512', this.secretKey).update(rawBody).digest();
    return timingSafeEqual(expected, Buffer.from(sig, 'hex'));
  }

  parseWebhook(rawBody: Buffer): NormalisedEvent {
    const evt = JSON.parse(rawBody.toString('utf8')) as { event: string; data: Record<string, any> };
    const d = evt.data ?? {};
    switch (evt.event) {
      case 'charge.success':
        if (d.channel !== 'dedicated_nuban') return { type: 'ignored', eventKey: `charge:${d.id ?? d.reference}`, providerType: evt.event };
        return {
          type: 'collection.received',
          eventKey: `charge:${d.id ?? d.reference}`,
          customerRef: String(d.customer?.customer_code ?? ''),
          amountKobo: Number(d.amount),
          senderName: d.authorization?.sender_name ?? d.authorization?.account_name ?? null,
          occurredAt: new Date(d.paid_at ?? d.paidAt ?? Date.now()),
        };
      case 'dedicatedaccount.assign.success':
        return {
          type: 'collection_account.assigned',
          eventKey: `dva:${d.customer?.customer_code}:${d.dedicated_account?.account_number}`,
          customerRef: String(d.customer?.customer_code ?? ''),
          accountNumber: String(d.dedicated_account?.account_number ?? ''),
          accountName: String(d.dedicated_account?.account_name ?? ''),
          bankName: String(d.dedicated_account?.bank?.name ?? ''),
        };
      case 'dedicatedaccount.assign.failed':
        return { type: 'collection_account.failed', eventKey: `dvafail:${d.customer?.customer_code}:${Date.now()}`, customerRef: String(d.customer?.customer_code ?? ''), reason: 'Account assignment failed' };
      case 'transfer.success':
      case 'transfer.failed':
      case 'transfer.reversed': {
        const type = evt.event === 'transfer.success' ? 'transfer.succeeded' : evt.event === 'transfer.failed' ? 'transfer.failed' : 'transfer.reversed';
        return { type, eventKey: `${evt.event}:${d.reference}`, reference: String(d.reference), reason: d.reason ?? d.gateway_response ?? null };
      }
      default:
        return { type: 'ignored', eventKey: `${evt.event}:${d.id ?? d.reference ?? Date.now()}`, providerType: evt.event };
    }
  }
}
