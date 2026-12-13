import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { BeneficiaryInput, WalletInput } from '@paysplit/contracts';
import { In, IsNull } from 'typeorm';
import { AppError, conflict, notFound } from '../../common/errors';
import { AuditService } from '../../core/audit.service';
import { onceForKey } from '../../core/idempotency';
import { accountCode, LedgerService } from '../../core/ledger.service';
import { ProvidersService } from '../../core/providers.service';
import { TxService } from '../../core/tx.service';
import { Beneficiary, LedgerAccount, LedgerTransaction, SplitRule, Transfer, User, Wallet, WalletWithdrawal } from '../../entities';
import { ProviderError } from '../../providers/ports';
import { assertKycApproved } from '../onboarding/kyc-gate';

@Injectable()
export class DestinationsService {
  constructor(
    private readonly tx: TxService,
    private readonly ledger: LedgerService,
    private readonly providers: ProvidersService,
    private readonly audit: AuditService,
  ) {}

  // ---- wallets ----
  async listWallets(userId: string) {
    const wallets = await this.tx.manager.getRepository(Wallet).find({ where: { userId, archivedAt: IsNull() }, order: { createdAt: 'ASC' } });
    const balances = await this.walletBalances(userId, wallets.map((w) => w.id));
    return wallets.map((w) => ({ ...w, balanceKobo: balances.get(w.id) ?? 0 }));
  }

  private async walletBalances(userId: string, ids: string[]) {
    if (!ids.length) return new Map<string, number>();
    const rows = await this.tx.manager.getRepository(LedgerAccount).find({ where: { userId, walletId: In(ids) } });
    return new Map(rows.map((r) => [r.walletId!, r.balanceKobo]));
  }

  async getWallet(userId: string, id: string) {
    const w = await this.tx.manager.getRepository(Wallet).findOne({ where: { id, userId, archivedAt: IsNull() } });
    if (!w) throw notFound('Wallet');
    const balances = await this.walletBalances(userId, [id]);
    const [rules, totals] = await Promise.all([
      this.tx.manager.getRepository(SplitRule).find({ where: { userId, destinationId: id, deletedAt: IsNull() } }),
      // Derived from successful ledger entries, never stored.
      this.tx.manager
        .getRepository(LedgerTransaction)
        .createQueryBuilder('t')
        .select("COALESCE(SUM(CASE WHEN t.kind = 'SPLIT_TO_WALLET' THEN t.amount_kobo END),0)", 'allocated')
        .addSelect("COALESCE(SUM(CASE WHEN t.kind = 'WALLET_TO_SALARY' THEN t.amount_kobo END),0)", 'moved')
        .where("t.user_id = :userId AND t.wallet_id = :id AND t.status = 'SUCCESS'", { userId, id })
        .getRawOne<{ allocated: string; moved: string }>(),
    ]);
    return { ...w, balanceKobo: balances.get(id) ?? 0, rules, totalAllocatedKobo: Number(totals?.allocated ?? 0), totalMovedBackKobo: Number(totals?.moved ?? 0) };
  }

  async createWallet(userId: string, input: WalletInput) {
    const dup = await this.tx.manager
      .getRepository(Wallet)
      .createQueryBuilder('w')
      .where('w.user_id = :userId AND lower(w.name) = lower(:name) AND w.archived_at IS NULL', { userId, name: input.name })
      .getExists();
    if (dup) throw new AppError('DUPLICATE_NAME', 'You already have a wallet with this name.', 409, { name: 'Name already used' });
    return this.tx.run(async (m) => {
      const w = await m.getRepository(Wallet).save(
        m.getRepository(Wallet).create({ userId, name: input.name, category: input.category, targetKobo: input.targetKobo ?? null, description: input.description ?? null, color: input.color ?? null }),
      );
      await this.ledger.wallet(m, userId, w.id);
      await this.audit.log({ actorId: userId, userId, action: 'wallet.created', entity: 'wallet', entityId: w.id }, m);
      return { ...w, balanceKobo: 0 };
    });
  }

