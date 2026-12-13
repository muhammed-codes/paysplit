import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../common/errors';
import { PAYMENT_PROVIDER, PaymentProvider, VERIFICATION_PROVIDER, VerificationProvider } from '../providers/ports';

/** KYC regions from the scope: Nigeria (BVN/NIN + liveness) or an international identity provider. */
export type KycRegion = 'NIGERIA' | 'INTERNATIONAL';

/** A user with no country yet is treated as Nigeria, the only country offered at sign-up today. */
export function regionOf(country: string | null | undefined): KycRegion {
  return !country || country === 'NG' ? 'NIGERIA' : 'INTERNATIONAL';
}

/**
 * Region router: picks the adapter for a user's country, so the split engine, ledger and scheduler never
 * know which vendor is behind a port. Only the Nigeria verification adapter is built; an international
 * adapter plugs into `verifiers` without changing callers. Payments are not region-locked.
 */
@Injectable()
export class ProvidersService {
  private readonly verifiers: Partial<Record<KycRegion, VerificationProvider>>;

  constructor(
    @Inject(PAYMENT_PROVIDER) private readonly payments: PaymentProvider,
    @Inject(VERIFICATION_PROVIDER) verification: VerificationProvider,
  ) {
    this.verifiers = { NIGERIA: verification };
  }

  paymentFor(_user: { country?: string | null }): PaymentProvider {
    return this.payments;
  }

  verificationFor(user: { country?: string | null }): VerificationProvider {
    const provider = this.verifiers[regionOf(user.country)];
    if (!provider) throw new AppError('KYC_REGION_UNSUPPORTED', 'Identity verification is not available in your country yet.', 422);
    return provider;
  }

  /** The provider that signs incoming webhooks for a given path segment. */
  paymentByName(name: string): PaymentProvider | null {
    return this.payments.name === name ? this.payments : null;
  }
}
