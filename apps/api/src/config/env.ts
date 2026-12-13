import { z } from 'zod';

const bool = z.enum(['true', 'false']).default('false').transform((v) => v === 'true');

const envSchema = z
  .object({
    // No default: a deploy that forgets APP_ENV must not silently run with local (insecure) settings.
    APP_ENV: z.enum(['local', 'test', 'staging', 'production']),
    PORT: z.coerce.number().default(4100),
    DATABASE_URL: z.string().url(),
    DATABASE_SSL: bool,
    REDIS_URL: z.string().url(),
    WEB_ORIGIN: z.string().url(),
    SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
    DATA_ENCRYPTION_KEY: z
      .string()
      .refine((v) => Buffer.from(v, 'base64').length === 32, 'DATA_ENCRYPTION_KEY must be 32 bytes, base64 encoded'),
    ADMIN_EMAIL: z.string().email().optional(),
    ADMIN_PASSWORD: z.string().min(12).optional(),
    COOKIE_DOMAIN: z.string().optional(),
    /** Shared with the web host so the API can trust the visitor address it forwards (see proxy-client-ip.ts). */
    PROXY_SECRET: z.string().min(32, 'PROXY_SECRET must be at least 32 characters').optional(),
    PAYMENT_PROVIDER: z.enum(['paystack', 'noop']).default('paystack'),
    PAYSTACK_SECRET_KEY: z.string().optional(),
    PAYSTACK_PREFERRED_BANK: z.string().default('test-bank'),
    KYC_PROVIDER: z.enum(['dojah', 'noop']).default('dojah'),
    DOJAH_APP_ID: z.string().optional(),
    DOJAH_SECRET_KEY: z.string().optional(),
    DOJAH_BASE_URL: z.string().url().default('https://sandbox.dojah.io'),
    MAIL_PROVIDER: z.enum(['resend', 'log']).default('resend'),
    RESEND_API_KEY: z.string().optional(),
    MAIL_FROM: z.string().default('PaySplit <onboarding@resend.dev>'),
    SENTRY_DSN: z.string().optional(),
    RUN_JOBS: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
    MAX_TRANSFER_KOBO: z.coerce.number().int().default(500_000_000),
    DAILY_TRANSFER_LIMIT_KOBO: z.coerce.number().int().default(1_000_000_000),
  })
  .superRefine((env, ctx) => {
    if (env.PAYMENT_PROVIDER === 'paystack' && !env.PAYSTACK_SECRET_KEY)
      ctx.addIssue({ code: 'custom', path: ['PAYSTACK_SECRET_KEY'], message: 'required when PAYMENT_PROVIDER=paystack' });
    if (env.KYC_PROVIDER === 'dojah' && (!env.DOJAH_APP_ID || !env.DOJAH_SECRET_KEY))
      ctx.addIssue({ code: 'custom', path: ['DOJAH_SECRET_KEY'], message: 'DOJAH_APP_ID and DOJAH_SECRET_KEY are required when KYC_PROVIDER=dojah' });
    if (env.MAIL_PROVIDER === 'resend' && !env.RESEND_API_KEY)
      ctx.addIssue({ code: 'custom', path: ['RESEND_API_KEY'], message: 'required when MAIL_PROVIDER=resend' });
    if (env.APP_ENV === 'production') {
      if (env.PAYMENT_PROVIDER === 'noop' || env.KYC_PROVIDER === 'noop' || env.MAIL_PROVIDER === 'log')
        ctx.addIssue({ code: 'custom', path: ['APP_ENV'], message: 'production refuses noop/log providers' });
    }
  });

export type Env = z.infer<typeof envSchema>;

let cached: Env | undefined;

/** Validates process.env once at boot. The app refuses to start with missing or invalid configuration. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  if (cached && source === process.env) return cached;
  // Treat blank lines in .env files (KEY=) as unset.
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== ''));
  const parsed = envSchema.safeParse(cleaned);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${lines}`);
  }
  if (source === process.env) cached = parsed.data;
  return parsed.data;
}

export const ENV = Symbol('ENV');
