import { Injectable } from '@nestjs/common';
import type { ActivityKind, ActivityStatus } from '@paysplit/contracts';
import { EntityManager } from 'typeorm';
import { AppError } from '../common/errors';
import { LedgerAccount, LedgerAccountKind, LedgerEntry, LedgerTransaction } from '../entities';

export interface Posting {
  account: LedgerAccount;
  amountKobo: number;
}

export interface PostInput {
  reference: string;
  userId: string;
  kind: ActivityKind;
  amountKobo: number;
  status: ActivityStatus;
  counterpartyName: string;
  category: string;
  memo?: string | null;
  walletId?: string | null;
  beneficiaryId?: string | null;
  runId?: string | null;
  transferId?: string | null;
  salaryPaymentId?: string | null;
  postings: Posting[];
}

export const accountCode = {
  salary: (userId: string) => `user:${userId}:salary`,
  wallet: (userId: string, walletId: string) => `user:${userId}:wallet:${walletId}`,
  clearing: 'system:clearing',
  inFlight: 'system:in_flight',
};

/**
 * Double-entry ledger. Every money movement is one ledger transaction whose signed entries sum to zero.
 * Callers must pass a transactional EntityManager; balances are locked (FOR UPDATE) before they change.
 */
@Injectable()
export class LedgerService {
  async getOrCreateAccount(
    m: EntityManager,
    code: string,
    kind: LedgerAccountKind,
    userId: string | null,
    walletId: string | null = null,
  ): Promise<LedgerAccount> {
    await m
      .createQueryBuilder()
      .insert()
      .into(LedgerAccount)
      .values({ code, kind, userId, walletId, balanceKobo: 0 })
      .orIgnore()
      .execute();
    return this.lock(m, code);
  }

  /** Locks the account row for the rest of the transaction and returns its current balance. */
  async lock(m: EntityManager, code: string): Promise<LedgerAccount> {
    const acc = await m.getRepository(LedgerAccount).createQueryBuilder('a').setLock('pessimistic_write').where('a.code = :code', { code }).getOne();
    if (!acc) throw new Error(`Ledger account ${code} missing`);
    return acc;
  }

  salary(m: EntityManager, userId: string) {
    return this.getOrCreateAccount(m, accountCode.salary(userId), 'SALARY', userId);
  }
  wallet(m: EntityManager, userId: string, walletId: string) {
    return this.getOrCreateAccount(m, accountCode.wallet(userId, walletId), 'WALLET', userId, walletId);
  }
  clearing(m: EntityManager) {
    return this.getOrCreateAccount(m, accountCode.clearing, 'CLEARING', null);
  }
  inFlight(m: EntityManager) {
    return this.getOrCreateAccount(m, accountCode.inFlight, 'IN_FLIGHT', null);
  }

  async post(m: EntityManager, input: PostInput): Promise<LedgerTransaction> {
    const sum = input.postings.reduce((s, p) => s + p.amountKobo, 0);
    if (sum !== 0) throw new Error(`Unbalanced ledger transaction ${input.reference}: ${sum}`);
    if (input.postings.some((p) => !Number.isSafeInteger(p.amountKobo) || p.amountKobo === 0))
      throw new Error('Ledger postings must be non-zero integer kobo');
    for (const p of input.postings) {
      // User-owned accounts can never go below zero; system accounts (clearing) mirror the outside world.
      if (p.account.userId && p.account.balanceKobo + p.amountKobo < 0)
        throw new AppError('INSUFFICIENT_FUNDS', 'There is not enough money in this account for that.');
    }
    const { postings, ...meta } = input;
    const tx = await m.getRepository(LedgerTransaction).save(m.getRepository(LedgerTransaction).create({
      ...meta,
      memo: meta.memo ?? null,
      walletId: meta.walletId ?? null,
      beneficiaryId: meta.beneficiaryId ?? null,
      runId: meta.runId ?? null,
      transferId: meta.transferId ?? null,
      salaryPaymentId: meta.salaryPaymentId ?? null,
    }));
    await m.getRepository(LedgerEntry).insert(postings.map((p) => ({ transactionId: tx.id, accountId: p.account.id, amountKobo: p.amountKobo })));
    for (const p of postings) {
      await m.getRepository(LedgerAccount).increment({ id: p.account.id }, 'balanceKobo', p.amountKobo);
      p.account.balanceKobo += p.amountKobo;
    }
    return tx;
  }

  async balance(m: EntityManager, code: string): Promise<number> {
    const acc = await m.getRepository(LedgerAccount).findOne({ where: { code } });
    return acc?.balanceKobo ?? 0;
  }
}
