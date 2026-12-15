# PaySplit

**Automated salary routing for salaried earners.**

PaySplit assigns each verified user a dedicated virtual collection account. When salary lands, active split rules execute deterministically in priority order—allocating fixed amounts or percentages into internal savings wallets and external bank beneficiaries, while keeping any unallocated remainder in the salary account.

- **Tool-Choice Writeup:** [TOOL_CHOICE.md](TOOL_CHOICE.md)
- **API Documentation (local):** `http://localhost:4100/docs` (OpenAPI JSON at `/docs/openapi.json`)
- **Health Check:** `http://localhost:4100/health`
- **Admin Console:** `/admin/sign-in`

> **Sandbox Notice:** Payments and identity verification integrate with **Paystack (Test Mode)** and **Dojah (Sandbox)**. No real funds are moved.

![PaySplit Landing Page](.github/screenshots/landing.jpg)

---

## Key Capabilities

- **Dedicated Collection Account:** Verified users receive a virtual bank account provisioned via Paystack DVA.
- **Deterministic Split Engine:** Supports `FIXED` and `PERCENT` rules ordered by priority (1–10) with creation-time tie-breaking, safe-integer kobo arithmetic, and automatic skip-with-reason when remaining funds are insufficient.
- **Double-Entry Ledger:** Every financial movement posts balanced debit/credit entries in integer minor units (`kobo`). Balances are locked (`FOR UPDATE`) during mutations and derived from ledger entries.
- **Idempotency & Failure Recovery:**
  - Webhooks are verified via HMAC-SHA512 on raw request bodies and deduplicated by provider event key.
  - Each salary payment triggers at most one split run.
  - Manual `POST /splits/run-now` and `POST /wallets/:id/withdraw` require an `Idempotency-Key` claimed in PostgreSQL before execution.
  - Unconfirmed transfers remain `UNCONFIRMED` and are reconciled against the provider before any retry or refund; failed or reversed payouts automatically credit funds back to the salary account.
- **KYC-Gated Disbursements:** Nigerian BVN/NIN lookup and selfie liveness verification (via Dojah) gate rule activation, payouts, and wallet withdrawals.
- **Statements, Receipts & Auditability:** Server-generated PDF receipts (`GET /transactions/:id/receipt.pdf`), CSV/PDF statements (`GET /statements`), JSON data export (`GET /me/export`), and an append-only audit log.
- **Admin Operations Console:** User & KYC review, split run and transfer monitoring, reconciliation reporting (`/admin/reconciliation`), PRD metrics (`/admin/metrics`), and sandbox test pay-ins.

---

## Architecture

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
                  + periodic sweep reconciling UNCONFIRMED transfers
```

### Provider-Agnostic Ports

Third-party integrations sit behind interfaces in `apps/api/src/providers/ports.ts` so domain services remain decoupled from vendor SDKs:

| Capability | Port | Production Adapter | Local / Test Adapter |
|---|---|---|---|
| Payments & DVAs | `PaymentProvider` | `PaystackPaymentProvider` | `NoopPaymentProvider` |
| Identity & Liveness | `VerificationProvider` | `DojahVerificationProvider` | `NoopVerificationProvider` |
| Transactional Email | `MailProvider` | `ResendMailProvider` / SMTP | `LogMailProvider` |

---

## Product Screens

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

## Repository Structure

```
apps/
  api/                  NestJS 11, TypeORM, BullMQ, PostgreSQL, Redis
    src/common/         Crypto (AES-256-GCM, HMAC), pagination, exception filter, Zod pipe
    src/config/         Zod-validated environment loader (auto-loads .env locally)
    src/core/           Double-entry ledger, transactions, idempotency, BullMQ jobs, audit, mail
    src/database/       TypeORM DataSource, forward-only migrations, admin seeding
    src/entities/       TypeORM entities
    src/modules/        auth, onboarding, destinations, splits, activity, support, admin
    src/providers/      Paystack, Dojah, Resend, and noop/log adapters
    test/               PostgreSQL-backed e2e test suites
  web/                  Next.js 15 (App Router), React 19, Tailwind CSS 4
    app/                Landing, auth flows, app routes, and /admin console
    components/         Shared UI primitives, modals, and screens
    e2e/                Route and HTTP smoke checks
packages/
  contracts/            Shared Zod schemas, enums, date utilities, and kobo arithmetic
```

---

## Local Development

### Prerequisites

- **Node.js** 22+
- **pnpm** 10+
- **Docker** (for PostgreSQL 16 and Redis 7)

### Setup

1. **Install dependencies:**
   ```bash
   pnpm install
   ```

2. **Start PostgreSQL (`localhost:55440`) and Redis (`localhost:6390`):**
   ```bash
   docker compose up -d
   ```

3. **Configure environment variables:**
   ```bash
   cp apps/api/.env.example apps/api/.env
   cp apps/web/.env.example apps/web/.env.local
   ```
   Generate `SESSION_SECRET` and `DATA_ENCRYPTION_KEY` in `apps/api/.env` (see `.env.example` for `openssl` commands). For offline/local development without external keys, set:
   ```env
   PAYMENT_PROVIDER=noop
   KYC_PROVIDER=noop
   MAIL_PROVIDER=log
   ```
   Optionally set `ADMIN_EMAIL` and `ADMIN_PASSWORD` to seed an admin account during migration.

4. **Run database migrations:**
   ```bash
   pnpm --filter @paysplit/api db:migrate
   ```

5. **Start the development servers:**
   ```bash
   pnpm dev
   ```
   - **Web:** `http://localhost:3100`
   - **API:** `http://localhost:4100` (Swagger UI at `/docs`)

---

## Testing & Verification

```bash
pnpm typecheck
pnpm test
```

- **Contracts (`packages/contracts`):** Unit tests for kobo arithmetic, phone/date normalization, and Zod schemas.
- **API (`apps/api`):**
  - **Unit tests:** Allocation engine, transfer references, Paystack adapter contract tests, environment validation, ledger safe-integer checks, Redis fail-fast behavior, session handling, admin filters, avatar validation, and proxy IP middleware.
  - **E2E tests (PostgreSQL):** Duplicate/concurrent webhooks, split run uniqueness, idempotency replay, ledger balance invariants, transfer failure/reversal races, concurrent wallet withdrawals, KYC gating, and migration-entity parity.
- **Web (`apps/web`):** App Router route and HTTP smoke checks (`apps/web/e2e/smoke.mjs`).

---

## Deployment

| Service | Platform | Notes |
|---|---|---|
| Web | Vercel | Root directory `apps/web`; set `API_URL` and `PROXY_SECRET` |
| API + Worker | Render | Start command: `node dist/migrate.js && node dist/main.js` |
| Database | Neon Postgres | Migrations run automatically on startup |
| Queue / Rate Limit | Redis | Backs BullMQ workers and `@nestjs/throttler` |

Configure your Paystack webhook URL to `<api-url>/webhooks/payments/paystack` (or `<web-url>/api/webhooks/payments/paystack`).
