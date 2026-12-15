# BizArc Technical Documentation

Welcome to the technical documentation for the **BizArc Autonomous Treasury Platform**, built for **Arc L1** (where USDC is the native gas token), Circle custody and payment rails, PostgreSQL persistence, and automated financial operations.

---

## 1. Executive Summary & Core Motivation

Businesses—from sole proprietorships to multi-entity enterprises—maintain balances across disparate wallets, bank accounts, and SaaS vendors. BizArc addresses three core operational problems:

1. **Idle Capital Drag**: Working capital sits idle in zero-yield checking accounts or operational wallets, yet needs instant mobilization when bills come due.
2. **Subscription & Vendor Sprawl**: Recurring SaaS, cloud infrastructure, contractor retainers, and tax obligations grow across accounts without price-creep guardrails or 3-way verification.
3. **Fragmented Liquidity & Routing Friction**: Multiple operating pools make it tedious to determine which account should pay, calculate transfers, and safeguard ring-fenced reserves.

---

## 2. Architecture & Solutions Overview

```mermaid
graph TD
    subgraph Problem 1: Idle Capital & Yield Mobility
        P1["Idle cash earning 0%"] --> S1["Dynamic Liabilities & Safe-to-Invest Margin<br/>Surplus sweeps into Hashnote USYC (ERC-4626)<br/>Unified Total Balance = Available Cash + Earning Yield<br/>Pre-flight USYC redemptions before bills due"]
    end

    subgraph Problem 2: Subscription Sprawl & Price Creep
        P2["Unmonitored recurring bills"] --> S2["Per-Liability Automation Math + 48h Pre-Flight Radar<br/>Baseline tracking, price-creep caps, 3-way match<br/>SPRS binary escalation: APPROVE or CANCEL WITH INSTRUCTIONS<br/>Hash-chained double-entry audit log"]
    end

    subgraph Problem 3: Multi-Account Routing & Ring-Fencing
        P3["Manual cross-account staging"] --> S3["Transient DisbursalVault ($0 at rest)<br/>Per-account caps, floors & ring-fenced exclusions<br/>Waterfall draw planning under EIP-712 SPRS"]
    end
```

### Problem 1: Idle Capital & Yield Mobility
- **USYC Yield Integration**: Connects operating accounts to [CentralTreasuryYieldVault](../src/contracts/centralTreasuryYieldVaultService.ts) on Arc L1 for ERC-4626 T-bill yield management.
- **Per-Account Liquidity Tracking**: Tracks **Total Balance**, **Available Cash**, **Protected Reserve** (`operating floor + safety buffer × upcoming 30d liabilities`), and **Safe-to-Invest** surplus per account without altering raw balances in isolation.
- **Autonomous Rebalancing & Segregated Witnessing**: Surplus sweeps and pre-flight redemptions are independently observed and recorded into the hash-chained PostgreSQL master journal by [LedgerWitnessService](../src/services/ledgerWitnessService.ts).

### Problem 2: Subscription Sprawl & Price Creep
- **Liability & Invoice Automation Math**: Every recurring liability defines its own expected baseline, max price-creep tolerance percentage, auto-pay ceiling, pre-flight lead window (hours), 3-way match requirement, and payee-change auto-freeze directly during creation.
- **Proactive Pre-Flight Radar**: [LiabilityRadarService](../src/services/liabilityRadarService.ts) scans upcoming maturities and alerts officers ahead of settlement, escalating anomalies or limit breaches to EIP-712 **SPRS** (`APPROVE` or `CANCEL_WITH_INSTRUCTIONS`).

### Problem 3: Fragmented Accounts & Payment Routing
- **Transient Disbursal Vault ($0 at Rest)**: [DisbursalVault](../src/contracts/disbursalVaultService.ts) holds zero balance at rest, staging funds only at execution time and forwarding straight to the verified recipient.
- **Flexible Custom Accounts**: Organizations define any accounts they need (for example General Operating, Tax Reserve, Client Escrow, Equipment Fund, or Payroll/Contractors), each protected by configurable `excludeFromWaterfall`, `allowYieldSweep`, `maxAutonomousSweepUsdc`, and spend caps—with zero hardcoded business archetypes.

---

## 3. Control Philosophy: Inside vs. Outside Policy Rules

