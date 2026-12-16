# BizArc payments and treasury flow: code review notes

**Purpose.** This note maps how the current repository represents money coming into treasury accounts, how it stores payee and liability instructions, how it selects and executes payment rails, and how it models liquidity, recurring bills, yield recalls, and early payment. It describes the code as it exists in this checkout. Product labels and comments sometimes describe a more complete flow than the executable path provides, so the note distinguishes persisted intent, ledger bookkeeping, API submission, and confirmed on-chain/bank settlement.

**Scope reviewed.** I inventoried 81 payment-adjacent files across `src`, `frontend/src`, `database`, and `contracts`, then traced the principal paths through the services, routes, rails, repositories, orchestration, daemon, UI/API, and contracts. The Appendix lists the reviewed code areas.

## 1. System map

The main functional layers are:

1. **UI and API clients** present accounts, funding options, bills, vendors, payment rails, approvals, and ledger history. The main surfaces are [FundingView.tsx](C:/Users/USER/.gemini/antigravity/scratch/BizArc/frontend/src/views/FundingView.tsx), [PaymentsView.tsx](C:/Users/USER/.gemini/antigravity/scratch/BizArc/frontend/src/views/PaymentsView.tsx), [PayVendorView.tsx](C:/Users/USER/.gemini/antigravity/scratch/BizArc/frontend/src/views/PayVendorView.tsx), [LiabilitiesView.tsx](C:/Users/USER/.gemini/antigravity/scratch/BizArc/frontend/src/views/LiabilitiesView.tsx), and API clients under `frontend/src/api`.
2. **Ingress routes** in [treasuryRoutes.ts](C:/Users/USER/.gemini/antigravity/scratch/BizArc/src/ingress/routes/treasuryRoutes.ts), [payablesRoutes.ts](C:/Users/USER/.gemini/antigravity/scratch/BizArc/src/ingress/routes/payablesRoutes.ts), and [railsRoutes.ts](C:/Users/USER/.gemini/antigravity/scratch/BizArc/src/ingress/routes/railsRoutes.ts) expose funding, account, payable, vendor, rail, and contract operations. Some webhook handlers are in [systemHttpServer.ts](C:/Users/USER/.gemini/antigravity/scratch/BizArc/src/ingress/systemHttpServer.ts).
3. **Domain services** create liabilities, qualify liquidity, resolve payment preferences, call rails, reconcile deposits, and write audit/journal entries.
4. **Payment rails** implement crypto/contract, fiat payout, ERC-3009 authorization, session-key, and x402 settlement adapters behind [UniversalPaymentRouter](C:/Users/USER/.gemini/antigravity/scratch/BizArc/src/payments/universalPaymentRouter.ts).
5. **Persistence and chain** include account/liability/vendor/payout/deposit repositories, journal records, Arc event listeners, Circle wallet integration, and the [DisbursalVault](C:/Users/USER/.gemini/antigravity/scratch/BizArc/contracts/DisbursalVault.sol) and [CentralTreasuryYieldVault](C:/Users/USER/.gemini/antigravity/scratch/BizArc/contracts/CentralTreasuryYieldVault.sol) contracts.

There is not one end-to-end payment pipeline. There are multiple entry points that converge on the universal router, and some paths duplicate funding or recurring-liability logic. This matters when deciding which path should become the canonical one.

### Circle wallet model relevant to this repo

