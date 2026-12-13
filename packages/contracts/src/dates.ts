export const APP_TIME_ZONE = 'Africa/Lagos';

export function formatDate(iso: string | Date, withTime = false): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: APP_TIME_ZONE,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    ...(withTime ? { hour: 'numeric', minute: '2-digit', hour12: true } : {}),
  }).format(d);
}

/** Next expected salary date for a day-of-month (clamped to month end). Estimate only, never triggers a split. */
export function nextSalaryDate(day: number, from: Date = new Date()): Date {
  const make = (y: number, m: number) => {
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return new Date(Date.UTC(y, m, Math.min(day, last)));
  };
  const today = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  const thisMonth = make(today.getUTCFullYear(), today.getUTCMonth());
  return thisMonth >= today ? thisMonth : make(today.getUTCFullYear(), today.getUTCMonth() + 1);
}
