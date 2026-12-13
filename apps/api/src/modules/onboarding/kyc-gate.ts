import { forbidden } from '../../common/errors';
import type { User } from '../../entities';

/** Backend gate for anything that moves money or activates automation (PRD FR-06). */
export function assertKycApproved(user: User) {
  if (user.kycStatus !== 'APPROVED')
    throw forbidden('KYC_REQUIRED', 'Complete your identity verification before you can do this.');
}
