'use client';
import { useState } from 'react';
import type { z } from 'zod';
import { ApiError, errorMessage } from './api';

/**
 * Validates with the shared zod schema before sending (same rules as the server), then maps server field
 * errors back onto the form. Errors show as a banner and under each field.
 */
export function useForm<S extends z.ZodType>(schema: S) {
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit<R>(values: unknown, send: (data: z.output<S>) => Promise<R>): Promise<R | undefined> {
    if (busy) return undefined; // duplicate submit guard
    setError(null);
    const parsed = schema.safeParse(values);
    if (!parsed.success) {
      const errs: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const k = String(issue.path[0] ?? '_');
        errs[k] ??= issue.message;
      }
      setFieldErrors(errs);
      setError('Please fix the highlighted fields.');
      return undefined;
    }
    setFieldErrors({});
    setBusy(true);
    try {
      return await send(parsed.data);
    } catch (e) {
      if (e instanceof ApiError && e.fields) setFieldErrors(e.fields);
      setError(errorMessage(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  const clearField = (k: string) => fieldErrors[k] && setFieldErrors(({ [k]: _drop, ...rest }) => rest);
  return { submit, fieldErrors, error, busy, setError, clearField };
}
