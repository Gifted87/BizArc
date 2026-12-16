# BizArc — Autonomous Treasury & Financial Operations Platform

BizArc is a multi-tenant treasury, payables, and yield management platform built with TypeScript, PostgreSQL, Solidity smart contracts, Circle Developer-Controlled Wallets, and a React + Vite + Wagmi web console. The app is configured for Arc Testnet by default.

---

## Core Architecture & Capabilities

- **Clean Empty Tenant Provisioning**: New organizations start with `0` accounts, `0` vendors, and `0` liabilities—supporting sole proprietorships, LLCs, corporations, partnerships, and foundations alike without hardcoded presets or payroll assumptions.
- **5-Step PostgreSQL-Persisted Onboarding**:
  1. **Organization & Posture** — Legal entity structure, runway horizon, safety buffer multiplier, and yield sweep guardrails.
  2. **Accounts & Funding** — Interactive operating account creation with account caps and floors, per-account Circle Developer-Controlled Wallet provisioning, and account-specific funding instructions.
  3. **Liabilities & Automation Rules** — Recurring vendor obligations attached per operating account with embedded **Liability & Invoice Automation Math** (expected baseline, price-creep tolerance %, auto-pay ceiling, pre-flight recall lead time, early-pay discount %, 3-way match, and payee-change auto-freeze).
  4. **Approver & Yield Vault** — EIP-712 hardware/EOA signing approver registration and smart contract vault binding.
  5. **Review & Activate** — Persisted summary with live balance refresh and atomic ledger genesis activation.
- **USYC Yield & Dynamic Liquidity Recall**: Continuous surplus sweeping into ERC-4626 tokenized treasury vaults with automated pre-flight recalls ahead of scheduled obligations, reconciled into **Total Balance**, **Available Cash**, and **Earning Yield (USYC)**.
- **Circle Wallet Vendor Payouts**: All automated and manual vendor payouts are USDC transfers from the paying organization's Circle Developer-Controlled Wallet on Arc. Funding methods are handled separately as deposits into accounts. Waterfall funding transfers between Circle-managed account wallets before the vendor payout. Unsupported legacy payout endpoints are disabled.
- **Two-Layer Authorization**: Policy enforcement and human approval (SPRS) gate account movements and payouts.
- **Email Account Security**: Password signups require email verification. Users can request a single-use password reset link; existing sessions are invalidated after a password reset.
- **Organization LLM Setup**: Real organizations require a configured LLM provider. Simulated LLM behavior is reserved for the seeded demo tenant.
- **Cryptographic Double-Entry Audit**: PostgreSQL master journal with sequential SHA-256 hash chaining, emergency circuit breaker controls, RBAC team management, and scoped tenant API keys.

---

## Repository Layout

- `src/` — Backend TypeScript core (daemon, HTTP ingress & domain routers, PostgreSQL repositories, orchestration state machines, LLM agents, payment rails, Circle custody wallets, and security primitives).
- `contracts/` — Solidity smart contracts (`CentralTreasuryYieldVault`, `DisbursalVault`, `MockUSYCVault`) and compiled ABI exports in `src/contracts/artifacts.ts`.
- `database/` — PostgreSQL base schema (`schema.sql`) and incremental SQL migrations (`migrations/`).
- `config/` — Network configuration and dynamic policy baseline (`business_policy.yaml`).
- `scripts/` — Server startup (`startServer.ts`), Solidity compilation (`compileContracts.ts`), contract deployment (`deployContracts.ts`), and optional demo tenant seeding (`seedDemo.ts`).
- `frontend/` — React 19 + TypeScript + Vite + Wagmi SPA (see [frontend/README.md](frontend/README.md)).
- `tests/` — Vitest security invariant tests (`tests/securityInvariants.test.ts`) and integration suites.
- `docs/` — Technical specifications and architecture guides (see [docs/README.md](docs/README.md)).

---

## Requirements

- **Node.js** (v20+ recommended) and **npm**
- **PostgreSQL** (local or Docker)
- Optional integrations depending on enabled flows:
  - **Arc Testnet RPC** and deployed vault addresses (`ARC_RPC_URL`, `CENTRAL_TREASURY_VAULT_ADDRESS`, `DISBURSAL_VAULT_ADDRESS`)
  - **Circle Developer-Controlled Wallets** (`CIRCLE_API_KEY`, `CIRCLE_ENTITY_SECRET`); Circle credentials are required to provision managed accounts and execute payouts.
  - **Live LLM Provider** (`OPENROUTER_API_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, or `LLM_API_KEY`)

---

## Quick Start (Local Development)

### 1. Install Dependencies & Configure Environment

```bash
npm install
cp .env.production.example .env
```

Configure `DATABASE_URL` (or `PGHOST`/`PGPORT`/`PGDATABASE`/`PGUSER`/`PGPASSWORD`), `JWT_SECRET`, `ENCRYPTION_KEY`, and Circle Developer-Controlled Wallet credentials in `.env`. Arc Testnet uses chain ID `5042002` and RPC URL `https://rpc.testnet.arc.io`. Never commit `.env` or signing keys.

Account signup and recovery email support Resend or SMTP. Configure the provider credentials, a verified `EMAIL_FROM` sender, and the public frontend `APP_BASE_URL`; signup remains blocked until these are configured. New password accounts must verify their email before they can sign in. Password reset links expire after one hour and verification links after 24 hours.

### 2. Run Database Migrations

```bash
npm run migrate
```

*(Optional)* Seed the sample demo organization:

```bash
npm run seed:demo
```

### 3. Build Contracts, Backend & Frontend

```bash
npm run build
cd frontend && npm install && npm run build
```

### 4. Start Backend & Frontend

Backend API & Autonomous Daemon (default `http://localhost:3000`):

```bash
npm start
```

Frontend Vite Dev Server (`http://localhost:5173`, proxies `/api` to `localhost:3000`):

```bash
cd frontend && npm run dev
```

---

## Verification & Testing

```bash
# Backend TypeScript check
npx tsc --noEmit

# Cryptographic, SSRF, TOTP & security invariant tests
npm run test:security

# Full integration suite
npm test

# Frontend type-check & production bundle
cd frontend && npx tsc --noEmit && npm run build
```

---

## Container Packaging

A multi-stage `Dockerfile`, `docker-compose.yml`, and `.env.production.example` are included in the repository root for containerized PostgreSQL + API + static frontend builds.

---

## License

ISC — see `package.json`.
