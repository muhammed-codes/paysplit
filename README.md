# PaySplit

PaySplit splits a salary the moment it lands. Each user gets a dedicated bank account for their salary. When money arrives, their split rules run in priority order. Each rule sends a fixed amount or a percentage to a savings wallet inside PaySplit, or by bank transfer to a beneficiary. Whatever is left stays in the salary account.

- **Web:** https://paysplit-olareign.vercel.app
- **API:** https://paysplit-api-rhe8.onrender.com (OpenAPI docs at `/docs`, health at `/health`)
- **Admin console:** `/admin/sign-in` on the web app
- **Tool-choice writeup:** [TOOL_CHOICE.md](TOOL_CHOICE.md)

Payments and KYC run against **Paystack test mode** and the **Dojah sandbox**. No real money moves.

![Landing page](.github/screenshots/landing.jpg)

## Screens

| Dashboard | Split rules |
|---|---|
| ![Dashboard](.github/screenshots/dashboard.jpg) | ![Split rules](.github/screenshots/rules.jpg) |

| Splits | One split, rule by rule |
|---|---|
| ![Splits](.github/screenshots/splits.jpg) | ![Split detail](.github/screenshots/split-detail.jpg) |

| Transactions | Wallets and beneficiaries |
|---|---|
| ![Transactions](.github/screenshots/transactions.jpg) | ![Destinations](.github/screenshots/destinations.jpg) |

| Admin: split runs | Phone (390px) |
|---|---|
| ![Admin split runs](.github/screenshots/admin-runs.jpg) | <img src=".github/screenshots/phone-split-detail.jpg" width="260" alt="Split detail on a phone"> |

## How it works

```
Paystack (DVA credit)
   │  webhook, HMAC-SHA512 over the raw body
   ▼
provider_events (unique per event id) ──► salary_payments (one per event)
   │
   ▼  BullMQ job, one split run per salary payment (unique index)
split run ── rules in priority order ──► wallet credit   (ledger only)
                                     └─► bank transfer   (Paystack transfer)
                                              │
                         transfer.success / failed / reversed webhooks
                         + a sweep that reconciles UNCONFIRMED transfers
```

- **Double-entry ledger.** Every movement is a ledger transaction whose entries sum to zero. Balances are derived from entries and are never edited directly. Money is stored as integer kobo.
- **Idempotency everywhere money moves.**
  - Webhooks are deduplicated by provider event id.
  - Each salary payment gets at most one split run.
  - Transfer references are unique.
  - "Run split now" requires an `Idempotency-Key`, which is claimed in the database before any work starts.
- **No guessing on timeouts.** A transfer the provider has not confirmed is marked `UNCONFIRMED`. It is re-checked with the provider before anything retries or refunds it. Failed or reversed transfers return their money to the salary account.
- **Ports and adapters.** Payments, KYC and mail sit behind interfaces in `apps/api/src/providers/ports.ts`: Paystack, Dojah and Resend in production, and `noop`/`log` adapters locally. Config is validated at start-up, and production refuses `noop` providers and test keys.
- **Sessions.** The API token lives in an httpOnly cookie. The Next.js app calls the API from the server through `/api/*`, so the browser never holds the token. The session row is checked on every request.

## Repository layout

```
apps/api            NestJS 11, TypeORM, BullMQ, Postgres, Redis
  src/modules       auth, onboarding (KYC + account), destinations, splits, activity, admin
  src/providers     Paystack, Dojah, Resend, noop adapters
  src/migrations    forward-only SQL migrations
  test/             e2e tests against a real Postgres
apps/web            Next.js 15 (App Router), Tailwind 4
packages/contracts  zod schemas shared by the API and the web
```

## Run locally

Requirements: Node 22, pnpm 10 and Docker.

```bash
pnpm install
```

```bash
docker compose up -d
```

This starts Postgres on `localhost:55440` and Redis on `localhost:6390`.

```bash
cp apps/api/.env.example apps/api/.env
```

```bash
cp apps/web/.env.example apps/web/.env.local
```

Fill in `SESSION_SECRET` and `DATA_ENCRYPTION_KEY` (the example file shows how to generate them). Set `PAYMENT_PROVIDER=noop`, `KYC_PROVIDER=noop` and `MAIL_PROVIDER=log` to run without any provider keys.

```bash
pnpm --filter api db:migrate
```

```bash
pnpm dev
```

The API runs on http://localhost:4100 and the web app on http://localhost:3100.

Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` to get an admin account. The migrate step creates the admin, or updates its password on each deploy. It refuses to promote an existing customer account.

## Tests

```bash
pnpm typecheck
```

```bash
pnpm test
```

API tests run with Vitest and cover two levels:
- **Unit tests** for the allocation maths, transfer references, webhook signatures and env validation.
- **e2e tests** against a disposable Postgres database. They cover:
  - duplicate and concurrent webhooks
  - one run per salary payment
  - "run now" replay and races
  - ledger invariants
  - transfer success, failure and reversal races
  - concurrent wallet withdrawals
  - the KYC gate

## Deploy

| Part | Host | Notes |
|---|---|---|
| Web | Vercel | root `apps/web`, env `API_URL` |
| API + worker | Render | start runs `node dist/migrate.js && node dist/main.js` |
| Database | Neon Postgres | migrations run before the server starts |
| Queue | Redis | BullMQ jobs and rate limits |

Secrets live only in the host settings. Set the Paystack webhook URL to `<api>/webhooks/payments/paystack` (or `<web>/api/webhooks/payments/paystack`, which the web app rewrites to the API unchanged).

## Not verified

- Live (non-test) money movement and real bank settlement timing.
- Provider behaviour beyond the Paystack test mode and the Dojah sandbox.
- Real devices beyond browser emulation at 390, 768 and 1280px.
