import { Injectable } from '@nestjs/common';
import type { SupportRequestInput } from '@paysplit/contracts';
import { MoreThan } from 'typeorm';
import { AppError } from '../../common/errors';
import { likeEscape, paginate } from '../../common/pagination';
import { AuditService } from '../../core/audit.service';
import { TxService } from '../../core/tx.service';
import { SupportRequest, User } from '../../entities';

/** A person can send a handful of messages a day; more than that is a mistake or abuse. */
export const SUPPORT_REQUESTS_PER_DAY = 5;

@Injectable()
export class SupportService {
  constructor(
    private readonly tx: TxService,
    private readonly audit: AuditService,
  ) {}

  async create(user: User, input: SupportRequestInput) {
    return this.tx.run(async (m) => {
      // Lock the user row so two quick submits cannot both slip under the daily cap.
      await m.getRepository(User).findOne({ where: { id: user.id }, lock: { mode: 'pessimistic_write' } });
      const today = await m.getRepository(SupportRequest).count({ where: { userId: user.id, createdAt: MoreThan(new Date(Date.now() - 86_400_000)) } });
      if (today >= SUPPORT_REQUESTS_PER_DAY)
        throw new AppError('SUPPORT_LIMIT', 'You have sent several messages today. We will reply to those first.', 429);
      const row = await m.getRepository(SupportRequest).save(m.getRepository(SupportRequest).create({ userId: user.id, category: input.category, message: input.message }));
      await this.audit.log({ actorId: user.id, userId: user.id, action: 'support.requested', entity: 'support_request', entityId: row.id, meta: { category: input.category } }, m);
      return { id: row.id, category: row.category, createdAt: row.createdAt };
    });
  }

  async list(q: { page: number; pageSize: number; search?: string; category?: string }) {
    const qb = this.tx.manager
      .getRepository(SupportRequest)
      .createQueryBuilder('s')
      .innerJoin(User, 'u', 'u.id = s.user_id')
      .select(['s.id AS id', 's.category AS category', 's.message AS message', 's.created_at AS "createdAt"', 's.user_id AS "userId"', 'u.email AS "userEmail"'])
      .addSelect("u.first_name || ' ' || u.last_name", 'userName');
    if (q.category) qb.andWhere('s.category = :c', { c: q.category });
    if (q.search) qb.andWhere("(u.email ILIKE :s OR s.message ILIKE :s OR (u.first_name || ' ' || u.last_name) ILIKE :s)", { s: likeEscape(q.search) });
    const total = await qb.getCount();
    const items = await qb.orderBy('s.created_at', 'DESC').offset((q.page - 1) * q.pageSize).limit(q.pageSize).getRawMany();
    return paginate(items, total, q.page, q.pageSize);
  }
}
