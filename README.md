# PaySplit

PaySplit takes the manual work out of payday. Every verified user gets a dedicated virtual bank account for their salary; the moment a deposit lands, PaySplit runs their configured split rules in priority order—funding internal savings wallets and sending bank transfers to beneficiaries—while keeping whatever is left in the salary account.

- **Web App:** https://paysplit-henna.vercel.app
- **API Server:** https://paysplit-bi60.onrender.com (Swagger UI at `/docs`, health check at `/health`)
- **Admin Portal:** https://paysplit-henna.vercel.app/admin/sign-in
- **Demo Video:** https://drive.google.com/file/d/1XC2znVHinwzeVUH7ZJj1IFEzHwRjHA0K/view?usp=sharing
- **Architecture & Tool Choices:** [TOOL_CHOICE.md](TOOL_CHOICE.md)

> **Sandbox Mode:** All payments and identity checks run against **Paystack Test Mode** and the **Dojah Sandbox**. No real money moves.

![PaySplit Landing Page](.github/screenshots/landing.jpg)

---

## What It Does

- **Dedicated Salary Account:** Once KYC is approved, PaySplit provisions a virtual collection account (Paystack DVA) for incoming salary deposits.
- **Priority-Based Split Engine:** Supports both fixed-amount (`FIXED`) and percentage (`PERCENT`) rules ordered by priority (1–10), with creation-time tie-breaking, integer-kobo math, and automatic skipping (with recorded reasons) if remaining funds are too low.
- **Double-Entry Ledger:** Every naira moved is recorded as a balanced transaction whose signed kobo entries sum to zero. Account rows are locked (`FOR UPDATE`) during writes, and balances are always derived from ledger history.
- **Idempotency & Safe Retries:**
  - Incoming webhooks are verified with HMAC-SHA512 over the raw request body and deduplicated by provider event key.
  - Each salary deposit can trigger at most one split run.
  - Manual actions (`POST /splits/run-now` and `POST /wallets/:id/withdraw`) require an `Idempotency-Key` claimed in PostgreSQL before any money moves.
  - Timed-out payouts stay `UNCONFIRMED` until reconciled with Paystack; confirmed failures or reversals automatically refund the salary account.
- **KYC Gating:** Nigerian BVN/NIN verification and selfie liveness checks (via Dojah) must pass before users can activate split rules, trigger payouts, or withdraw from wallets.
- **Receipts, Statements & Audit Trail:** Downloadable PDF receipts (`GET /transactions/:id/receipt.pdf`), CSV/PDF account statements (`GET /statements`), full JSON data export (`GET /me/export`), and an append-only audit log.
- **Admin Operations:** Review KYC submissions, manage users, inspect split runs and transfers, view reconciliation reports (`/admin/reconciliation`), track PRD metrics (`/admin/metrics`), and trigger sandbox test pay-ins.

---

## How Money Moves

```
Paystack DVA Credit
   │  Webhook (HMAC-SHA512 verified on raw body)
   ▼
provider_events (deduped by event key) ──► salary_payments (1 per event)
   │
   ▼  BullMQ job (at most 1 split run per salary payment)
Split Engine (priority order) ──► Wallet Credit (double-entry ledger)
                              └─► Bank Payout   (Paystack transfer)
                                       │
                  transfer.success / failed / reversed webhooks
                  + background sweep reconciling UNCONFIRMED transfers
```

### Provider Abstractions

External services sit behind clean interfaces in `apps/api/src/providers/ports.ts`, keeping business logic independent of any specific vendor SDK:

| Domain | Interface | Production / Sandbox Adapter | Local / Test Adapter |
|---|---|---|---|
| Payments & DVAs | `PaymentProvider` | `PaystackPaymentProvider` | `NoopPaymentProvider` |
| Identity & Liveness | `VerificationProvider` | `DojahVerificationProvider` | `NoopVerificationProvider` |
| Email Delivery | `MailProvider` | `ResendMailProvider` / SMTP | `LogMailProvider` |

---

## Screenshots

| Dashboard | Split Rules |
|---|---|
| ![Dashboard](.github/screenshots/dashboard.jpg) | ![Split rules](.github/screenshots/rules.jpg) |

| Split Runs | Run Breakdown |
|---|---|
| ![Splits](.github/screenshots/splits.jpg) | ![Split detail](.github/screenshots/split-detail.jpg) |

