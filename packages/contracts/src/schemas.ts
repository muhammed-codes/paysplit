import { z } from 'zod';

/** YYYY-MM-DD that is a real calendar day (rejects 2026-02-31 instead of failing in SQL). */
export const calendarDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD')
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, 'Enter a real date');
import {
  WALLET_COLORS,
  BENEFICIARY_CATEGORIES,
  DESTINATION_TYPES,
  ID_TYPES,
  RULE_METHODS,
  SUPPORT_CATEGORIES,
  WALLET_CATEGORIES,
} from './enums';

const name = z.string().trim().min(2, 'Use at least 2 characters').max(120, 'Use at most 120 characters');
const email = z.string().trim().toLowerCase().email('Enter a valid email address').max(254);
const password = z
  .string()
  .min(8, 'Use at least 8 characters')
  .max(128)
  .regex(/[A-Za-z]/, 'Include a letter')
  .regex(/\d/, 'Include a number');
/** Nigerian mobile number to the stored 11-digit form: spaces/dashes dropped, +234 or 234 becomes 0. */
export function normalisePhone(raw: string): string | null {
  const v = raw.replace(/[\s-]/g, '').replace(/^\+?234(?=\d{10}$)/, '0');
  return /^0\d{10}$/.test(v) ? v : null;
}

const code = z.string().regex(/^\d{6}$/, 'Enter the 6-digit code');

const kobo = z.number().int().positive().max(1_000_000_000_00);
const uuid = z.string().uuid();

/** Sign-up takes no password (per the design): the password is set right after the email code. */
export const registerSchema = z.object({ firstName: name, lastName: name, email });
export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z.object({
  email,
  password: z.string().min(1, 'Enter your password').max(128),
  /** "Remember for 30 days" on the sign-in modal. */
  remember: z.boolean().default(false),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const verifyEmailSchema = z.object({ email, code });
export const resendCodeSchema = z.object({ email });
export const forgotPasswordSchema = z.object({ email });
export const resetPasswordSchema = z
  .object({ email, code, password, confirmPassword: z.string() })
  .refine((v) => v.password === v.confirmPassword, { path: ['confirmPassword'], message: 'Passwords do not match' });
export const setPasswordSchema = z
  .object({ password, confirmPassword: z.string() })
  .refine((v) => v.password === v.confirmPassword, { path: ['confirmPassword'], message: 'Passwords do not match' });
export type SetPasswordInput = z.infer<typeof setPasswordSchema>;
export const changePasswordSchema = z.object({ currentPassword: z.string().min(1).max(128), newPassword: password });

export const profileSchema = z.object({
  country: z.literal('NG', { message: 'Only Nigeria is available right now' }).optional(),
  phoneNumber: z
    .string()
    .transform((v) => normalisePhone(v) ?? v)
    .pipe(z.string().regex(/^0\d{10}$/, 'Enter a valid Nigerian mobile number'))
    .optional(),
  expectedSalaryDay: z.number().int().min(1).max(31).optional(),
  employerName: z.string().trim().min(2, 'Enter at least 2 characters').max(120).nullable().optional(),
  monthlySalaryKobo: kobo.nullable().optional(),
  emailNotifications: z.boolean().optional(),
});
export type ProfileInput = z.infer<typeof profileSchema>;

/** FR-33: an admin edits their own name and phone. Email is the sign-in identity and stays fixed. */
export const adminProfileSchema = z.object({
  firstName: name,
  lastName: name,
  phoneNumber: z
    .string()
    .transform((v) => normalisePhone(v) ?? v)
    .pipe(z.string().regex(/^0\d{10}$/, 'Enter a valid Nigerian mobile number'))
    .nullable(),
});
export type AdminProfileInput = z.infer<typeof adminProfileSchema>;

export const kycIdentitySchema = z.object({
  idType: z.enum(ID_TYPES),
  idNumber: z.string().regex(/^\d{11}$/, 'BVN and NIN are 11 digits'),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').optional(),
});
export type KycIdentityInput = z.infer<typeof kycIdentitySchema>;

export const kycLivenessSchema = z.object({
  /** base64 JPEG without the data: prefix */
  selfieImage: z.string().min(1000, 'Selfie image is missing').max(4_000_000, 'Selfie image is too large'),
  /** Small square thumbnail (base64 JPEG, about 160px) kept as the profile photo. The full selfie is never stored. */
  avatarImage: z.string().max(80_000, 'Profile photo is too large').regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Profile photo is not valid').optional(),
});

export const walletSchema = z.object({
  name,
  category: z.enum(WALLET_CATEGORIES),
  targetKobo: kobo.nullable().optional(),
  description: z.string().trim().max(500).nullable().optional(),
  color: z.enum(WALLET_COLORS).nullable().optional(),
});
export type WalletInput = z.infer<typeof walletSchema>;

export const walletWithdrawSchema = z.object({ amountKobo: kobo });

export const resolveAccountSchema = z.object({
  bankCode: z.string().min(2).max(10),
  accountNumber: z.string().regex(/^\d{10}$/, 'Account numbers are 10 digits'),
});

export const beneficiarySchema = resolveAccountSchema.extend({
  name,
  category: z.enum(BENEFICIARY_CATEGORIES),
  narration: z.string().trim().max(100).nullable().optional(),
});
export type BeneficiaryInput = z.infer<typeof beneficiarySchema>;
export const beneficiaryUpdateSchema = z.object({
  name: name.optional(),
  category: z.enum(BENEFICIARY_CATEGORIES).optional(),
  narration: z.string().trim().max(100).nullable().optional(),
});

export const ruleSchema = z
  .object({
    name,
    destinationType: z.enum(DESTINATION_TYPES),
    destinationId: uuid,
    method: z.enum(RULE_METHODS),
    /** kobo for FIXED, basis points (1% = 100) for PERCENT */
    value: z.number().int().positive(),
    priority: z.number().int().min(1).max(10),
  })
  .refine((v) => v.method !== 'PERCENT' || v.value <= 10_000, { path: ['value'], message: 'A percentage cannot exceed 100%' });
export type RuleInput = z.infer<typeof ruleSchema>;

export const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(),
});

