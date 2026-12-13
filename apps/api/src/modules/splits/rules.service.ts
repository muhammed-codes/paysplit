import { Injectable } from '@nestjs/common';
import type { RuleInput } from '@paysplit/contracts';
import { IsNull, Not } from 'typeorm';
import { AppError, conflict, notFound } from '../../common/errors';
import { AuditService } from '../../core/audit.service';
import { TxService } from '../../core/tx.service';
import { Beneficiary, SplitRule, User, Wallet } from '../../entities';
import { EntityManager } from 'typeorm';
import { assertKycApproved } from '../onboarding/kyc-gate';
import { orderRules } from './allocate';

@Injectable()
export class RulesService {
  constructor(
    private readonly tx: TxService,
    private readonly audit: AuditService,
  ) {}

  async list(userId: string) {
    const rules = await this.tx.manager.getRepository(SplitRule).find({ where: { userId, deletedAt: IsNull() } });
    const names = await this.destinationNames(this.tx.manager, userId);
    const month = await this.allocatedThisMonth(userId);
    return orderRules(rules).map((r) => ({ ...r, destinationName: names.get(r.destinationId) ?? 'Removed destination', allocatedThisMonthKobo: month.get(r.id) ?? 0 }));
  }

  /** Money each rule moved since the start of the current month (Lagos time), from successful run items. Read-only, derived. */
  private async allocatedThisMonth(userId: string) {
    const rows: { rule_id: string; total: string }[] = await this.tx.manager.query(
      `SELECT i.rule_id, SUM(i.amount_kobo)::text AS total
         FROM split_run_items i JOIN split_runs r ON r.id = i.run_id
        WHERE r.user_id = $1 AND i.status = 'SUCCESS'
          AND i.created_at >= date_trunc('month', now() AT TIME ZONE 'Africa/Lagos') AT TIME ZONE 'Africa/Lagos'
        GROUP BY i.rule_id`,
      [userId],
    );
    return new Map(rows.map((x) => [x.rule_id, Number(x.total)]));
  }

  async destinationNames(m: EntityManager, userId: string) {
    const [w, b] = await Promise.all([
      m.getRepository(Wallet).find({ where: { userId }, select: ['id', 'name'] }),
      m.getRepository(Beneficiary).find({ where: { userId }, select: ['id', 'name', 'bankName'] }),
    ]);
    return new Map<string, string>([...w.map((x) => [x.id, `${x.name} (wallet)`] as const), ...b.map((x) => [x.id, `${x.name} (${x.bankName})`] as const)]);
  }

  private async assertDestination(m: EntityManager, userId: string, input: Pick<RuleInput, 'destinationType' | 'destinationId'>) {
    const repo = input.destinationType === 'WALLET' ? m.getRepository(Wallet) : m.getRepository(Beneficiary);
    const ok = await repo.exists({ where: { id: input.destinationId, userId, archivedAt: IsNull() } });
    if (!ok) throw new AppError('UNKNOWN_DESTINATION', 'Pick one of your wallets or beneficiaries.', 422, { destinationId: 'Pick a destination' });
  }

  private async assertUniqueDestination(m: EntityManager, userId: string, destinationId: string, exceptId?: string) {
    const clash = await m.getRepository(SplitRule).exists({
      where: { userId, destinationId, deletedAt: IsNull(), ...(exceptId ? { id: Not(exceptId) } : {}) },
    });
    if (clash) throw new AppError('DUPLICATE_DESTINATION', 'This destination already has a rule. Edit that rule instead.', 409, { destinationId: 'Already has a rule' });
  }