| Transactions | Wallets & Beneficiaries |
|---|---|
| ![Transactions](.github/screenshots/transactions.jpg) | ![Destinations](.github/screenshots/destinations.jpg) |

| Admin Operations | Mobile View (390px) |
|---|---|
| ![Admin split runs](.github/screenshots/admin-runs.jpg) | <img src=".github/screenshots/phone-split-detail.jpg" width="260" alt="Split detail on mobile"> |

---

## Project Layout

```
apps/
  api/                  NestJS 11, TypeORM, BullMQ, PostgreSQL, Redis
    src/common/         Encryption (AES-256-GCM, HMAC), pagination, error filter, Zod pipe
    src/config/         Zod-validated env loader (auto-loads .env locally)
    src/core/           Double-entry ledger, transactions, idempotency, BullMQ jobs, audit, mail
    src/database/       TypeORM DataSource, forward-only migrations, admin seeding
    src/entities/       TypeORM entity definitions
    src/modules/        auth, onboarding, destinations, splits, activity, support, admin
    src/providers/      Paystack, Dojah, Resend, and noop/log adapters
    test/               PostgreSQL-backed end-to-end test suites
  web/                  Next.js 15 (App Router), React 19, Tailwind CSS 4
    app/                Landing page, auth flows, user workspace, and /admin console
    components/         Shared UI components, modals, and screens
    e2e/                Route and HTTP smoke tests
packages/
  contracts/            Shared Zod schemas, enums, date helpers, and integer-kobo math
```

---

## Running Locally

### Requirements

- **Node.js** 22+
- **pnpm** 10+
- **Docker** (for PostgreSQL 16 and Redis 7)

### Setup Steps

1. **Install workspace packages:**
   ```bash
   pnpm install
   ```

2. **Boot PostgreSQL (`localhost:55440`) and Redis (`localhost:6390`):**
   ```bash
   docker compose up -d
   ```

3. **Create your `.env` files:**
   ```bash
   cp apps/api/.env.example apps/api/.env
   cp apps/web/.env.example apps/web/.env.local
   ```
   Fill in `SESSION_SECRET` and `DATA_ENCRYPTION_KEY` in `apps/api/.env` (see `.env.example` for `openssl` commands). To run offline without external sandbox keys, set:
   ```env
   PAYMENT_PROVIDER=noop
   KYC_PROVIDER=noop
   MAIL_PROVIDER=log
   ```
   You can also set `ADMIN_EMAIL` and `ADMIN_PASSWORD` to seed an admin account during migration.

4. **Apply database migrations:**
   ```bash
   pnpm --filter @paysplit/api db:migrate
   ```

5. **Start the dev servers:**
   ```bash
   pnpm dev
   ```
   - **Web:** `http://localhost:3100`
   - **API:** `http://localhost:4100` (Swagger UI at `/docs`)

---

## Running Tests

```bash
pnpm typecheck
pnpm test
```

- **Contracts (`packages/contracts`):** Unit tests for kobo math, phone/date normalization, and Zod schemas.
- **API (`apps/api`):**
  - **Unit specs:** Allocation math, transfer references, Paystack adapter contract tests, env validation, ledger safe-integer checks, Redis fail-fast behavior, session handling, admin filters, avatar validation, and proxy IP middleware.
  - **E2E suites (PostgreSQL):** Duplicate/concurrent webhooks, split run uniqueness, idempotency replay, ledger balance invariants, transfer failure/reversal races, concurrent wallet withdrawals, KYC gating, and migration-entity parity.
- **Web (`apps/web`):** App Router route and HTTP smoke checks (`apps/web/e2e/smoke.mjs`).

---

## Deployment

| Component | Host | Configuration |
|---|---|---|
| Web | Vercel | Root directory `apps/web`; set `API_URL` and optional `PROXY_SECRET` |
| API + Worker | Render | Start command: `cd apps/api && node dist/migrate.js && node dist/main.js` |
| Database | Neon Postgres | Migrations run automatically before the API boots |
| Queue / Rate Limit | Upstash Redis | Powers BullMQ background jobs and `@nestjs/throttler` |

Point your Paystack webhook URL to `https://paysplit-bi60.onrender.com/webhooks/payments/paystack` (or `https://paysplit-henna.vercel.app/api/webhooks/payments/paystack`).
