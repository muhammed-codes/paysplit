import type { Paginated } from '@paysplit/contracts';

export function paginate<T>(items: T[], total: number, page: number, pageSize: number): Paginated<T> {
  return { items, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

/** Escapes LIKE wildcards so user search text is matched literally. */
export const likeEscape = (s: string) => `%${s.replace(/[\\%_]/g, (m) => '\\' + m)}%`;

/** TypeORM's postgres driver returns [rows, affected] for UPDATE ... RETURNING and rows for SELECT. */
export function returnedRows<T = Record<string, any>>(res: unknown): T[] {
  if (Array.isArray(res) && res.length === 2 && Array.isArray(res[0]) && typeof res[1] === 'number') return res[0] as T[];
  return Array.isArray(res) ? (res as T[]) : [];
}
