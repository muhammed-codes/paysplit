/** Money is always an integer number of kobo. These helpers are the only place it is formatted or parsed. */
export function formatNaira(kobo: number, opts: { sign?: boolean } = {}): string {
  const negative = kobo < 0;
  const abs = Math.abs(kobo);
  const naira = Math.floor(abs / 100);
  const rest = abs % 100;
  const body = naira.toLocaleString('en-NG') + (rest ? '.' + String(rest).padStart(2, '0') : '');
  const sign = negative ? '-' : opts.sign && kobo > 0 ? '+' : '';
  return `${sign}₦${body}`;
}

/** Parses "1,250.50" or "1250" naira into kobo. Returns null for anything that is not a valid amount. */
export function parseNairaToKobo(input: string): number | null {
  const clean = input.replace(/[₦,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const [whole, frac = ''] = clean.split('.');
  const kobo = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  return Number.isSafeInteger(kobo) ? kobo : null;
}

/** Percentage stored as basis points (1% = 100). Always rounds down so we never allocate more than the salary. */
export function percentOf(baseKobo: number, basisPoints: number): number {
  return Math.floor((baseKobo * basisPoints) / 10_000);
}

export function formatPercent(basisPoints: number): string {
  const v = basisPoints / 100;
  return `${Number.isInteger(v) ? v : v.toFixed(2)}%`;
}

export function maskAccount(accountNumber: string): string {
  return accountNumber.length <= 4 ? accountNumber : '•••••' + accountNumber.slice(-4);
}
