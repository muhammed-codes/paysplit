/**
 * Paystack transfer reference: lowercase a-z, 0-9, "-" and "_" only, at least 16 characters
 * (https://paystack.com/docs/api/transfer/#initiate). Upper-case references are rejected as illegal.
 */
export function transferReference(runId: string, position: number, now: number = Date.now()): string {
  return `ps-${runId.slice(0, 8)}-${position}-${now.toString(36)}`.toLowerCase();
}

export const PAYSTACK_REFERENCE = /^[a-z0-9_-]{16,}$/;