  async updateWallet(userId: string, id: string, input: WalletInput) {
    await this.getWallet(userId, id);
    await this.tx.manager.getRepository(Wallet).update({ id, userId }, { name: input.name, category: input.category, targetKobo: input.targetKobo ?? null, description: input.description ?? null, color: input.color ?? null });
    return this.getWallet(userId, id);
  }

  async deleteWallet(userId: string, id: string) {
    await this.tx.run(async (m) => {
      const w = await m.getRepository(Wallet).findOne({ where: { id, userId, archivedAt: IsNull() } });
      if (!w) throw notFound('Wallet');
      const acc = await this.ledger.wallet(m, userId, id); // locks the balance
      if (acc.balanceKobo > 0) throw conflict('WALLET_HAS_BALANCE', 'Move the money out of this wallet before deleting it.');
      const rules = await m.getRepository(SplitRule).count({ where: { userId, destinationId: id, deletedAt: IsNull(), status: In(['ACTIVE', 'PAUSED', 'DRAFT']) } });
      if (rules) throw conflict('WALLET_HAS_RULES', 'Delete the split rules that pay into this wallet first.');
      await m.getRepository(Wallet).update({ id }, { archivedAt: new Date() });
      await this.audit.log({ actorId: userId, userId, action: 'wallet.deleted', entity: 'wallet', entityId: id }, m);
    });
  }

  /** FR-11: move money from a wallet back to the salary account. Ledger-only, instant. */
  async withdrawToSalary(user: User, walletId: string, amountKobo: number, key: string) {
    assertKycApproved(user);
    return onceForKey(this.tx.manager, user.id, key, `POST /wallets/${walletId}/withdraw ${amountKobo}`, () => this.withdrawOnce(user, walletId, amountKobo));
  }

  private withdrawOnce(user: User, walletId: string, amountKobo: number) {
    return this.tx.run(async (m) => {
      const w = await m.getRepository(Wallet).findOne({ where: { id: walletId, userId: user.id, archivedAt: IsNull() } });
      if (!w) throw notFound('Wallet');
      const salary = await this.ledger.salary(m, user.id);
      const wallet = await this.ledger.lock(m, accountCode.wallet(user.id, walletId));
      if (wallet.balanceKobo < amountKobo) throw new AppError('INSUFFICIENT_FUNDS', 'This wallet does not have that much.', 422, { amountKobo: 'More than the wallet balance' });
      const ltx = await this.ledger.post(m, {
        // A random id, not the clock: two withdrawals in the same millisecond must not share a reference.
        reference: `WDR-${walletId.slice(0, 8)}-${randomUUID()}`,
        userId: user.id,
        kind: 'WALLET_TO_SALARY',
        amountKobo,
        status: 'SUCCESS',
        counterpartyName: w.name,
        category: w.category,
        walletId,
        postings: [
          { account: wallet, amountKobo: -amountKobo },
          { account: salary, amountKobo },
        ],
      });
      await m.getRepository(WalletWithdrawal).insert({ userId: user.id, walletId, amountKobo, ledgerTransactionId: ltx.id });
      await this.audit.log({ actorId: user.id, userId: user.id, action: 'wallet.withdrawn', entity: 'wallet', entityId: walletId, meta: { amountKobo } }, m);
      return { ok: true, transactionId: ltx.id };
    });
  }

  // ---- beneficiaries ----
  banks(user: User) {
    return this.providers.paymentFor(user).listBanks().catch((e) => this.fail(e));
  }

  private fail(err: unknown): never {
    if (err instanceof ProviderError) throw new AppError('PROVIDER_ERROR', err.userMessage, err.retryable ? 503 : 422);
    throw err;
  }

  async resolve(user: User, bankCode: string, accountNumber: string) {
    const provider = this.providers.paymentFor(user);
    const [res, banks] = await Promise.all([provider.resolveAccount(bankCode, accountNumber).catch((e) => this.fail(e)), this.banks(user)]);
    const bank = banks.find((b) => b.code === bankCode);
    if (!bank) throw new AppError('UNKNOWN_BANK', 'Pick a bank from the list.', 422, { bankCode: 'Pick a bank from the list' });
    return { accountName: res.accountName, bankName: bank.name };
  }

