import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { AuditLog } from '../entities';
import { TxService } from './tx.service';

export interface AuditEntry {
  actorId: string | null;
  userId: string | null;
  action: string;
  entity?: string;
  entityId?: string;
  meta?: Record<string, unknown>;
  ip?: string | null;
}

/** Append-only audit trail (the table rejects UPDATE/DELETE). Never put secrets or full IDs in meta. */
@Injectable()
export class AuditService {
  constructor(private readonly tx: TxService) {}
  async log(entry: AuditEntry, m?: EntityManager) {
    const repo = (m ?? this.tx.manager).getRepository(AuditLog);
    await repo.save(repo.create({
      actorId: entry.actorId,
      userId: entry.userId,
      action: entry.action,
      entity: entry.entity ?? null,
      entityId: entry.entityId ?? null,
      meta: entry.meta ?? null,
      ip: entry.ip ?? null,
    }));
  }
}
