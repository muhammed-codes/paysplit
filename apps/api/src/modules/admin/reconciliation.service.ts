import { Injectable } from '@nestjs/common';
import { TxService } from '../../core/tx.service';

const LIST_LIMIT = 50;

/**
 * Scope §5 reconciliation view: everything an operator must look at before the books can be called
 * clean. Read-only; fixes go through the normal flows (reconcile job, provider checks, admin decisions).
 */
@Injectable()
export class ReconciliationService {
  constructor(private readonly tx: TxService) {}

  async report() {
    const m = this.tx.manager;
    const transferCols = `t.id, t.reference, t.status, t.amount_kobo::bigint AS "amountKobo", t.attempts, t.failure_reason AS "failureReason",
      t.created_at AS "createdAt", t.updated_at AS "updatedAt", t.user_id AS "userId", u.email AS "userEmail"`;
    const [held, stuck, failed, eventErrors, unbalanced, mismatched] = await Promise.all([
      // Held on purpose: the provider could not confirm the outcome, so money stays in clearing until a person checks.
      m.query(`SELECT ${transferCols} FROM transfers t JOIN users u ON u.id = t.user_id WHERE t.status = 'UNCONFIRMED' ORDER BY t.created_at LIMIT ${LIST_LIMIT}`),
      m.query(
        `SELECT ${transferCols} FROM transfers t JOIN users u ON u.id = t.user_id
         WHERE t.status IN ('PENDING','PROCESSING') AND t.created_at < now() - interval '1 hour' ORDER BY t.created_at LIMIT ${LIST_LIMIT}`,
      ),
      m.query(
        `SELECT ${transferCols} FROM transfers t JOIN users u ON u.id = t.user_id
         WHERE t.status IN ('FAILED','REVERSED') AND t.updated_at >= now() - interval '7 days' ORDER BY t.updated_at DESC LIMIT ${LIST_LIMIT}`,
      ),
      m.query(
        `SELECT id, provider, type, event_key AS "eventKey", error, created_at AS "createdAt" FROM provider_events
         WHERE error IS NOT NULL ORDER BY created_at DESC LIMIT ${LIST_LIMIT}`,
      ),
      // Double entry: every transaction's postings must sum to zero.
      m.query(
        `SELECT l.id, l.reference, l.kind, sum(e.amount_kobo)::bigint AS "offByKobo", l.created_at AS "createdAt"
         FROM ledger_transactions l JOIN ledger_entries e ON e.transaction_id = l.id
         GROUP BY l.id HAVING sum(e.amount_kobo) <> 0 ORDER BY l.created_at DESC LIMIT ${LIST_LIMIT}`,
      ),
      // The cached balance must equal the sum of the account's entries.
      m.query(
        `SELECT a.id, a.code, a.balance_kobo::bigint AS "cachedKobo", COALESCE(sum(e.amount_kobo), 0)::bigint AS "entriesKobo"
         FROM ledger_accounts a LEFT JOIN ledger_entries e ON e.account_id = a.id
         GROUP BY a.id HAVING a.balance_kobo <> COALESCE(sum(e.amount_kobo), 0) LIMIT ${LIST_LIMIT}`,
      ),
    ]);
    const num = <T extends Record<string, unknown>>(rows: T[], keys: string[]) =>
      rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, keys.includes(k) ? Number(v) : v])));
    const sections = {
      heldTransfers: num(held, ['amountKobo']),
      stuckTransfers: num(stuck, ['amountKobo']),
      failedTransfers: num(failed, ['amountKobo']),
      eventErrors,
      unbalancedTransactions: num(unbalanced, ['offByKobo']),
      balanceMismatches: num(mismatched, ['cachedKobo', 'entriesKobo']),
    };
    // Failed transfers are refunded automatically; they are listed for follow-up but do not block "clean".
    const blocking = sections.heldTransfers.length + sections.stuckTransfers.length + sections.eventErrors.length + sections.unbalancedTransactions.length + sections.balanceMismatches.length;
    return { checkedAt: new Date().toISOString(), clean: blocking === 0, ...sections };
  }
}