  async listBeneficiaries(userId: string) {
    return this.tx.manager.getRepository(Beneficiary).find({ where: { userId, archivedAt: IsNull() }, order: { createdAt: 'ASC' } });
  }

  async getBeneficiary(userId: string, id: string) {
    const b = await this.tx.manager.getRepository(Beneficiary).findOne({ where: { id, userId, archivedAt: IsNull() } });
    if (!b) throw notFound('Beneficiary');
    const [rules, totals] = await Promise.all([
      this.tx.manager.getRepository(SplitRule).find({ where: { userId, destinationId: id, deletedAt: IsNull() } }),
      this.tx.manager
        .getRepository(Transfer)
        .createQueryBuilder('t')
        .select('COALESCE(SUM(t.amount_kobo),0)', 'sent')
        .where("t.beneficiary_id = :id AND t.user_id = :userId AND t.status = 'SUCCESS'", { id, userId })
        .getRawOne<{ sent: string }>(),
    ]);
    return { ...b, rules, totalSentKobo: Number(totals?.sent ?? 0) };
  }

  async createBeneficiary(user: User, input: BeneficiaryInput) {
    const exists = await this.tx.manager.getRepository(Beneficiary).exists({
      where: { userId: user.id, bankCode: input.bankCode, accountNumber: input.accountNumber, archivedAt: IsNull() },
    });
    if (exists) throw new AppError('DUPLICATE_BENEFICIARY', 'This account is already saved as a beneficiary.', 409, { accountNumber: 'Already saved' });
    // Name and bank come from the provider, never from the client.
    const resolved = await this.resolve(user, input.bankCode, input.accountNumber);
    const recipient = await this.providers
      .paymentFor(user)
      .createRecipient({ name: resolved.accountName, accountNumber: input.accountNumber, bankCode: input.bankCode })
      .catch((e) => this.fail(e));
    return this.tx.run(async (m) => {
      const b = await m.getRepository(Beneficiary).save(
        m.getRepository(Beneficiary).create({
          userId: user.id,
          name: input.name,
          category: input.category,
          bankCode: input.bankCode,
          bankName: resolved.bankName,
          accountNumber: input.accountNumber,
          accountName: resolved.accountName,
          narration: input.narration ?? null,
          recipientCode: recipient.recipientCode,
        }),
      );
      await this.audit.log({ actorId: user.id, userId: user.id, action: 'beneficiary.created', entity: 'beneficiary', entityId: b.id }, m);
      return b;
    });
  }

  async updateBeneficiary(userId: string, id: string, input: { name?: string; category?: Beneficiary['category']; narration?: string | null }) {
    await this.getBeneficiary(userId, id);
    await this.tx.manager.getRepository(Beneficiary).update({ id, userId }, input);
    return this.getBeneficiary(userId, id);
  }

  async deleteBeneficiary(userId: string, id: string) {
    await this.tx.run(async (m) => {
      const b = await m.getRepository(Beneficiary).findOne({ where: { id, userId, archivedAt: IsNull() } });
      if (!b) throw notFound('Beneficiary');
      const pending = await m.getRepository(Transfer).count({ where: { beneficiaryId: id, status: In(['PENDING', 'PROCESSING', 'UNCONFIRMED']) } });
      if (pending) throw conflict('BENEFICIARY_HAS_PENDING', 'A transfer to this beneficiary is still in progress. Try again when it finishes.');
      const rules = await m.getRepository(SplitRule).count({ where: { userId, destinationId: id, deletedAt: IsNull() } });
      if (rules) throw conflict('BENEFICIARY_HAS_RULES', 'Delete the split rules that pay this beneficiary first.');
      await m.getRepository(Beneficiary).update({ id }, { archivedAt: new Date() });
      await this.audit.log({ actorId: userId, userId, action: 'beneficiary.deleted', entity: 'beneficiary', entityId: id }, m);
    });
  }
}
