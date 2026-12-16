# PaySplit — Tool-Choice Writeup

This writeup outlines the languages, frameworks, data stores, third-party sandboxes, and hosting platforms selected for PaySplit, along with the reasoning and trade-offs behind each choice.

## 1. Monorepo, Language & Shared Contracts

- **TypeScript (5.8) + `pnpm` (10) + Turborepo (2.5):**
  Using TypeScript across the backend, frontend, and shared packages keeps types aligned from database entities to form inputs. `pnpm` workspaces enforce strict dependency boundaries, while Turborepo coordinates `build`, `typecheck`, and `test` pipelines.
- **Zod (`packages/contracts`):**
  All request/response schemas, enums, date helpers, and integer-kobo math live in `@paysplit/contracts`. NestJS validation (`ZodPipe`), Next.js forms (`useForm`), and the generated OpenAPI specification (`z.toJSONSchema` in `apps/api/src/bootstrap.ts`) all read from the same Zod definitions so validation, UI types, and `/docs` stay in sync.

## 2. Backend & Data Layer

- **NestJS 11 (Express) + TypeORM (0.3):**
  NestJS gives the backend a clean modular structure (`auth`, `onboarding`, `destinations`, `splits`, `activity`, `support`, `admin`) separated from shared infrastructure (`core/`, `providers/`). TypeORM with explicit forward-only SQL migrations (`apps/api/src/database/migrations/`) provides direct control over `FOR UPDATE` row locking, `bigint` kobo columns, unique indexes, and double-entry ledger invariants.
- **PostgreSQL 16 (Neon in production, Docker locally):**
  Financial state requires ACID guarantees—atomic double-entry ledger postings, database-backed `Idempotency-Key` claiming, unique provider event deduplication, and one-split-run-per-salary-payment constraints. Neon provides serverless Postgres on a free tier.
- **Redis 7 + BullMQ (5.56) (Upstash in production, Docker locally):**
  Processing Paystack webhooks, dispatching bank transfers with exponential backoff, reconciling `UNCONFIRMED` payouts, sweeping unsplit deposits, and running scheduled payday reminders/monthly summaries all rely on durable retries and cron scheduling. BullMQ handles these reliably on Redis, which also backs `@nestjs/throttler` rate limiting.

## 3. Frontend

- **Next.js 15 (App Router) + React 19 + Tailwind CSS 4:**
  The Next.js App Router proxies `/api/*` requests on the server so the browser never handles raw API tokens—sessions remain in `httpOnly` cookies (`ps_session`). Tailwind CSS 4 and self-hosted `.woff2` fonts (`next/font/local`) keep styling fast, consistent, and independent of external font CDNs.
- **SWR + Recharts + Lucide React:**
  SWR manages client-side caching and revalidation, Recharts renders dashboard and admin charts, and Lucide React provides lightweight icons.

## 4. Third-Party Sandboxes & Security

All external integrations sit behind vendor-agnostic interfaces in `apps/api/src/providers/ports.ts` (`PaymentProvider`, `VerificationProvider`, `MailProvider`) with a region router (`ProvidersService`) and `noop`/`log` adapters for offline local runs.

- **Payments — Paystack (Test Mode):**
  Supports Nigerian Dedicated Virtual Accounts (DVAs) for salary collection, bank account resolution, transfer recipients, outbound transfers, and HMAC-SHA512 signed webhooks—with no real money moved.
- **KYC — Dojah (Sandbox):**
  Provides Nigerian BVN/NIN identity lookup plus selfie liveness and face-match APIs in a free sandbox (`sandbox.dojah.io`).
- **Transactional Email — Resend (Free Tier) & SMTP:**
  Handles verification codes, password resets, split/transfer alerts, and monthly summaries, with a `log` fallback locally.
- **Security & Reporting:**
  - **Argon2 (`@node-rs/argon2`)** for password hashing and **AES-256-GCM** (`DATA_ENCRYPTION_KEY`) for encrypting identity numbers at rest.
  - **Helmet + CSRF header (`X-Requested-With: paysplit`) + `@nestjs/throttler`** for transport, CSRF, and rate-limit protection.
  - **PDFKit** for server-generated transaction receipts and CSV/PDF account statements without headless-browser overhead.
  - **Pino (`nestjs-pino`) + Sentry (`@sentry/nestjs`)** for structured logging and error tracking.
- **Testing — Vitest (3.2) + Supertest:**
  Fast TypeScript test runner for both unit specs (allocation math, transfer references, Paystack contract tests, env validation, ledger safe-integer checks) and PostgreSQL-backed e2e suites.

## 5. Hosting (Free Tiers)

- **Web:** Vercel (`apps/web`, `https://paysplit-henna.vercel.app`)
- **API & BullMQ Worker:** Render (`https://paysplit-bi60.onrender.com`, running `cd apps/api && node dist/migrate.js && node dist/main.js`)
- **Database:** Neon Serverless Postgres
- **Queue / Rate Limit:** Upstash Redis
