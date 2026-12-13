import { ValueTransformer } from 'typeorm';

/** Postgres bigint comes back as a string; kobo amounts stay well inside Number.MAX_SAFE_INTEGER. */
export const bigintToNumber: ValueTransformer = {
  to: (v: number | null | undefined) => v,
  from: (v: string | null) => (v === null || v === undefined ? v : Number(v)),
};