| Dimension | Within Pre-Authorized Bounds | Escalated to Human Officer |
| :--- | :--- | :--- |
| **Scope** | Routine actions within configured floors, caps, and verified vendor rules. | Cross-account transfers, out-of-policy amounts, unverified payees, or high-value draws. |
| **Typical Actions** | 1. Eligible surplus sweeps above operating floor + hysteresis.<br/>2. Scheduled USYC recalls ahead of due liabilities.<br/>3. Scheduled vendor bills below auto-pay ceiling with matching destination. | 1. Inter-account rebalancing transfers.<br/>2. Multi-account waterfall draws.<br/>3. Payments exceeding per-tx or daily spend caps.<br/>4. Changed payee destinations or price-creep breaches. |
| **Authorization** | Automated policy check + Layer-1 clearance code. | Mandatory human **EIP-712 SPRS** signature stored in audit trail. |

---

## 4. Onboarding & Account Provisioning Flow

New organizations start 100% empty (`0` accounts, `0` vendors, `0` liabilities) and persist progress in PostgreSQL across 5 steps:

```mermaid
graph LR
    S1["1. Organization & Posture<br/>Entity type, runway, yield posture"] --> S2["2. Accounts & Funding<br/>Per-account caps/floors, wallet,<br/>immediate Arc/CCTP/Bank/Card coordinates"]
    S2 --> S3["3. Liabilities & Automation Rules<br/>Grouped per account + invoice math"]
    S3 --> S4["4. Approver & Yield Vault<br/>EIP-712 signer & vault binding"]
    S4 --> S5["5. Review & Activate<br/>Balance check & ledger genesis"]
```

All accounts, caps/floors, liabilities, and automation rules remain editable after onboarding from `/accounts`, `/bills`, `/vendors`, and `/funding`.

---

## 5. Documentation Directory

| Document | Primary Focus |
| :--- | :--- |
| **1. [Problem, Solution & Governance Philosophy](./problem_and_solution_philosophy.md)** | Core treasury challenges, parallel liquidity accounting, autonomous bounds vs. SPRS escalation, and agent capabilities. |
| **2. [Enterprise Onboarding & Lifecycle Guide](./enterprise_onboarding_guide.md)** | Onboarding lifecycle, per-account/per-liability policy configuration, ERP integration drafts, and post-onboarding updates. |
| **3. [Architecture Overview](./architecture_overview.md)** | Arc L1 foundation, accounting invariants, ledger guarantees, and daemon runtime. |
| **4. [Dual-Layer Autonomous Architecture](./dual_layer_architecture.md)** | Cognitive Agent Swarm vs. Smart Contract Guardrail Envelope and segregation of duties. |
| **5. [Agent Responsibilities & Swarm Topology](./agent_responsibilities.md)** | Multi-agent roles (#100–#105), coordinator, shared blackboard, and intent lifecycle. |
| **6. [Universal Payment Rails & Routing Guide](./payment_rails_and_routing.md)** | DisbursalVault, Session Keys, ERC-3009, Gateway x402, and Circle Mint fiat payout rails. |
| **7. [Reactive State Machines & Orchestration](./state_machines_and_orchestration.md)** | Event-driven state machines, closed-loop triggers, orchestrator, and scheduler. |
| **8. [Security, Governance & Compliance Architecture](./security_and_compliance.md)** | Two-Layer Authorization Gate, EIP-712 SPRS, payee-substitution protection, and fixed-point 6-decimal USDC math. |
| **9. [Database Schema, Ledger & Vector Memory](./database_and_double_entry_ledger.md)** | PostgreSQL schema, hash-chained master system journal, and pgvector knowledge store. |
| **10. [API, Webhooks & Agent Tool Reference](./api_and_tool_reference.md)** | REST ingress routes, Circle Mint webhooks, and agent tool registry. |

---

## 6. Core Engineering Invariants

1. **Native USDC Gas**: Arc L1 uses USDC as native gas with deterministic finality.
2. **Ledger Reconciliation**: Operating cash (`liquidUsdc`), yield shares (`investedUsyc`), and total available treasury are verified in 6-decimal integer micro-USDC arithmetic (`1 USDC = 1,000,000` units) across services and tests.
3. **Transient Disbursal Vault**: Disbursal vault holds `$0` at rest and routes payments atomically.
4. **Payee Substitution Protection**: Settlement addresses are verified against immutable master vendor records rather than untrusted invoice text.
5. **Deterministic Idempotency**: Payment intents carry 32-byte Keccak-256 keys to prevent duplicate execution.
6. **Hash-Chained Audit Log**: Journal vouchers form a sequential SHA-256 chain verifiable via the API and UI ledger inspector.
