# BizArc — Autonomous Treasury & Financial Operations Platform

BizArc is a multi-tenant autonomous treasury, payables, and yield management platform built with TypeScript, PostgreSQL, Solidity smart contracts on **Arc L1** (USDC native gas), Circle Developer-Controlled Wallets / CCTP / Mint payment rails, and a React + Vite + Wagmi web console.

---

## Core Architecture & Capabilities

- **Clean Empty Tenant Provisioning**: New organizations start with `0` accounts, `0` vendors, and `0` liabilities—supporting sole proprietorships, LLCs, corporations, partnerships, and foundations alike without hardcoded presets or payroll assumptions.
- **5-Step PostgreSQL-Persisted Onboarding**:
  1. **Organization & Posture** — Legal entity structure, runway horizon, safety buffer multiplier, and yield sweep guardrails.
  2. **Accounts & Funding** — Interactive operating account creation with embedded **Operating Account Caps & Floors** (`minOperatingFloorUsdc`, `safetyBufferRatio`, per-tx/daily/weekly/monthly spend caps, ring-fencing, yield limits), real custody wallet binding (user `0x...` EOA or Circle Developer-Controlled Wallets SDK), and immediate per-account deposit coordinates (Arc L1 USDC, CCTP, Circle Mint FedWire/ACH, Card On-Ramp).
  3. **Liabilities & Automation Rules** — Recurring vendor obligations attached per operating account with embedded **Liability & Invoice Automation Math** (expected baseline, price-creep tolerance %, auto-pay ceiling, pre-flight recall lead time, early-pay discount %, 3-way match, and payee-change auto-freeze).
  4. **Approver & Yield Vault** — EIP-712 hardware/EOA signing approver registration and smart contract vault binding.
  5. **Review & Activate** — Persisted summary with live balance refresh and atomic ledger genesis activation.
- **USYC Yield & Dynamic Liquidity Recall**: Continuous surplus sweeping into ERC-4626 tokenized treasury vaults with automated pre-flight recalls ahead of scheduled obligations, reconciled into **Total Balance**, **Available Cash**, and **Earning Yield (USYC)**.
- **Multi-Rail Settlement & Two-Layer Authorization**: Supports 5 payment rails (`DISBURSAL_VAULT`, `MODULAR_SESSION_KEY`, `ERC3009_AUTHORIZATION`, `GATEWAY_X402`, and `FIAT_PAYOUT`) alongside Layer-1 policy enforcement and Layer-2 EIP-712 Standardized Permission Request (SPRS) human co-signing.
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
  - **Arc L1 RPC** & deployed vault addresses (`ARC_RPC_URL`, `CENTRAL_TREASURY_VAULT_ADDRESS`, `DISBURSAL_VAULT_ADDRESS`)
  - **Circle Developer-Controlled Wallets / Mint** (`CIRCLE_API_KEY`, `CIRCLE_ENTITY_SECRET`, `CIRCLE_WALLET_SET_ID`, `CIRCLE_MINT_FEDWIRE_ROUTING`, `CIRCLE_MINT_FEDWIRE_ACCOUNT`)
  - **Live LLM Provider** (`OPENROUTER_API_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, or `LLM_API_KEY`)

---

## Quick Start (Local Development)

### 1. Install Dependencies & Configure Environment

```bash
npm install
cp .env.production.example .env
```

Configure `DATABASE_URL` (or `PGHOST`/`PGPORT`/`PGDATABASE`/`PGUSER`/`PGPASSWORD`) and your secret keys (`JWT_SECRET`, `ENCRYPTION_KEY`) in `.env`. Never commit `.env` or signing keys.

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