Circle's [wallet creation quickstart](https://developers.circle.com/wallets/dev-controlled/create-your-first-wallet) creates a wallet set, then calls `createWallets` with a blockchain and account type. The sample explicitly sets EOA; the API defaults to EOA when `accountType` is omitted. Circle currently lists both EOA and SCA as supported for Arc. The current BizArc `createWallets` call omits `accountType`, so it is effectively choosing the quickstart's EOA default rather than making an explicit business decision. [Arc wallet support matrix](https://developers.circle.com/wallets/supported-blockchains)

Circle's [entity secret documentation](https://developers.circle.com/wallets/dev-controlled/entity-secret-management) says all wallet sets under one Circle account are controlled by the same entity secret. It allows multiple sets for tenant/product grouping but says they are not a security boundary. Per-tenant sets help organize BizArc records; they do not isolate tenants cryptographically.

Circle's [transfer guide](https://developers.circle.com/wallets/dev-controlled/transfer-tokens-across-wallets) submits an ERC-20 transfer with source wallet address, blockchain, token contract, destination, amount, and fee level, then polls transaction state and checks destination balance. Contract actions use Circle's separate [contract-execution API](https://developers.circle.com/api-reference/wallets/developer-controlled-wallets/create-developer-transaction-contract-execution). Circle's [webhook docs](https://developers.circle.com/api-reference/webhooks) describe v2 `transactions.inbound`/transaction notifications, at-least-once delivery, and the need to deduplicate notification IDs and handle out-of-order states. These provide the expected pattern for integrating account-scoped source wallets and deposit settlement.

## 2. How accounts receive money

### Arc USDC inflows

Each account has a `wallet_address`. [ArcEventListener](C:/Users/USER/.gemini/antigravity/scratch/BizArc/src/foundation/events/arcEventListener.ts) watches ERC-20 `Transfer` logs from the Arc USDC predeploy and a system-emitter address. It maps an account wallet address to an account ID, and [DebounceEngine](C:/Users/USER/.gemini/antigravity/scratch/BizArc/src/foundation/events/debounceEngine.ts) batches external transfer events for five seconds. Internal transfers between registered account addresses are discarded from the revenue-trigger path to prevent feedback loops.

On daemon startup, [treasuryDaemon.ts](C:/Users/USER/.gemini/antigravity/scratch/BizArc/src/daemon/treasuryDaemon.ts) builds the address map, starts the listener, and calls `AccountFundingService.reconcileDeposit` for a batched mutation. It then notifies the yield state machine so safe-to-invest can be recalculated. Account creation/onboarding routes call `refreshAccounts()` so new wallets can be watched without a restart.

**Important reconciliation caveat:** a debounce batch can contain several transfer logs, but the daemon sums their amounts and supplies the first event's transaction hash as the source reference. The resulting journal/audit credit therefore does not preserve a one-row-per-transfer trail. `reconcileDeposit` also creates a new journal/audit entry and increments the account's liquid balance; I did not find an idempotency check keyed by chain+transaction hash in this method. Retries/replayed logs need a durable unique event key before this is safe to treat as a production ledger.

The listener is a live watcher, not an evident historical backfill/reconciliation job. If the process is offline, the repository path shown here does not itself replay missed blocks. It also watches two sources and debounces by account rather than by transaction, so listener recovery and duplicate handling are material design requirements.

### Fiat and on-ramp inflows

[AccountFundingService](C:/Users/USER/.gemini/antigravity/scratch/BizArc/src/services/accountFundingService.ts) exposes funding options for Arc USDC, CCTP bridge, token conversion, card on-ramp, Fedwire/ACH, and SEPA. It creates a `fiat_deposit_sessions` record for some funding paths and has a manual `reconcileDeposit` operation which writes a double-entry journal entry, audit log, and updated liquid balance. Production mode rejects a fabricated transaction hash, but a caller can pass `sourceTxHash`; the trust boundary must therefore be the route/webhook authentication and chain verification.

[FiatFundingService](C:/Users/USER/.gemini/antigravity/scratch/BizArc/src/services/fiatFundingService.ts) overlaps with that service: it separately creates card on-ramp sessions, wire instructions, and fiat deposit credits. Its card session code posts a minimal request to `/v1/paymentIntents` and tries to interpret the response as a checkout URL. The session can be stored even if the upstream call fails, and there is a test-only fabricated checkout URL. This should be validated against the actual Circle product/API contract before being considered a usable card checkout.

Wire instructions are based on server-wide `CIRCLE_MINT_*` routing/account environment variables and a memo derived from the account. They are not generated as unique virtual bank account coordinates per tenant. ACH and wire instructions are shown available when those shared settings exist. The UI therefore presents options that may be configured in name but not provisioned as an account-specific bank funding rail.

The Circle webhook route accepts selected older-style event names (`transfer.complete`, `payments.paid`, `deposits.complete`, and payout completion types), then resolves an account and credits the balance. The bank webhook has a separate path. This is not yet the same as a full Circle Wallets Notifications v2 subscriber: I did not find handling for Circle Wallets `transactions.inbound` notifications, `notificationId` deduplication, or the resource lookup/verification flow for such events.

### Funding UX versus actual rails

`FundingView` describes several methods, but the options endpoint marks Arc deposits, cross-chain bridge, and multi-token conversion available broadly. Some of these are instructions or quotes, not necessarily a completed deposit-to-account product. In particular, bank coordinates, card checkout, and external bridge/token conversions have different backend completion and reconciliation semantics. The account wallet address is the common destination; Circle wallet ownership does not by itself perform fiat-to-USDC conversion.

## 3. Payment methods and what each rail does

`PaymentRailType` in [types.ts](C:/Users/USER/.gemini/antigravity/scratch/BizArc/src/payments/rails/types.ts) includes the following paths:

| Rail | Purpose in code | Material observation |
|---|---|---|
| `DISBURSAL_VAULT` | USDC payout through `DisbursalVault.executePayment` | A contract call is made through `ArcTransactionExecutor`. The vault is funded if short, but the funding source is the executor's USDC wallet, not an allocation-specific account wallet transfer. |
| `FIAT_PAYOUT` | Bank payout via wire/ACH/card/SEPA/SWIFT sub-method | Starts a settlement workflow and writes payout rows; it relies on Circle Mint/bank provider configuration. UI labels should not imply instant settlement for all methods. |
| `ERC3009_AUTHORIZATION` | EIP-3009 transfer authorization flow | Creates/signs an authorization and submits it; signer/from-address defaults need scrutiny because they are not visibly bound to the account's Circle wallet ID. |
| `MODULAR_SESSION_KEY` | Session-key/programmable account payout | Uses session-key setup and a contract rail; not the same as Circle's developer-controlled wallet transaction API. |
| `GATEWAY_X402` | Pays an HTTP 402-protected service endpoint | Builds a signed payment payload for the endpoint; it is an HTTP challenge flow and uses a configured server signer path. |

[UniversalPaymentRouter](C:/Users/USER/.gemini/antigravity/scratch/BizArc/src/payments/universalPaymentRouter.ts) checks authorization, USDC precision, vendor and bank preferences, payee substitution, payroll restrictions, available liquidity, and three-way-match requirements; then chooses a rail from explicit override, vendor preference, vendor master settings, or inferred beneficiary/service details. It writes payment journal and audit entries after rail execution. The router is the most central point for making source-account identity and policy checks consistent.

### Circle and account-source binding

The repo now has a first-class `circle_wallet_id` column and per-tenant Circle wallet-set storage (migration `010`). But the existing outflow rails do not consistently use `treasury_accounts.circle_wallet_id` as the source wallet. `ArcTransactionExecutor` can use Circle contract execution, but its fallback selection is an environment/global `CIRCLE_WALLET_ID` or the first wallet returned by `listWallets()`. That is not equivalent to selecting the primary account for the payment intent. `CircleWalletService` has contract execution but no account-scoped USDC `createTransaction`/transfer method in the reviewed implementation.

This is a core end-to-end gap: an account can receive to its Circle wallet address while a later payout can be submitted from a different globally configured wallet or an executor private-key wallet. Account-scoped caps and balances only make sense if the chosen rail actually draws from that account or transfers its funds into a defined settlement vault with traceable source transactions.

## 4. Liabilities and automatic bill payment

### Creating the obligation

[LiabilityManagementService](C:/Users/USER/.gemini/antigravity/scratch/BizArc/src/services/liabilityManagementService.ts) validates that the account belongs to the company and amount has at most six decimals. It stores vendor identity, amount, due date, recurrence cron, payout address, selected rail/sub-method, beneficiary bank data, disbursal rules, and optional waterfall override. It also registers/updates the vendor record and payment preference, calculates Safe-to-Invest, and audits the liability creation.

[LiabilityRadarService](C:/Users/USER/.gemini/antigravity/scratch/BizArc/src/services/liabilityRadarService.ts) accepts invoice-like inputs, hashes documents, deduplicates by invoice hash, validates vendor/address or bank details, checks prior amounts for >15% price growth, and creates liabilities in `FROZEN`, `AWAITING_APPROVAL`, or `SCHEDULED` states. [LiabilityDiscoveryStateMachine](C:/Users/USER/.gemini/antigravity/scratch/BizArc/src/orchestration/stateMachines/LiabilityDiscoveryStateMachine.ts) adds intake/three-way matching and price-creep escalation.

### Scheduling and autopay gates

[treasuryDaemon.ts](C:/Users/USER/.gemini/antigravity/scratch/BizArc/src/daemon/treasuryDaemon.ts) starts an `AutonomousSchedulerService`; scheduled jobs scan external integrations and due liabilities. [LiabilityDisbursalStateMachine](C:/Users/USER/.gemini/antigravity/scratch/BizArc/src/orchestration/stateMachines/LiabilityDisbursalStateMachine.ts) handles a due liability by checking the source account and tripartite balance, requesting a USYC recall when liquid cash is short but total available balance is enough, qualifying a single-account or waterfall route, evaluating policy, and asking for human approval when required. It then delegates to `DisbursalRouter.executeLiabilityDisbursal`, writes a settlement voucher, and notifies yield recalculation.

`autoPayThresholdUsdc`, `requireThreeWayMatch`, and `preFlightLeadTimeHours` are persisted in liability rules and used in various UI/settings and checks. The practical flow is not simply “due date => pay”: vendor verification, match, amount/price anomaly, spend policy, account liquidity, route, and SPRS approval may pause or reject it. Some approval rules appear in several layers, so a scheduled path may receive both compliance evaluation and universal router authorization checks.

### Recurring liabilities

[RecurringLiabilityService](C:/Users/USER/.gemini/antigravity/scratch/BizArc/src/services/recurringLiabilityService.ts) stores a recurrence schedule on a liability and requires authorization/human review for agent-proposed create/edit/remove. The scheduler is what turns due schedules into payout attempts; this service itself is primarily lifecycle management. Be careful to distinguish recurring proposal approval from approval of an individual bill's payment.

There is more than one path through this code: the state machine qualifies a waterfall first, then `DisbursalRouter` reloads the liability and invokes `UniversalPaymentRouter`; `DisbursalRouterService` has a separate qualify/stage/execute abstraction. Consolidating these paths should be considered before relying on one as the canonical automatic payment lifecycle.

## 5. Waterfall, reserves, and yield liquidity

[DisbursalRouterService.qualifyDisbursalRoute](C:/Users/USER/.gemini/antigravity/scratch/BizArc/src/services/disbursalRouterService.ts) converts USDC into integer micro-USDC, checks a known vendor payout address, reads company asset distribution, filters compatible accounts, and prefers a specified account if it can cover the payment. Otherwise it picks a compatible account with enough free capital. If no single account qualifies, it ranks active candidates with non-payroll accounts first, excludes accounts marked `exclude_from_waterfall`, favors category-compatible roles, then sorts by free capital descending and allocates from those balances until covered. If aggregate free capital is short, it returns a shortfall.

Multi-account waterfall routes always set `requiresHumanApproval: true`. Payroll is excluded from multi-account waterfall candidates and the manual disbursal service has a payroll protection check. Operating floors and scheduled liabilities feed `freeCapital` through account distribution/dynamic records, rather than being independently enforced by DisbursalVault per account.

`requiresRecall` is set when the selected account's liquid balance is less than its allocation. The predictive refunder and yield state machine request recall from USYC before payout, then recalculate liquidity after settlement. `TreasurySentinelService` evaluates surplus and may sweep it to yield based on reserve targets, account controls, and authorization policy. This is the source of some “float” or liquidity language: the code models cash versus yield-bearing assets, recall timing, and safe-to-invest amounts.

**Critical mismatch:** `DisbursalRouterService.stageFunds()` records journal vouchers and audit logs saying money was staged from each account to DisbursalVault, but in the method reviewed it does not perform those per-account USDC transfers. The vault rail later checks the vault's USDC balance and, if short, transfers the shortfall from the executor wallet. Consequently, the waterfall allocation can be a ledger/liquidity plan without the matching on-chain movement from those allocated treasury wallets. The outflow may still succeed if the executor wallet has sufficient USDC, which would obscure the source-of-funds mismatch.

`DisbursalVault.sol` has a single global `perTxCap`, `dailyCap`, `eip712ApprovalThreshold`, and global `dailySpent`, plus global vendor allowlist/idempotency. It does not track spending by BizArc account. Updating these caps for every account would overwrite shared settings; per-account enforcement currently depends on BizArc policy/backend, not this contract.

## 6. “Float payments” / early-pay economics

There is no implemented lending, invoice factoring, credit-line, or third-party float provider path in the reviewed files. The strongest match is an `earlyPayDiscountPct` input stored in onboarding/liability UI and disbursal rules. A repository-wide search found the field being collected and saved, but not read by payment execution to calculate a discount, approve an early settlement, fund the advance, or reconcile savings. It is currently configuration/data, not a float product.

If “float payments” means advancing payment before the invoice due date, the code has a 48-hour preflight, recurring schedules, liquidity recalls, and an early-payment discount setting, but I did not find a distinct advance/credit engine or cash-flow accounting for a funded float. If it means simply retaining cash in USYC until a payment is due, that is the yield sweep/recall path described above, not a loan.

## 7. Vendor, bank, approvals, and recordkeeping

Vendor master, bank details, and preferred rail are stored separately in `vendor_master_registry`, `vendor_bank_accounts`, and `vendor_payment_preferences`. `LiabilitySettingsService` configures rail and beneficiary details. `VendorLifecycleService` handles changes to payout addresses/endpoints and can route risky changes through SPRS. The `FiatPayoutRail` resolves verified bank data and applies a human gate; `DisbursalVaultRail` applies vendor allowlisting, idempotency, and EIP-712 approval above its configured amount threshold.

Journal and audit services are invoked across funding, liability creation, payout, and settlement. Several paths write accounting entries or mark a liability settled after an API/rail result; “success” must be tied to each provider's terminal state. Circle transfer docs use transaction lifecycle states and recommend polling or notifications. A generic transaction accepted/initiated response is not the same as a settled bank payout or confirmed chain transfer.

## 8. Main risks and architectural gaps, ranked

1. **Wrong or non-existent source of funds for payouts.** Circle account IDs are not yet reliably propagated into rail execution; DisbursalVault funding can use a global executor wallet. The balance allocator and actual signer/source wallet can disagree.
2. **Waterfall staging is currently bookkeeping.** The reviewed `stageFunds()` records “staged” vouchers but has no transfer call for each allocation. On-chain vault funding is separately topped up by a server executor wallet.
3. **Deposit idempotency/reconciliation.** Batched logs credit a summed amount with one hash; no durable unique chain event key is evident in the credit method. Webhook handling has legacy event names and is not a Circle Wallets v2 notification consumer.
4. **Two overlapping funding implementations.** `AccountFundingService` and `FiatFundingService` independently create card/wire sessions and reconcile fiat, with different persistence and validation behavior. A single canonical funding workflow is needed.
5. **Several “available” funding options are not clearly executable.** Shared wire coordinates and the payment-intent URL construction need provider validation; bridge/swap paths need actual transaction ownership and reconciliation.
6. **Policy lives in multiple places.** Account caps, profile-wide thresholds, payment rail thresholds, and global on-chain DisbursalVault caps are separate. Weekly/monthly account caps are persisted, but code search did not show a unified spend accumulator enforcing these per account in the central router.
7. **The early-pay/float field has no execution semantics.** `earlyPayDiscountPct` is collected/stored but unused by settlement logic.
8. **Automatic-liability path duplicates orchestration.** Discovery, preflight, due scheduler, state-machine disbursal, and a second disbursal service need a canonical sequence and explicit state transitions around initiated/confirmed/failed/retry.
9. **Settlement states need provider-specific meaning.** A liability is marked settled after generic router success. Crypto confirmation, Circle transaction completion, and fiat payout settlement are distinct states and should not collapse prematurely.
10. **Test/demo surfaces can look production-ready.** Funding and payment UI also has fixtures and test-only checkout paths. API responses should clearly distinguish configured/live, instruction-only, simulated, and unavailable methods.

## 9. Suggested canonical business flow

This is a target sequence to use for the next implementation task, not a claim that all steps are already wired:

1. Create each treasury account's Circle wallet (explicit account type: EOA or SCA), store Circle wallet ID/address and tenant wallet-set association. Decide whether per-tenant sets are organizational grouping only; they share the same Circle entity secret and are not tenant security boundaries.
2. Show the wallet address as an Arc USDC deposit destination. Index confirmed token transfers, dedupe by chain + tx hash + log index, write an immutable deposit event, and update the account ledger once. Keep raw Circle webhook receipts and chain observations for reconciliation.
3. Resolve liabilities to a verified vendor destination/payment method, preserve invoice/PO evidence, and distinguish recurring schedule approval from individual invoice approval.
4. Qualify payment against that account's protected reserve, scheduled obligations, per-transaction/daily/weekly/monthly caps, role restrictions, and vendor checks. If the account is short in liquid USDC, submit a real yield recall and wait for confirmation.
5. Execute using the source account's Circle wallet ID. For direct USDC payouts use Circle's transfer API. For contract-controlled rails invoke the target contract through Circle execution or an explicitly configured admin/executor wallet, with permissions bound to the account and operation.
6. For multi-account funding, transfer each allocation from the selected source wallet to the settlement vault and wait for confirmation before logging staging as complete. Then execute the payout once.
7. Persist idempotent state transitions (`PREPARED`, `AWAITING_APPROVAL`, `RECALLING`, `STAGING`, `SUBMITTED`, `CONFIRMED`/`SETTLED`, `FAILED`, `RETRYABLE`) and reconcile webhook/poll results. Write journal entries from confirmed movements; retries must not duplicate ledger credits or debits.
8. If float/early payment is a real product, define who advances capital, source wallet, due-date eligibility, discount calculation, fees, repayment/receivable records, default path, and settlement accounting. Do not let a discount percentage alone imply a funded advance.

## Appendix: inspected code areas

The 81-file inventory covered treasury/payment routes and UIs, funding and payable APIs, vendor/account/liability/funding repositories, liability and settlement services, all payment rails, state machines, daemon/event listener, Circle/Arc wallet adapters, contracts, and payment/funding migrations. Principal files traced in detail include:

- `src/services/accountFundingService.ts`, `fiatFundingService.ts`, `liabilityManagementService.ts`, `liabilitySettingsService.ts`, `recurringLiabilityService.ts`, `liabilityRadarService.ts`, `manualDisbursalService.ts`, `disbursalRouterService.ts`, `disbursalRouter.ts`, `treasurySentinelService.ts`, `predictiveRefunderService.ts`, `accountFundingService.ts`, `vendorMasterService.ts`, `vendorLifecycleService.ts`, `yieldOptimizerService.ts`, `ledgerWitnessService.ts`.
- `src/payments/universalPaymentRouter.ts`; all files in `src/payments/rails`; `src/foundation/wallets/circleWalletService.ts`, `arcTransactionExecutor.ts`, `viemWalletAdapter.ts`; `src/foundation/events/arcEventListener.ts`, `debounceEngine.ts`; `src/daemon/treasuryDaemon.ts`.
- `src/orchestration/treasuryStateMachineOrchestrator.ts`; liability discovery/disbursal, ad-hoc payment, and yield rebalancing state machines; `src/agents/disbursalRouterLlmAgent.ts`, `liabilityRadarLlmAgent.ts`, `treasurySentinelLlmAgent.ts`, and `ledgerWitnessLlmAgent.ts`.
- `src/database/repos/liabilityRepo.ts`, `treasuryAccountsRepo.ts`, `vendorMasterRepo.ts`, `vendorBankRepo.ts`, `vendorPaymentPreferenceRepo.ts`, `fiatPayoutRepo.ts`; `database/schema.sql`; migrations `002`, `005`, `006`, `007`, `008`, and `010`; `contracts/DisbursalVault.sol`, `CentralTreasuryYieldVault.sol`, and their services.
- UI/API coverage included Funding, Accounts, Pay Vendor, Payments, Payment Rails Hub, Liabilities, Invoice Intake, Vendors, Vendor Detail, Wallets Config, Approvals, Yield, Ledger, Audit Trail, and their treasury/payables/rails API clients and shared treasury context.

