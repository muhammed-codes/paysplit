import { Injectable, Logger } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';

export type AfterCommit = (fn: () => Promise<unknown> | unknown) => void;

/**
 * Runs work in one database transaction and defers side effects (queueing, email) until after commit,
 * so a rolled-back change never sends anything and a failing side effect never fails the user's action.
 */
@Injectable()
export class TxService {
  private readonly logger = new Logger('Tx');
  constructor(private readonly ds: DataSource) {}

  async run<T>(work: (m: EntityManager, after: AfterCommit) => Promise<T>): Promise<T> {
    const later: Array<() => Promise<unknown> | unknown> = [];
    const result = await this.ds.transaction((m) => work(m, (fn) => later.push(fn)));
    for (const fn of later) {
      try {
        await fn();
      } catch (err) {
        this.logger.error(`after-commit side effect failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return result;
  }

  get manager() {
    return this.ds.manager;
  }
}
