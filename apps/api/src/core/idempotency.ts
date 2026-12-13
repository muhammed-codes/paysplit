import { EntityManager, IsNull } from 'typeorm';
import { AppError } from '../common/errors';
import { IdempotencyKey } from '../entities';

const KEY = /^[A-Za-z0-9-]{8,100}$/;

/** Validates the Idempotency-Key header shared by every money-moving POST. */
export function requireIdempotencyKey(key: string | undefined): string {
  if (!key || !KEY.test(key)) throw new AppError('IDEMPOTENCY_KEY_REQUIRED', 'Missing Idempotency-Key header.', 400);
  return key;
}

/**
 * Runs `work` at most once per (user, key). The key is claimed with an insert before any work starts, so a
 * parallel duplicate gets IN_PROGRESS instead of running again, and a retry after success gets the stored
 * response. `scope` names the route and request (for example the wallet and amount): reusing a key for a
 * different request is refused rather than replayed. A failure frees the key so the person can try again.
 */
export async function onceForKey<T extends Record<string, unknown>>(m: EntityManager, userId: string, key: string, scope: string, work: () => Promise<T>): Promise<T> {
  const route = scope.slice(0, 100);
  const existing = await m.getRepository(IdempotencyKey).findOne({ where: { userId, key } });
  if (existing && existing.route !== route) throw new AppError('IDEMPOTENCY_KEY_REUSED', 'This request key was already used for a different request.', 422);
  if (existing?.response) return existing.response as T;
  if (existing) throw new AppError('IN_PROGRESS', 'This request is already being processed.', 409);
  const claim = await m.createQueryBuilder().insert().into(IdempotencyKey).values({ userId, key, route }).orIgnore().returning(['key']).execute();
  // Another request with the same key got here first: it owns the work, so do not run (or delete its key).
  if (!Array.isArray(claim.raw) || claim.raw.length === 0) throw new AppError('IN_PROGRESS', 'This request is already being processed.', 409);
  try {
    const response = await work();
    // TypeORM's partial-entity type does not accept a generic jsonb value; the column is jsonb.
    await m.getRepository(IdempotencyKey).update({ userId, key }, { response: response as Record<string, unknown> as never });
    return response;
  } catch (err) {
    await m.getRepository(IdempotencyKey).delete({ userId, key, response: IsNull() });
    throw err;
  }
}