  /** Active percentage rules may not add up to more than 100% of salary. */
  private async assertPercentBudget(m: EntityManager, userId: string, candidate: { id?: string; method: string; value: number }) {
    if (candidate.method !== 'PERCENT') return;
    const active = await m.getRepository(SplitRule).find({ where: { userId, status: 'ACTIVE', method: 'PERCENT', deletedAt: IsNull() } });
    const total = active.filter((r) => r.id !== candidate.id).reduce((s, r) => s + r.value, 0) + candidate.value;
    if (total > 10_000)
      throw new AppError('OVER_ALLOCATED', `Active percentage rules would total ${(total / 100).toFixed(2)}% of your salary. Keep it at 100% or less.`, 422, {
        value: 'Over 100% of salary',
      });
  }

  async create(user: User, input: RuleInput) {
    return this.tx.run(async (m) => {
      await m.getRepository(User).createQueryBuilder('u').setLock('pessimistic_write').where('u.id = :id', { id: user.id }).getOne();
      await this.assertDestination(m, user.id, input);
      await this.assertUniqueDestination(m, user.id, input.destinationId);
      const rule = await m.getRepository(SplitRule).save(m.getRepository(SplitRule).create({ ...input, userId: user.id, status: 'DRAFT' }));
      await this.audit.log({ actorId: user.id, userId: user.id, action: 'rule.created', entity: 'rule', entityId: rule.id }, m);
      return rule;
    });
  }

  async update(user: User, id: string, input: RuleInput) {
    return this.tx.run(async (m) => {
      await m.getRepository(User).createQueryBuilder('u').setLock('pessimistic_write').where('u.id = :id', { id: user.id }).getOne();
      const rule = await m.getRepository(SplitRule).findOne({ where: { id, userId: user.id, deletedAt: IsNull() } });
      if (!rule) throw notFound('Rule');
      await this.assertDestination(m, user.id, input);
      await this.assertUniqueDestination(m, user.id, input.destinationId, id);
      if (rule.status === 'ACTIVE') await this.assertPercentBudget(m, user.id, { id, method: input.method, value: input.value });
      await m.getRepository(SplitRule).update({ id }, input);
      await this.audit.log({ actorId: user.id, userId: user.id, action: 'rule.updated', entity: 'rule', entityId: id, meta: { before: { method: rule.method, value: rule.value, priority: rule.priority } } }, m);
      return m.getRepository(SplitRule).findOneByOrFail({ id });
    });
  }

  async setStatus(user: User, id: string, status: 'ACTIVE' | 'PAUSED') {
    if (status === 'ACTIVE') assertKycApproved(user);
    return this.tx.run(async (m) => {
      // Lock the user row so two parallel activations cannot both pass the 100% check.
      await m.getRepository(User).createQueryBuilder('u').setLock('pessimistic_write').where('u.id = :id', { id: user.id }).getOne();
      const rule = await m.getRepository(SplitRule).findOne({ where: { id, userId: user.id, deletedAt: IsNull() } });
      if (!rule) throw notFound('Rule');
      if (rule.status === status) return rule;
      if (status === 'ACTIVE') {
        await this.assertDestination(m, user.id, rule);
        await this.assertPercentBudget(m, user.id, rule);
      }
      await m.getRepository(SplitRule).update({ id }, { status });
      await this.audit.log({ actorId: user.id, userId: user.id, action: status === 'ACTIVE' ? 'rule.activated' : 'rule.paused', entity: 'rule', entityId: id }, m);
      return { ...rule, status };
    });
  }

  /** Soft delete: run history keeps its snapshot of the rule. */
  async remove(user: User, id: string) {
    await this.tx.run(async (m) => {
      const rule = await m.getRepository(SplitRule).findOne({ where: { id, userId: user.id, deletedAt: IsNull() } });
      if (!rule) throw notFound('Rule');
      if (rule.status === 'ACTIVE') throw conflict('RULE_ACTIVE', 'Pause this rule before deleting it.');
      await m.getRepository(SplitRule).update({ id }, { deletedAt: new Date() });
      await this.audit.log({ actorId: user.id, userId: user.id, action: 'rule.deleted', entity: 'rule', entityId: id }, m);
    });
  }
}
