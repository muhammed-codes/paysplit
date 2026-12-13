import { hash } from '@node-rs/argon2';
import type { DataSource } from 'typeorm';
import { User } from '../entities';

export type AdminAction = 'create' | 'update' | 'refuse';

/**
 * What to do with ADMIN_EMAIL at start-up. An existing admin is updated (the env password wins, so
 * rotating it in the host is enough); a missing one is created. An existing customer account with the
 * same email is never promoted silently: that would hand admin rights to whoever owns that account.
 */
export function adminAction(existing: Pick<User, 'role'> | null, allowPromote: boolean): AdminAction {
  if (!existing) return 'create';
  if (existing.role === 'ADMIN' || allowPromote) return 'update';
  return 'refuse';
}

/** Creates or updates the admin account from ADMIN_EMAIL / ADMIN_PASSWORD. Admins cannot self-register. */
export async function ensureAdmin(ds: DataSource, email: string, password: string, allowPromote = false): Promise<AdminAction> {
  const repo = ds.getRepository(User);
  const normalised = email.trim().toLowerCase();
  const existing = await repo.findOneBy({ email: normalised });
  const action = adminAction(existing, allowPromote);
  if (action === 'refuse') return action;
  const passwordHash = await hash(password, { memoryCost: 19_456, timeCost: 2, parallelism: 1 });
  if (existing) {
    await repo.update(
      { id: existing.id },
      { passwordHash, role: 'ADMIN', emailVerifiedAt: existing.emailVerifiedAt ?? new Date(), failedLogins: 0, lockedUntil: null, disabledAt: null },
    );
  } else {
    await repo.insert({ email: normalised, passwordHash, role: 'ADMIN', firstName: 'PaySplit', lastName: 'Admin', emailVerifiedAt: new Date(), kycStatus: 'NOT_STARTED' });
  }
  return action;
}

export const maskEmail = (email: string) => email.replace(/(^.).*(@.*$)/, '$1***$2');