export const transactionQuerySchema = listQuerySchema.extend({
  kind: z.string().optional(),
  status: z.string().optional(),
  walletId: uuid.optional(),
  beneficiaryId: uuid.optional(),
  direction: z.enum(['in', 'out']).optional(),
  from: calendarDate.optional(),
  to: calendarDate.optional(),
});

export const adminTestPayInSchema = z.object({ userId: uuid, amountKobo: kobo, narration: z.string().max(100).optional() });
export const adminKycDecisionSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED', 'ACTION_REQUIRED']),
  reason: z.string().trim().min(5, 'Give a reason of at least 5 characters').max(300),
});

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface ApiError {
  code: string;
  message: string;
  fields?: Record<string, string>;
}

/** A signed-in user's message to support (Settings → Contact support). */
export const supportRequestSchema = z.object({
  category: z.enum(SUPPORT_CATEGORIES),
  message: z.string().trim().min(10, 'Tell us a little more (at least 10 characters)').max(2000, 'Keep it under 2,000 characters'),
});
export type SupportRequestInput = z.infer<typeof supportRequestSchema>;

/** Reporting window for the admin success metrics (PRD 4.2). */
export const METRIC_WINDOWS = ['7', '30', '90', 'all'] as const;
export const metricsQuerySchema = z.object({ window: z.enum(METRIC_WINDOWS).default('30') });
export type MetricWindow = (typeof METRIC_WINDOWS)[number];

export interface Metric {
  key: string;
  name: string;
  /** What is counted, in plain words, so the number can be checked by hand. */
  definition: string;
  /** Who acts when it moves. */
  owner: string;
  kind: 'rate' | 'count';
  numerator: number;
  denominator: number;
  /** Percentage 0–100 for rates (null when there is nothing to measure yet); the count for counts. */
  value: number | null;
  /** Lower is better for failure, duplicate and support metrics. */
  goodWhen: 'higher' | 'lower';
  breakdown?: Record<string, number>;
}
export interface MetricsReport {
  window: MetricWindow;
  since: string | null;
  generatedAt: string;
  metrics: Metric[];
}
