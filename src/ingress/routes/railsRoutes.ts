import crypto from "node:crypto";
import { getAddress, isAddress, verifyTypedData, parseAbi, parseSignature } from "viem";
import type { DomainRouter, RouteContext } from "./types.js";
import { DbClient } from "../../database/dbClient.js";
import { TreasuryAccountsRepo, type TreasuryAccountRecord } from "../../database/repos/treasuryAccountsRepo.js";
import { MasterJournalRepo, type MasterJournalRecord } from "../../database/repos/masterJournalRepo.js";
import type { SessionKeyRecord } from "../../database/repos/sessionKeyRepo.js";
import { Erc3009Repo } from "../../database/repos/erc3009Repo.js";
import { FiatPayoutRepo, type FiatPayoutRecord } from "../../database/repos/fiatPayoutRepo.js";
import { GovernanceRepo } from "../../database/repos/governanceRepo.js";
import { VendorMasterRepo } from "../../database/repos/vendorMasterRepo.js";
import { VendorBankRepo } from "../../database/repos/vendorBankRepo.js";
import { AuditLogRepo } from "../../database/repos/auditLogRepo.js";
import { DisbursalVaultService } from "../../contracts/disbursalVaultService.js";
import { DisbursalVaultRail } from "../../payments/rails/disbursalVaultRail.js";
import {
  ARC_USDC_PREDEPLOY,
  Erc3009AuthorizationRail,
} from "../../payments/rails/erc3009AuthorizationRail.js";
import { FiatPayoutRail } from "../../payments/rails/fiatPayoutRail.js";
import { ArcClientManager } from "../../foundation/arc/client.js";
import { ARC_CONSTANTS } from "../../foundation/arc/constants.js";
import { assertSafeExternalUrl, SsrfBlockedError } from "../../security/ssrfGuard.js";

const ALLOWED_MUTATION_ROLES = new Set([
  "OWNER",
  "ADMIN",
  "MASTER_ADMIN",
  "CFO",
  "TREASURY_MANAGER",
  "TREASURY_OFFICER",
  "OPERATOR",
  "API_SERVICE",
]);
const BLOCKED_ROLES = new Set(["VIEWER", "AUDITOR", "AUDITOR_VIEWER"]);

const ARC_TESTNET_CHAIN_ID = 5042002;
const ARC_TESTNET_NETWORK = "Arc Testnet";
const DEFAULT_VAULT_ADDRESS = "0x5555555555555555555555555555555555555555" as `0x${string}`;
const X402_AUTO_PAY_CAP_USDC = 0.5;

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const SIGNATURE_65B_RE = /^0x[0-9a-fA-F]{130}$/;
const BYTES32_RE = /^0x[0-9a-fA-F]{64}$/;

const ERC20_BALANCE_ABI = parseAbi([
  "function balanceOf(address account) external view returns (uint256)",
]);

type RailId = "DISBURSAL_VAULT" | "SESSION_KEYS" | "ERC3009" | "X402" | "FIAT";
type RailStatus = "OPERATIONAL" | "DEGRADED" | "UNCONFIGURED";
type FiatMethodCode = "ACH" | "WIRE" | "SEPA" | "FASTER_PAYMENTS" | "INSTANT_RTP";

export interface RailSummaryItem {
  id: RailId;
  name: string;
  status: RailStatus;
  txCount: number;
  totalVolumeUsdc: number;
  lastActivityAt: string | null;
  details: Record<string, unknown>;
}

export interface DisbursalExecutionDto {
  executionId: string;
  accountId: string;
  vendorId?: string;
  invoiceId?: string;
  status: string;
  txHash: string | null;
  simulated: boolean;
  amountUsdc: number;
  payoutAddress: string;
  idempotencyKey: string;
  message: string;
  executedAt: string;
}

export interface SessionKeyDto {
  sessionKeyId: string;
  accountId: string;
  allowedRecipient: string;
  maxAmountPerCycleUsdc: number;
  cycleDurationSeconds: number;
  currentCycleSpentUsdc: number;
  validUntilTimestamp: number;
  lastExecutedTimestamp: number | null;
  publicKeyHex: string;
  isActive: boolean;
  createdAt: string;
}

export interface Erc3009AuthDto {
  nonce: string;
  fromAddress: string;
  toAddress: string;
  amountRaw: string;
  amountUsdc: number;
  validAfter: number;
  validBefore: number;
  intentId: string | null;
  txHash: string | null;
  executedAt: string;
}

export interface X402LogDto {
  id: string;
  url: string;
  method: "GET" | "POST";
  httpStatus: number;
  challengeDetected: boolean;
  amountUsdc: number | null;
  payTo: string | null;
  withinCap: boolean;
  dryRun: boolean;
  status: "CHALLENGE_402" | "OK_FREE" | "CAP_EXCEEDED" | "HTTP_ERROR" | "NETWORK_ERROR";
  latencyMs: number;
  rawChallengeHeader: string | null;
  message: string;
  probedAt: string;
}

export interface FiatMethodInfo {
  method: FiatMethodCode;
  backendSubMethod: string;
  label: string;
  currency: string;
  available: boolean;
  provider: string;
  feeEstimateUsdc: number;
  settlementEta: string;
  requiredFields: string[];
}

export interface FiatPayoutDto {
  payoutId: string;
  accountId: string;
  vendorId: string;
  amountUsdc: number;
  feeUsdc: number;
  method: string;
  subMethod: string;
  status: string;
  settlementMode?: "LIVE_PROVIDER" | "QUEUED_MANUAL_SETTLEMENT" | "SPRS_APPROVAL_REQUIRED";
  beneficiaryBankId?: string | null;
  circlePayoutRef: string | null;
  burnTxHash: string | null;
  invoiceRef: string | null;
  imadOmadTrace: string | null;
  estimatedArrival: string | null;
  createdAt: string;
  settledAt: string | null;
}

const FIAT_METHOD_CATALOG: FiatMethodInfo[] = [
  {
    method: "ACH",
    backendSubMethod: "ACH",
    label: "ACH Bank Transfer (US)",
    currency: "USD",
    available: true,
    provider: "Circle Mint / Cross River",
    feeEstimateUsdc: 0.25,
    settlementEta: "1–2 business days",
    requiredFields: ["accountHolderName", "accountNumberOrIban", "routingOrSwiftOrSortCode", "bankCountry"],
  },
  {
    method: "WIRE",
    backendSubMethod: "FEDWIRE",
    label: "Fedwire Domestic Wire (US)",
    currency: "USD",
    available: true,
    provider: "Circle Mint / BNY Mellon",
    feeEstimateUsdc: 15.0,
    settlementEta: "Same-day (2–4 hours)",
    requiredFields: ["accountHolderName", "accountNumberOrIban", "routingOrSwiftOrSortCode", "bankCountry"],
  },
  {
    method: "SEPA",
    backendSubMethod: "SEPA",
    label: "SEPA Instant (Eurozone)",
    currency: "EUR",
    available: true,
    provider: "Circle Mint / SEPA Clearing",
    feeEstimateUsdc: 1.0,
    settlementEta: "< 30 seconds",
    requiredFields: ["accountHolderName", "accountNumberOrIban", "routingOrSwiftOrSortCode", "bankCountry"],
  },
  {
    method: "FASTER_PAYMENTS",
    backendSubMethod: "FASTER_PAYMENTS",
    label: "Faster Payments (UK)",
    currency: "GBP",
    available: true,
    provider: "Wise Business / FPS",
    feeEstimateUsdc: 1.5,
    settlementEta: "< 2 minutes",
    requiredFields: ["accountHolderName", "accountNumberOrIban", "routingOrSwiftOrSortCode", "bankCountry"],
  },
  {
    method: "INSTANT_RTP",
    backendSubMethod: "INSTANT_RTP",
    label: "Instant RTP / FedNow (US)",
    currency: "USD",
    available: true,
    provider: "Stripe Treasury / RTP",
    feeEstimateUsdc: 0.5,
    settlementEta: "< 15 seconds",
    requiredFields: ["accountHolderName", "accountNumberOrIban", "routingOrSwiftOrSortCode", "bankCountry"],
  },
];

const FIAT_METHOD_MAP: Record<FiatMethodCode, FiatMethodInfo> = Object.fromEntries(
  FIAT_METHOD_CATALOG.map((m) => [m.method, m])
) as Record<FiatMethodCode, FiatMethodInfo>;

// Tenant-scoped in-memory stores for process-level executions & x402 probes
const disbursalExecutionsByTenant = new Map<string, DisbursalExecutionDto[]>();
const x402LogsByTenant = new Map<string, X402LogDto[]>();
const MAX_IN_MEMORY_LOGS = 100;

function recordTenantDisbursal(tenantId: string, item: DisbursalExecutionDto): void {
  const existing = disbursalExecutionsByTenant.get(tenantId) ?? [];
  existing.unshift(item);
  if (existing.length > MAX_IN_MEMORY_LOGS) {
    existing.length = MAX_IN_MEMORY_LOGS;
  }
  disbursalExecutionsByTenant.set(tenantId, existing);
}

function recordTenantX402Log(tenantId: string, item: X402LogDto): void {
  const existing = x402LogsByTenant.get(tenantId) ?? [];
  existing.unshift(item);
  if (existing.length > MAX_IN_MEMORY_LOGS) {
    existing.length = MAX_IN_MEMORY_LOGS;
  }
  x402LogsByTenant.set(tenantId, existing);
}

function enforceMutationRbac(ctx: RouteContext): boolean {
  const role = ctx.auth?.role ? ctx.auth.role.toUpperCase() : "";
  if (!role || BLOCKED_ROLES.has(role) || !ALLOWED_MUTATION_ROLES.has(role)) {
    ctx.sendJson(403, {
      success: false,
      error: "FORBIDDEN",
      message: "Read-only or unauthorized role is not permitted to perform payment rail mutations.",
    });
    return false;
  }
  return true;
}

function roundUsdc(val: number): number {
  return Math.round(val * 1_000_000) / 1_000_000;
}

function getVaultAddress(): `0x${string}` {
  const envAddr =
    process.env.DISBURSAL_VAULT_ADDRESS ||
    process.env.BIZARC_DISBURSAL_VAULT_ADDRESS ||
    DEFAULT_VAULT_ADDRESS;
  return EVM_ADDRESS_RE.test(envAddr) ? (getAddress(envAddr) as `0x${string}`) : DEFAULT_VAULT_ADDRESS;
}

function mapSessionKeyRow(row: SessionKeyRecord): SessionKeyDto {
  return {
    sessionKeyId: row.session_key_id,
    accountId: row.account_id,
    allowedRecipient: row.allowed_recipient,
    maxAmountPerCycleUsdc: Number(row.max_amount_per_cycle_usdc) || 0,
    cycleDurationSeconds: Number(row.cycle_duration_seconds) || 0,
    currentCycleSpentUsdc: Number(row.current_cycle_spent_usdc) || 0,
    validUntilTimestamp: Number(row.valid_until_timestamp) || 0,
    lastExecutedTimestamp: row.last_executed_timestamp ? Number(row.last_executed_timestamp) : null,
    publicKeyHex: row.public_key_hex,
    isActive: Boolean(row.is_active),
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
  };
}

function mapFiatPayoutRow(row: FiatPayoutRecord): FiatPayoutDto {
  const subMethod = row.sub_method || "FEDWIRE";
  const method = subMethod === "FEDWIRE" ? "WIRE" : subMethod;
  return {
    payoutId: row.payout_id,
    accountId: row.account_id,
    vendorId: row.vendor_id,
    amountUsdc: Number(row.amount_usdc) || 0,
    feeUsdc: Number(row.fee_usdc) || 0,
    method,
    subMethod,
    status: row.status,
    circlePayoutRef: row.circle_payout_ref ?? null,
    burnTxHash: row.burn_tx_hash ?? null,
    invoiceRef: row.invoice_ref ?? null,
    imadOmadTrace: row.imad_omad_trace ?? null,
    estimatedArrival: row.estimated_arrival ? new Date(row.estimated_arrival).toISOString() : null,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
    settledAt: row.settled_at ? new Date(row.settled_at).toISOString() : null,
  };
}

function tryDecodeBase64Json(input: string): string | undefined {
  try {
    const decoded = Buffer.from(input, "base64").toString("utf8");
    return decoded.trim().startsWith("{") ? decoded : undefined;
  } catch {
    return undefined;
  }
}

function parseX402ChallengeHeader(raw: string): { amountUsdc: number | null; payTo: string | null } {
  let amountUsdc: number | null = null;
  let payTo: string | null = null;

  for (const candidate of [raw, tryDecodeBase64Json(raw)]) {
    if (!candidate) continue;
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      const accepts = Array.isArray(parsed.accepts)
        ? (parsed.accepts[0] as Record<string, unknown> | undefined)
        : parsed;
      const rawPayTo = accepts?.payTo ?? accepts?.recipient ?? accepts?.address;
      if (typeof rawPayTo === "string" && isAddress(rawPayTo)) {
        payTo = getAddress(rawPayTo);
      }
      const rawAmount = accepts?.maxAmountRequired ?? accepts?.amount ?? accepts?.price;
      if (rawAmount !== undefined && rawAmount !== null) {
        const num = Number(rawAmount);
        if (Number.isFinite(num)) {
          amountUsdc =
            accepts?.maxAmountRequired !== undefined && Number.isInteger(num) && num >= 1000
              ? roundUsdc(num / 1_000_000)
              : roundUsdc(num);
        }
      }
      break;
    } catch {
      // Fall through to regex parsing
    }
  }

  if (amountUsdc === null) {
    const match = /(?:amount|price|maxFee)\s*[=:]\s*"?([0-9.]+)/i.exec(raw);
    if (match) {
      const parsed = Number(match[1]);
      if (Number.isFinite(parsed)) {
        amountUsdc = roundUsdc(parsed);
      }
    }
  }

  if (payTo === null) {
    const addrMatch = /(?:payTo|recipient|to|address)\s*[=:]\s*"?(0x[0-9a-fA-F]{40})/i.exec(raw);
    if (addrMatch && isAddress(addrMatch[1])) {
      payTo = getAddress(addrMatch[1]);
    }
  }

  return { amountUsdc, payTo };
}

async function safeParseBody<T>(
  ctx: RouteContext
): Promise<{ ok: true; body: T } | { ok: false }> {
  try {
    const body = await ctx.parseBody<T>();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      ctx.sendJson(400, {
        success: false,
        error: "BAD_REQUEST",
        message: "Request body must be a valid JSON object.",
      });
      return { ok: false };
    }
    return { ok: true, body };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Malformed JSON request body.";
    ctx.sendJson(400, {
      success: false,
      error: "BAD_REQUEST",
      message: `Malformed JSON request body: ${msg}`,
    });
    return { ok: false };
  }
}

function safeDecodeParam(ctx: RouteContext, raw: string, paramName: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    ctx.sendJson(400, {
      success: false,
      error: "BAD_REQUEST",
      message: `Invalid URI encoding in parameter '${paramName}'.`,
    });
    return null;
  }
}

async function queryTenantSessionKeys(tenantId: string): Promise<SessionKeyRecord[]> {
  try {
    const res = await DbClient.query<SessionKeyRecord>(
      `SELECT sk.*
       FROM session_key_registry sk
       LEFT JOIN treasury_accounts ta ON sk.account_id = ta.account_id
       WHERE ta.company_id = $1 OR sk.company_id = $1
       ORDER BY sk.created_at DESC;`,
      [tenantId]
    );
    return res.rows;
  } catch {
    return [];
  }
}

interface Erc3009RawRow {
  nonce: string;
  from_address: string;
  to_address: string;
  amount_raw: string;
  valid_after: string | number;
  valid_before: string | number;
  intent_id: string | null;
  tx_hash: string | null;
  executed_at: Date | string;
}

async function queryTenantErc3009(tenantId: string, limit = 50): Promise<Erc3009AuthDto[]> {
  try {
    const res = await DbClient.query<Erc3009RawRow>(
      `SELECT nonce, from_address, to_address, amount_raw, valid_after, valid_before, intent_id, tx_hash, executed_at
       FROM erc3009_authorizations
       WHERE company_id = $1
       ORDER BY executed_at DESC
       LIMIT $2;`,
      [tenantId, limit]
    );
    return res.rows.map((r) => ({
      nonce: r.nonce,
      fromAddress: r.from_address,
      toAddress: r.to_address,
      amountRaw: String(r.amount_raw),
      amountUsdc: roundUsdc(Number(r.amount_raw) / 1_000_000),
      validAfter: Number(r.valid_after),
      validBefore: Number(r.valid_before),
      intentId: r.intent_id ?? null,
      txHash: r.tx_hash ?? null,
      executedAt: r.executed_at ? new Date(r.executed_at).toISOString() : new Date().toISOString(),
    }));
  } catch {
    return [];
  }
}

export const railsRoutes: DomainRouter = async (ctx: RouteContext): Promise<boolean> => {
  const { pathname, method, tenantId, sendJson } = ctx;

  if (!pathname.startsWith("/api/rails")) {
    return false;
  }

  // Legacy payment rail endpoints must not bypass the Circle payout router.
  if (method === "POST" && [
    "/api/rails/disbursal-vault/execute",
    "/api/rails/erc3009/submit",
    "/api/rails/x402/test",
    "/api/rails/fiat/dispatch",
  ].includes(pathname)) {
    sendJson(410, {
      success: false,
      error: "OUTBOUND_RAIL_DISABLED",
      message: "Automatic vendor payouts use the organization's Circle Developer-Controlled Wallet on Arc. Use the unified payment flow.",
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // 1. GET /api/rails/summary
  // --------------------------------------------------------------------------
  if (method === "GET" && pathname === "/api/rails/summary") {
    let accounts: TreasuryAccountRecord[] = [];
    let journalEntries: MasterJournalRecord[] = [];
    let fiatPayouts: FiatPayoutRecord[] = [];

    try {
      accounts = await TreasuryAccountsRepo.getAccountsByCompany(tenantId);
    } catch {
      accounts = [];
    }

    try {
      journalEntries = await MasterJournalRepo.getEntriesByCompany(tenantId, 200);
    } catch {
      journalEntries = [];
    }

    try {
      fiatPayouts = await FiatPayoutRepo.getPayoutsByCompany(tenantId, 100);
    } catch {
      fiatPayouts = [];
    }

    const [sessionKeys, erc3009Auths] = await Promise.all([
      queryTenantSessionKeys(tenantId),
      queryTenantErc3009(tenantId, 100),
    ]);

    const inMemoryDisbursals = disbursalExecutionsByTenant.get(tenantId) ?? [];
    const x402Logs = x402LogsByTenant.get(tenantId) ?? [];

    // Rail 1: DisbursalVault
    const vaultJournalEntries = journalEntries.filter((e) => {
      const action = (e.action_type || "").toUpperCase();
      return action.includes("DISBURSAL") || action.includes("VAULT") || action.includes("PAYMENT");
    });
    const vaultTxCount = vaultJournalEntries.length + inMemoryDisbursals.length;
    const vaultVolume = roundUsdc(
      vaultJournalEntries.reduce((s, e) => s + (Number(e.amount_usdc) || 0), 0) +
        inMemoryDisbursals.reduce((s, d) => s + (d.simulated ? 0 : d.amountUsdc), 0)
    );
    const vaultLastJournal = vaultJournalEntries.length > 0
      ? vaultJournalEntries[vaultJournalEntries.length - 1].timestamp
      : null;
    const vaultLastActivity =
      inMemoryDisbursals[0]?.executedAt ??
      (vaultLastJournal ? new Date(vaultLastJournal).toISOString() : null);
    const vaultAddress = getVaultAddress();
    const vaultStatus: RailStatus =
      process.env.DISBURSAL_VAULT_ADDRESS || process.env.BIZARC_DISBURSAL_VAULT_ADDRESS || accounts.length > 0
        ? "OPERATIONAL"
        : "UNCONFIGURED";

    // Rail 2: Session Keys
    const activeSessionKeys = sessionKeys.filter((k) => k.is_active);
    const sessionKeyVolume = roundUsdc(
      sessionKeys.reduce((s, k) => s + (Number(k.current_cycle_spent_usdc) || 0), 0)
    );
    const executedKeys = sessionKeys.filter((k) => k.last_executed_timestamp);
    const latestKeyExecSec = executedKeys.reduce(
      (max, k) => Math.max(max, Number(k.last_executed_timestamp || 0)),
      0
    );
    const sessionKeyLastActivity =
      latestKeyExecSec > 0
        ? new Date(latestKeyExecSec * 1000).toISOString()
        : sessionKeys[0]?.created_at
          ? new Date(sessionKeys[0].created_at).toISOString()
          : null;

    // Rail 3: ERC-3009
    const erc3009Volume = roundUsdc(erc3009Auths.reduce((s, a) => s + a.amountUsdc, 0));
    const erc3009LastActivity = erc3009Auths[0]?.executedAt ?? null;

    // Rail 4: x402
    const x402Volume = roundUsdc(x402Logs.reduce((s, l) => s + (l.amountUsdc ?? 0), 0));
    const x402LastActivity = x402Logs[0]?.probedAt ?? null;

    // Rail 5: Fiat
    const fiatVolume = roundUsdc(fiatPayouts.reduce((s, p) => s + (Number(p.amount_usdc) || 0), 0));
    const fiatLastActivity = fiatPayouts[0]?.created_at
      ? new Date(fiatPayouts[0].created_at).toISOString()
      : null;
    const fiatStatus: RailStatus =
      process.env.CIRCLE_API_KEY || fiatPayouts.length > 0 ? "OPERATIONAL" : "DEGRADED";

    const rails: RailSummaryItem[] = [
      {
        id: "DISBURSAL_VAULT",
        name: "DisbursalVault (Arc L1)",
        status: vaultStatus,
        txCount: vaultTxCount,
        totalVolumeUsdc: vaultVolume,
        lastActivityAt: vaultLastActivity,
        details: {
          vaultAddress,
          network: ARC_TESTNET_NETWORK,
          chainId: ARC_TESTNET_CHAIN_ID,
          accountsCount: accounts.length,
        },
      },
      {
        id: "SESSION_KEYS",
        name: "ERC-4337 / ERC-6900 Session Keys",
        status: accounts.length > 0 || sessionKeys.length > 0 ? "OPERATIONAL" : "UNCONFIGURED",
        txCount: executedKeys.length,
        totalVolumeUsdc: sessionKeyVolume,
        lastActivityAt: sessionKeyLastActivity,
        details: {
          totalKeys: sessionKeys.length,
          activeKeys: activeSessionKeys.length,
          revokedKeys: sessionKeys.length - activeSessionKeys.length,
        },
      },
      {
        id: "ERC3009",
        name: "ERC-3009 Gasless USDC Mandates",
        status: "OPERATIONAL",
        txCount: erc3009Auths.length,
        totalVolumeUsdc: erc3009Volume,
        lastActivityAt: erc3009LastActivity,
        details: {
          chainId: ARC_TESTNET_CHAIN_ID,
          usdcContract: ARC_USDC_PREDEPLOY,
        },
      },
      {
        id: "X402",
        name: "Circle Gateway x402 Nanopayments",
        status: "OPERATIONAL",
        txCount: x402Logs.length,
        totalVolumeUsdc: x402Volume,
        lastActivityAt: x402LastActivity,
        details: {
          autoPayCapUsdc: X402_AUTO_PAY_CAP_USDC,
          totalProbes: x402Logs.length,
        },
      },
      {
        id: "FIAT",
        name: "Traditional Fiat Off-Ramp Rails",
        status: fiatStatus,
        txCount: fiatPayouts.length,
        totalVolumeUsdc: fiatVolume,
        lastActivityAt: fiatLastActivity,
        details: {
          supportedMethods: FIAT_METHOD_CATALOG.length,
          circleConfigured: Boolean(process.env.CIRCLE_API_KEY),
        },
      },
    ];

    const totalVolumeUsdc = roundUsdc(rails.reduce((sum, r) => sum + r.totalVolumeUsdc, 0));
    const activeRailsCount = rails.filter((r) => r.status === "OPERATIONAL").length;

    sendJson(200, {
      success: true,
      data: {
        rails,
        totalVolumeUsdc,
        activeRailsCount,
        updatedAt: new Date().toISOString(),
      },
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // 2. GET /api/rails/disbursal-vault
  // --------------------------------------------------------------------------
  if (method === "GET" && pathname === "/api/rails/disbursal-vault") {
    const vaultAddress = getVaultAddress();
    const vaultService = new DisbursalVaultService(vaultAddress, ARC_TESTNET_CHAIN_ID);

    let perTxCapUsdc = 500;
    let dailyCapUsdc = 5000;
    let dailySpentUsdc = 0;
    let vaultBalanceUsdc = 0;

    // Fallback caps from tenant's primary account
    try {
      const accounts = await TreasuryAccountsRepo.getAccountsByCompany(tenantId);
      const primary = accounts.find((a) => a.is_active) || accounts[0];
      if (primary) {
        perTxCapUsdc = Number(primary.per_tx_cap_usdc ?? 500);
        dailyCapUsdc = Number(primary.daily_cap_usdc ?? 5000);
      }
    } catch {
      // Keep defaults
    }

    // Attempt live on-chain reads with graceful fallback
    try {
      const caps = await vaultService.getCaps();
      perTxCapUsdc = roundUsdc(Number(caps.perTxCap) / 1_000_000);
      dailyCapUsdc = roundUsdc(Number(caps.dailyCap) / 1_000_000);
      dailySpentUsdc = roundUsdc(Number(caps.dailySpent) / 1_000_000);
    } catch {
      // Non-fatal if RPC unreachable or vault not deployed
    }

    try {
      const publicClient = ArcClientManager.getPublicClient();
      const usdcAddr =
        (process.env.ARC_USDC_ADDRESS as `0x${string}` | undefined) || ARC_CONSTANTS.USDC_PREDEPLOY;
      const rawBal = (await publicClient.readContract({
        address: usdcAddr,
        abi: ERC20_BALANCE_ABI,
        functionName: "balanceOf",
        args: [vaultAddress],
      })) as bigint;
      vaultBalanceUsdc = roundUsdc(Number(rawBal) / 1_000_000);
    } catch {
      vaultBalanceUsdc = 0;
    }

    const recentDisbursals: Array<Record<string, unknown>> = [];
    const inMemory = disbursalExecutionsByTenant.get(tenantId) ?? [];
    for (const item of inMemory) {
      recentDisbursals.push({
        executionId: item.executionId,
        accountId: item.accountId,
        vendorId: item.vendorId ?? null,
        invoiceId: item.invoiceId ?? null,
        payoutAddress: item.payoutAddress,
        amountUsdc: item.amountUsdc,
        status: item.status,
        simulated: item.simulated,
        txHash: item.txHash,
        idempotencyKey: item.idempotencyKey,
        executedAt: item.executedAt,
      });
    }

    try {
      const journal = await MasterJournalRepo.getEntriesByCompany(tenantId, 100);
      const vaultEntries = journal
        .filter((e) => {
          const act = (e.action_type || "").toUpperCase();
          return act.includes("DISBURSAL") || act.includes("VAULT") || act.includes("PAYMENT");
        })
        .reverse()
        .slice(0, 25);

      for (const entry of vaultEntries) {
        recentDisbursals.push({
          executionId: entry.sequence_id ? `jrn_${entry.sequence_id}` : entry.current_hash,
          accountId: entry.account_id,
          vendorId: null,
          invoiceId: entry.document_ref,
          payoutAddress: entry.debit_account,
          amountUsdc: Number(entry.amount_usdc) || 0,
          status: "EXECUTED",
          simulated: false,
          txHash: entry.current_hash ? `0x${entry.current_hash}` : null,
          idempotencyKey: entry.document_ref,
          executedAt: entry.timestamp
            ? new Date(entry.timestamp).toISOString()
            : new Date().toISOString(),
        });
      }
    } catch {
      // Non-fatal
    }

    const executorGranted = Boolean(
      process.env.BIZARC_EXECUTOR_PRIVATE_KEY || process.env.TEST_ADMIN_PRIVATE_KEY
    );
    const adminApprover =
      process.env.BIZARC_ADMIN_APPROVER || process.env.TEST_ADMIN_ADDRESS || null;

    sendJson(200, {
      success: true,
      data: {
        vaultAddress,
        network: ARC_TESTNET_NETWORK,
        chainId: ARC_TESTNET_CHAIN_ID,
        perTxCapUsdc,
        dailyCapUsdc,
        dailySpentUsdc,
        vaultBalanceUsdc,
        executorGranted,
        adminApprover,
        recentDisbursals,
      },
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // 3. POST /api/rails/disbursal-vault/execute
  // --------------------------------------------------------------------------
  if (method === "POST" && pathname === "/api/rails/disbursal-vault/execute") {
    if (!enforceMutationRbac(ctx)) return true;

    const parsedBody = await safeParseBody<{
      accountId?: string;
      vendorId?: string;
      payoutAddress?: string;
      amountUsdc?: number | string;
      invoiceId?: string;
      simulateOnly?: boolean;
      adminSignature?: string;
    }>(ctx);
    if (!parsedBody.ok) return true;
    const body = parsedBody.body;

    const accountId = typeof body.accountId === "string" ? body.accountId.trim() : "";
    const payoutAddressRaw = typeof body.payoutAddress === "string" ? body.payoutAddress.trim() : "";
    const amountUsdc = Number(body.amountUsdc);
    const simulateOnly = Boolean(body.simulateOnly);
    const vendorId = typeof body.vendorId === "string" ? body.vendorId.trim() : "";
    const invoiceId =
      typeof body.invoiceId === "string" && body.invoiceId.trim().length > 0
        ? body.invoiceId.trim()
        : `INV_${Date.now()}`;
    const adminSignature =
      typeof body.adminSignature === "string" && body.adminSignature.trim().length > 0
        ? (body.adminSignature.trim() as `0x${string}`)
        : undefined;

    if (!accountId) {
      sendJson(400, {
        success: false,
        error: "INVALID_PARAM",
        message: "accountId is required.",
      });
      return true;
    }

    if (!vendorId) {
      sendJson(400, {
        success: false,
        error: "INVALID_PARAM",
        message: "vendorId is required.",
      });
      return true;
    }

    if (!EVM_ADDRESS_RE.test(payoutAddressRaw)) {
      sendJson(400, {
        success: false,
        error: "INVALID_ADDRESS",
        message: "payoutAddress must be a valid 0x EVM address.",
      });
      return true;
    }

    if (!Number.isFinite(amountUsdc) || amountUsdc <= 0) {
      sendJson(400, {
        success: false,
        error: "INVALID_AMOUNT",
        message: "amountUsdc must be a positive number.",
      });
      return true;
    }

    // Enforce tenant vault pause state (fail closed on DB error)
    try {
      const contractPolicy = await GovernanceRepo.getDynamicPolicy(`contracts:${tenantId}`);
      const profile = contractPolicy?.profile as
        | { vaultPaused?: boolean; pausedReason?: string | null }
        | undefined;
      if (profile?.vaultPaused === true) {
        sendJson(409, {
          success: false,
          error: "VAULT_PAUSED",
          message: profile.pausedReason
            ? `DisbursalVault is currently paused for this organization: ${profile.pausedReason}`
            : "DisbursalVault is currently paused for this organization. Unpause the vault before executing disbursals.",
        });
        return true;
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to verify vault pause state.";
      sendJson(500, {
        success: false,
        error: "DB_ERROR",
        message: msg,
      });
      return true;
    }

    // Fail-closed tenant isolation: verify accountId belongs to tenantId
    let account: TreasuryAccountRecord | null = null;
    try {
      const tenantAccounts = await TreasuryAccountsRepo.getAccountsByCompany(tenantId);
      if (tenantAccounts.length === 0) {
        sendJson(404, {
          success: false,
          error: "ACCOUNT_NOT_FOUND",
          message: `No treasury accounts found for this organization; cannot verify account '${accountId}'.`,
        });
        return true;
      }
      account = tenantAccounts.find((a) => a.account_id === accountId) ?? null;
      if (!account) {
        sendJson(403, {
          success: false,
          error: "ACCOUNT_FORBIDDEN",
          message: `Treasury account '${accountId}' does not belong to this organization.`,
        });
        return true;
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to verify treasury account ownership.";
      sendJson(500, {
        success: false,
        error: "DB_ERROR",
        message: msg,
      });
      return true;
    }

    // Fail-closed tenant isolation: verify vendorId exists and belongs to tenantId
    let vendorName = vendorId;
    try {
      const vendor = await VendorMasterRepo.getVendorById(vendorId, tenantId);
      if (!vendor) {
        sendJson(404, {
          success: false,
          error: "VENDOR_NOT_FOUND",
          message: `Vendor '${vendorId}' was not found for this organization.`,
        });
        return true;
      }
      vendorName = vendor.name || vendorId;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to verify vendor ownership.";
      sendJson(500, {
        success: false,
        error: "DB_ERROR",
        message: msg,
      });
      return true;
    }

    const payoutAddress = getAddress(payoutAddressRaw) as `0x${string}`;
    const amountRaw = BigInt(Math.round(amountUsdc * 1_000_000));
    const idempotencyKey = DisbursalVaultService.generateIdempotencyKey(
      payoutAddress,
      invoiceId,
      amountRaw
    );
    const executionId = `dv_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const executedAt = new Date().toISOString();

    const perTxCap = Number(account?.per_tx_cap_usdc ?? process.env.SINGLE_TX_HUMAN_GATE_THRESHOLD_USDC ?? 500);
    const dailyCap = Number(account?.daily_cap_usdc ?? 5000);

    if (simulateOnly) {
      const exceedsPerTx = amountUsdc > perTxCap;
      const exceedsDaily = amountUsdc > dailyCap;
      const status = exceedsDaily
        ? "POLICY_CAP_EXCEEDED"
        : exceedsPerTx && !adminSignature
          ? "ESCALATE_TO_SPRS"
          : "SIMULATED_OK";
      const message = exceedsDaily
        ? `Dry-run: amount $${amountUsdc.toFixed(2)} exceeds daily cap ($${dailyCap.toFixed(2)} USDC).`
        : exceedsPerTx && !adminSignature
          ? `Dry-run: amount $${amountUsdc.toFixed(2)} exceeds per-tx autonomous threshold ($${perTxCap.toFixed(2)} USDC); EIP-712 admin signature required.`
          : `Dry-run passed policy and cap checks for $${amountUsdc.toFixed(2)} USDC to ${payoutAddress}.`;

      sendJson(200, {
        success: true,
        data: {
          executionId,
          status,
          txHash: null,
          simulated: true,
          amountUsdc: roundUsdc(amountUsdc),
          payoutAddress,
          idempotencyKey,
          message,
          executedAt,
        },
      });
      return true;
    }

    const hasLiveSigner = Boolean(
      process.env.BIZARC_EXECUTOR_PRIVATE_KEY || process.env.TEST_ADMIN_PRIVATE_KEY
    );

    if (hasLiveSigner) {
      try {
        const rail = new DisbursalVaultRail(getVaultAddress());
        const result = await rail.execute(
          {
            intentId: executionId,
            primaryAccountId: accountId,
            vendorId,
            vendorName,
            amountUsdc: roundUsdc(amountUsdc),
            payoutAddress,
            invoiceId,
            declaredReason: `API disbursal vault execution (${invoiceId})`,
          },
          [{ accountId, amountUsdc: roundUsdc(amountUsdc), isPrimary: true }],
          adminSignature
        );

        const record: DisbursalExecutionDto = {
          executionId,
          accountId,
          vendorId,
          invoiceId,
          status: result.status,
          txHash: result.txHash ?? null,
          simulated: false,
          amountUsdc: roundUsdc(amountUsdc),
          payoutAddress,
          idempotencyKey: result.idempotencyKey || idempotencyKey,
          message:
            result.error ||
            (result.success
              ? `Disbursal executed on Arc Testnet (${result.txHash ?? "confirmed"}).`
              : `Disbursal status: ${result.status}`),
          executedAt,
        };
        recordTenantDisbursal(tenantId, record);

        sendJson(200, {
          success: true,
          data: {
            executionId: record.executionId,
            status: record.status,
            txHash: record.txHash,
            simulated: false,
            amountUsdc: record.amountUsdc,
            payoutAddress: record.payoutAddress,
            idempotencyKey: record.idempotencyKey,
            message: record.message,
            executedAt: record.executedAt,
          },
        });
        return true;
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const fallbackRecord: DisbursalExecutionDto = {
          executionId,
          accountId,
          vendorId,
          invoiceId,
          status: "QUEUED_SIMULATED",
          txHash: null,
          simulated: true,
          amountUsdc: roundUsdc(amountUsdc),
          payoutAddress,
          idempotencyKey,
          message: `On-chain execution unavailable (${errMsg}); recorded as simulated queue entry.`,
          executedAt,
        };
        recordTenantDisbursal(tenantId, fallbackRecord);

        sendJson(200, {
          success: true,
          data: {
            executionId: fallbackRecord.executionId,
            status: fallbackRecord.status,
            txHash: null,
            simulated: true,
            amountUsdc: fallbackRecord.amountUsdc,
            payoutAddress: fallbackRecord.payoutAddress,
            idempotencyKey: fallbackRecord.idempotencyKey,
            message: fallbackRecord.message,
            executedAt: fallbackRecord.executedAt,
          },
        });
        return true;
      }
    }

    // No live signer key configured — record simulated/queued execution
    const queuedRecord: DisbursalExecutionDto = {
      executionId,
      accountId,
      vendorId,
      invoiceId,
      status: amountUsdc > perTxCap && !adminSignature ? "ESCALATE_TO_SPRS" : "QUEUED_SIMULATED",
      txHash: null,
      simulated: true,
      amountUsdc: roundUsdc(amountUsdc),
      payoutAddress,
      idempotencyKey,
      message:
        amountUsdc > perTxCap && !adminSignature
          ? `Amount $${amountUsdc.toFixed(2)} exceeds autonomous cap ($${perTxCap.toFixed(2)} USDC); awaiting EIP-712 admin approval.`
          : "No live executor private key configured; execution queued in simulated mode.",
      executedAt,
    };
    recordTenantDisbursal(tenantId, queuedRecord);

    sendJson(200, {
      success: true,
      data: {
        executionId: queuedRecord.executionId,
        status: queuedRecord.status,
        txHash: null,
        simulated: true,
        amountUsdc: queuedRecord.amountUsdc,
        payoutAddress: queuedRecord.payoutAddress,
        idempotencyKey: queuedRecord.idempotencyKey,
        message: queuedRecord.message,
        executedAt: queuedRecord.executedAt,
      },
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // 4. GET /api/rails/session-keys
  // --------------------------------------------------------------------------
  if (method === "GET" && pathname === "/api/rails/session-keys") {
    const rows = await queryTenantSessionKeys(tenantId);
    const sessionKeys = rows.map(mapSessionKeyRow);
    const activeCount = sessionKeys.filter((k) => k.isActive).length;
    const revokedCount = sessionKeys.length - activeCount;

    sendJson(200, {
      success: true,
      data: {
        sessionKeys,
        activeCount,
        revokedCount,
      },
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // 5. POST /api/rails/session-keys
  // --------------------------------------------------------------------------
  if (method === "POST" && pathname === "/api/rails/session-keys") {
    if (!enforceMutationRbac(ctx)) return true;

    const parsedBody = await safeParseBody<{
      accountId?: string;
      allowedRecipient?: string;
      maxAmountPerCycleUsdc?: number | string;
      cycleDurationSeconds?: number | string;
      validUntilTimestamp?: number | string;
      publicKeyHex?: string;
    }>(ctx);
    if (!parsedBody.ok) return true;
    const body = parsedBody.body;

    const accountId = typeof body.accountId === "string" ? body.accountId.trim() : "";
    const allowedRecipient =
      typeof body.allowedRecipient === "string" ? body.allowedRecipient.trim() : "";
    const maxAmountPerCycleUsdc = Number(body.maxAmountPerCycleUsdc);

    if (!accountId) {
      sendJson(400, {
        success: false,
        error: "INVALID_PARAM",
        message: "accountId is required.",
      });
      return true;
    }

    if (!EVM_ADDRESS_RE.test(allowedRecipient)) {
      sendJson(400, {
        success: false,
        error: "INVALID_ADDRESS",
        message: "allowedRecipient must be a valid 0x EVM address.",
      });
      return true;
    }

    if (!Number.isFinite(maxAmountPerCycleUsdc) || maxAmountPerCycleUsdc <= 0) {
      sendJson(400, {
        success: false,
        error: "INVALID_AMOUNT",
        message: "maxAmountPerCycleUsdc must be a positive number.",
      });
      return true;
    }

    // Verify account belongs to this tenant
    let account: TreasuryAccountRecord | null = null;
    try {
      account = await TreasuryAccountsRepo.getAccountByIdAndCompany(accountId, tenantId);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to verify treasury account.";
      sendJson(500, { success: false, error: "DB_ERROR", message: msg });
      return true;
    }

    if (!account) {
      sendJson(404, {
        success: false,
        error: "ACCOUNT_NOT_FOUND",
        message: `Treasury account '${accountId}' was not found for this organization.`,
      });
      return true;
    }

    const rawCycle = Number(body.cycleDurationSeconds);
    const cycleDurationSeconds =
      Number.isFinite(rawCycle) && rawCycle > 0 ? Math.floor(rawCycle) : 86400 * 30;

    const nowSec = Math.floor(Date.now() / 1000);
    const rawValidUntil = Number(body.validUntilTimestamp);
    const validUntilTimestamp =
      Number.isFinite(rawValidUntil) && rawValidUntil > nowSec
        ? Math.floor(rawValidUntil)
        : nowSec + 86400 * 90;

    const publicKeyHex =
      typeof body.publicKeyHex === "string" && body.publicKeyHex.trim().length > 0
        ? body.publicKeyHex.trim()
        : `0x04${crypto.randomBytes(32).toString("hex")}`;

    const sessionKeyId = `sk_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

    try {
      const insertRes = await DbClient.query<SessionKeyRecord>(
        `INSERT INTO session_key_registry (
           session_key_id, company_id, account_id, allowed_recipient,
           max_amount_per_cycle_usdc, cycle_duration_seconds, current_cycle_spent_usdc,
           valid_until_timestamp, last_executed_timestamp, public_key_hex, is_active, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW())
         RETURNING *;`,
        [
          sessionKeyId,
          tenantId,
          accountId,
          allowedRecipient.toLowerCase(),
          roundUsdc(maxAmountPerCycleUsdc),
          cycleDurationSeconds,
          0,
          validUntilTimestamp,
          null,
          publicKeyHex,
          true,
        ]
      );
      const created = insertRes.rows[0];

      sendJson(201, {
        success: true,
        data: mapSessionKeyRow(created),
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to create session key.";
      sendJson(500, { success: false, error: "SESSION_KEY_CREATE_FAILED", message: msg });
    }
    return true;
  }

  // --------------------------------------------------------------------------
  // 6. POST /api/rails/session-keys/:id/revoke
  // --------------------------------------------------------------------------
  if (method === "POST") {
    const revokeMatch = pathname.match(/^\/api\/rails\/session-keys\/([^/]+)\/revoke$/);
    if (revokeMatch) {
      if (!enforceMutationRbac(ctx)) return true;

      const sessionKeyId = safeDecodeParam(ctx, revokeMatch[1], "id");
      if (sessionKeyId === null) return true;

      try {
        const updateRes = await DbClient.query(
          `UPDATE session_key_registry
           SET is_active = FALSE, updated_at = NOW()
           WHERE session_key_id = $1 AND company_id = $2;`,
          [sessionKeyId, tenantId]
        );

        if ((updateRes.rowCount ?? 0) === 0) {
          sendJson(404, {
            success: false,
            error: "NOT_FOUND",
            message: `Session key '${sessionKeyId}' was not found for this organization.`,
          });
          return true;
        }

        sendJson(200, {
          success: true,
          data: {
            sessionKeyId,
            isActive: false,
            revokedAt: new Date().toISOString(),
          },
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Failed to revoke session key.";
        sendJson(500, { success: false, error: "SESSION_KEY_REVOKE_FAILED", message: msg });
      }
      return true;
    }
  }

  // --------------------------------------------------------------------------
  // 7. GET /api/rails/erc3009
  // --------------------------------------------------------------------------
  if (method === "GET" && pathname === "/api/rails/erc3009") {
    const authorizations = await queryTenantErc3009(tenantId, 50);
    sendJson(200, {
      success: true,
      data: {
        chainId: ARC_TESTNET_CHAIN_ID,
        usdcContract: ARC_USDC_PREDEPLOY,
        authorizations,
      },
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // 8. POST /api/rails/erc3009/prepare
  // --------------------------------------------------------------------------
  if (method === "POST" && pathname === "/api/rails/erc3009/prepare") {
    if (!enforceMutationRbac(ctx)) return true;

    const parsedBody = await safeParseBody<{
      from?: string;
      to?: string;
      amountUsdc?: number | string;
      validForSeconds?: number | string;
      method?: "transferWithAuthorization" | "receiveWithAuthorization";
    }>(ctx);
    if (!parsedBody.ok) return true;
    const body = parsedBody.body;

    const fromRaw = typeof body.from === "string" ? body.from.trim() : "";
    const toRaw = typeof body.to === "string" ? body.to.trim() : "";
    const amountUsdc = Number(body.amountUsdc);

    if (!EVM_ADDRESS_RE.test(fromRaw) || !EVM_ADDRESS_RE.test(toRaw)) {
      sendJson(400, {
        success: false,
        error: "INVALID_ADDRESS",
        message: "Both 'from' and 'to' must be valid 0x EVM addresses.",
      });
      return true;
    }

    if (!Number.isFinite(amountUsdc) || amountUsdc <= 0) {
      sendJson(400, {
        success: false,
        error: "INVALID_AMOUNT",
        message: "amountUsdc must be a positive number.",
      });
      return true;
    }

    const authMethod =
      body.method === "receiveWithAuthorization"
        ? "receiveWithAuthorization"
        : "transferWithAuthorization";
    const primaryType =
      authMethod === "receiveWithAuthorization"
        ? "ReceiveWithAuthorization"
        : "TransferWithAuthorization";

    const from = getAddress(fromRaw);
    const to = getAddress(toRaw);
    const nonce = `0x${crypto.randomBytes(32).toString("hex")}` as `0x${string}`;
    const amountRaw = BigInt(Math.round(amountUsdc * 1_000_000)).toString();
    const now = Math.floor(Date.now() / 1000);
    const validForRaw = Number(body.validForSeconds);
    const validFor = Number.isFinite(validForRaw) && validForRaw > 0 ? Math.floor(validForRaw) : 3600;
    const validAfter = now - 60;
    const validBefore = now + validFor;

    const typedData = {
      domain: {
        name: "USD Coin",
        version: "2",
        chainId: ARC_TESTNET_CHAIN_ID,
        verifyingContract: ARC_USDC_PREDEPLOY,
      },
      types: {
        [primaryType]: [
          { name: "from", type: "address" },
          { name: "to", type: "address" },
          { name: "value", type: "uint256" },
          { name: "validAfter", type: "uint256" },
          { name: "validBefore", type: "uint256" },
          { name: "nonce", type: "bytes32" },
        ],
      },
      primaryType,
      message: {
        from,
        to,
        value: amountRaw,
        validAfter: String(validAfter),
        validBefore: String(validBefore),
        nonce,
      },
    };

    sendJson(200, {
      success: true,
      data: {
        method: authMethod,
        chainId: ARC_TESTNET_CHAIN_ID,
        usdcContract: ARC_USDC_PREDEPLOY,
        nonce,
        amountRaw,
        validAfter,
        validBefore,
        typedData,
      },
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // 9. POST /api/rails/erc3009/submit
  // --------------------------------------------------------------------------
  if (method === "POST" && pathname === "/api/rails/erc3009/submit") {
    if (!enforceMutationRbac(ctx)) return true;

    const parsedBody = await safeParseBody<{
      from?: string;
      to?: string;
      value?: string | number;
      validAfter?: number | string;
      validBefore?: number | string;
      nonce?: string;
      signature?: string;
      method?: "transferWithAuthorization" | "receiveWithAuthorization";
      intentId?: string;
    }>(ctx);
    if (!parsedBody.ok) return true;
    const body = parsedBody.body;

    const fromRaw = typeof body.from === "string" ? body.from.trim() : "";
    const toRaw = typeof body.to === "string" ? body.to.trim() : "";
    const nonce = typeof body.nonce === "string" ? body.nonce.trim() : "";
    const signature = typeof body.signature === "string" ? body.signature.trim() : "";
    const validAfter = Number(body.validAfter);
    const validBefore = Number(body.validBefore);

    if (!EVM_ADDRESS_RE.test(fromRaw) || !EVM_ADDRESS_RE.test(toRaw)) {
      sendJson(400, {
        success: false,
        error: "INVALID_ADDRESS",
        message: "Both 'from' and 'to' must be valid 0x EVM addresses.",
      });
      return true;
    }

    if (!BYTES32_RE.test(nonce)) {
      sendJson(400, {
        success: false,
        error: "INVALID_NONCE",
        message: "nonce must be a valid 32-byte 0x hex string.",
      });
      return true;
    }

    if (!SIGNATURE_65B_RE.test(signature)) {
      sendJson(400, {
        success: false,
        error: "INVALID_SIGNATURE_FORMAT",
        message: "signature must be a 65-byte 0x hex EIP-712 signature.",
      });
      return true;
    }

    if (!Number.isFinite(validAfter) || !Number.isFinite(validBefore)) {
      sendJson(400, {
        success: false,
        error: "INVALID_TIME_WINDOW",
        message: "validAfter and validBefore must be valid Unix timestamps.",
      });
      return true;
    }

    const validAfterSec = Math.floor(validAfter);
    const validBeforeSec = Math.floor(validBefore);
    if (validAfterSec > validBeforeSec) {
      sendJson(400, {
        success: false,
        error: "INVALID_TIME_WINDOW",
        message: "validAfter must be less than or equal to validBefore.",
      });
      return true;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (nowSec < validAfterSec) {
      sendJson(400, {
        success: false,
        error: "AUTHORIZATION_NOT_YET_VALID",
        message: `ERC-3009 authorization is not yet valid until ${new Date(validAfterSec * 1000).toISOString()}.`,
      });
      return true;
    }

    if (nowSec > validBeforeSec) {
      sendJson(400, {
        success: false,
        error: "AUTHORIZATION_EXPIRED",
        message: `ERC-3009 authorization expired at ${new Date(validBeforeSec * 1000).toISOString()}.`,
      });
      return true;
    }

    let valueBigInt: bigint;
    try {
      valueBigInt = BigInt(String(body.value ?? ""));
      if (valueBigInt <= 0n) {
        throw new Error("Value must be positive");
      }
    } catch {
      sendJson(400, {
        success: false,
        error: "INVALID_VALUE",
        message: "value must be a positive integer string in 6-decimal atomic USDC units.",
      });
      return true;
    }

    // Replay defense
    try {
      const alreadyUsed = await Erc3009Repo.isNonceExecuted(nonce);
      if (alreadyUsed) {
        sendJson(409, {
          success: false,
          error: "NONCE_ALREADY_USED",
          message: `ERC-3009 nonce ${nonce} has already been executed.`,
        });
        return true;
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to check ERC-3009 nonce.";
      sendJson(500, { success: false, error: "DB_ERROR", message: msg });
      return true;
    }

    const fromAddress = getAddress(fromRaw) as `0x${string}`;
    const toAddress = getAddress(toRaw) as `0x${string}`;
    const authMethod =
      body.method === "receiveWithAuthorization"
        ? "receiveWithAuthorization"
        : "transferWithAuthorization";
    const primaryType =
      authMethod === "receiveWithAuthorization"
        ? ("ReceiveWithAuthorization" as const)
        : ("TransferWithAuthorization" as const);

    let signatureValid = false;
    try {
      signatureValid = await verifyTypedData({
        address: fromAddress,
        domain: {
          name: "USD Coin",
          version: "2",
          chainId: BigInt(ARC_TESTNET_CHAIN_ID),
          verifyingContract: ARC_USDC_PREDEPLOY,
        },
        types: {
          [primaryType]: [
            { name: "from", type: "address" },
            { name: "to", type: "address" },
            { name: "value", type: "uint256" },
            { name: "validAfter", type: "uint256" },
            { name: "validBefore", type: "uint256" },
            { name: "nonce", type: "bytes32" },
          ],
        },
        primaryType,
        message: {
          from: fromAddress,
          to: toAddress,
          value: valueBigInt,
          validAfter: BigInt(validAfterSec),
          validBefore: BigInt(validBeforeSec),
          nonce: nonce as `0x${string}`,
        },
        signature: signature as `0x${string}`,
      });
    } catch {
      signatureValid = false;
    }

    if (!signatureValid) {
      sendJson(400, {
        success: false,
        error: "INVALID_SIGNATURE",
        message: "EIP-712 signature verification failed for the specified 'from' address.",
      });
      return true;
    }

    const executedAt = new Date().toISOString();
    const amountUsdc = roundUsdc(Number(valueBigInt) / 1_000_000);
    const intentId =
      typeof body.intentId === "string" && body.intentId.trim().length > 0
        ? body.intentId.trim()
        : null;

    let txHash: string | null = null;
    let relayStatus: "RELAYED" | "PENDING_RELAY" = "PENDING_RELAY";
    let relayMessage: string | undefined;

    const hasRelayerSigner = Boolean(
      process.env.BIZARC_EXECUTOR_PRIVATE_KEY || process.env.TEST_ADMIN_PRIVATE_KEY
    );

    if (hasRelayerSigner && authMethod === "transferWithAuthorization") {
      try {
        const parsedSig = parseSignature(signature as `0x${string}`);
        const v = parsedSig.v !== undefined ? Number(parsedSig.v) : parsedSig.yParity + 27;
        const erc3009Rail = new Erc3009AuthorizationRail(
          BigInt(ARC_TESTNET_CHAIN_ID),
          ARC_USDC_PREDEPLOY
        );
        const railResult = await erc3009Rail.execute(
          {
            intentId: intentId ?? `erc3009_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`,
            primaryAccountId: "erc3009_direct",
            vendorId: "erc3009_recipient",
            vendorName: toAddress,
            amountUsdc,
            payoutAddress: toAddress,
            declaredReason: "API ERC-3009 authorization relay",
          },
          [{ accountId: "erc3009_direct", amountUsdc, isPrimary: true }],
          {
            from: fromAddress,
            to: toAddress,
            value: valueBigInt,
            validAfter: validAfterSec,
            validBefore: validBeforeSec,
            nonce: nonce as `0x${string}`,
            v,
            r: parsedSig.r,
            s: parsedSig.s,
          }
        );

        if (railResult.success && railResult.txHash) {
          txHash = railResult.txHash;
          relayStatus = "RELAYED";
          relayMessage = `Relayed on-chain via ERC-3009 (${railResult.txHash}).`;
        } else {
          relayMessage = railResult.error
            ? `On-chain relay deferred (${railResult.error}); recorded as PENDING_RELAY.`
            : "On-chain relay did not complete; recorded as PENDING_RELAY.";
        }
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : String(err);
        relayMessage = `On-chain relay unavailable (${errMsg}); recorded as PENDING_RELAY.`;
      }
    } else if (!hasRelayerSigner) {
      relayMessage = "No relayer signer configured; authorization verified and recorded as PENDING_RELAY.";
    } else {
      relayMessage = `Method '${authMethod}' verified and recorded as PENDING_RELAY.`;
    }

    try {
      await DbClient.query(
        `INSERT INTO erc3009_authorizations
           (nonce, company_id, from_address, to_address, amount_raw, valid_after, valid_before, intent_id, tx_hash, executed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
         ON CONFLICT (nonce) DO UPDATE SET
           company_id = EXCLUDED.company_id,
           tx_hash = COALESCE(EXCLUDED.tx_hash, erc3009_authorizations.tx_hash);`,
        [
          nonce.toLowerCase(),
          tenantId,
          fromAddress.toLowerCase(),
          toAddress.toLowerCase(),
          valueBigInt.toString(),
          validAfterSec,
          validBeforeSec,
          intentId,
          txHash,
        ]
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to record ERC-3009 authorization.";
      sendJson(500, { success: false, error: "ERC3009_RECORD_FAILED", message: msg });
      return true;
    }

    sendJson(200, {
      success: true,
      data: {
        nonce: nonce.toLowerCase(),
        status: relayStatus === "RELAYED" ? "EXECUTED" : "PENDING_RELAY",
        relayStatus,
        txHash,
        from: fromAddress,
        to: toAddress,
        amountUsdc,
        executedAt,
        ...(relayMessage ? { message: relayMessage } : {}),
      },
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // 10. GET /api/rails/x402/logs
  // --------------------------------------------------------------------------
  if (method === "GET" && pathname === "/api/rails/x402/logs") {
    const logs = x402LogsByTenant.get(tenantId) ?? [];
    sendJson(200, {
      success: true,
      data: {
        logs,
        autoPayCapUsdc: X402_AUTO_PAY_CAP_USDC,
        totalProbes: logs.length,
      },
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // 11. POST /api/rails/x402/test
  // --------------------------------------------------------------------------
  if (method === "POST" && pathname === "/api/rails/x402/test") {
    if (!enforceMutationRbac(ctx)) return true;

    const parsedBody = await safeParseBody<{
      url?: string;
      method?: "GET" | "POST";
      maxPriceUsdc?: number | string;
      dryRun?: boolean;
    }>(ctx);
    if (!parsedBody.ok) return true;
    const body = parsedBody.body;

    const rawUrl = typeof body.url === "string" ? body.url.trim() : "";
    let parsedUrl: URL;
    try {
      parsedUrl = await assertSafeExternalUrl(rawUrl);
    } catch (err: unknown) {
      const msg =
        err instanceof SsrfBlockedError
          ? err.message
          : err instanceof Error
            ? err.message
            : "Outbound URL failed SSRF validation.";
      sendJson(400, {
        success: false,
        error: "SSRF_BLOCKED",
        message: msg,
      });
      return true;
    }

    const probeMethod: "GET" | "POST" = body.method === "POST" ? "POST" : "GET";
    const maxPriceRaw = Number(body.maxPriceUsdc);
    const maxPriceUsdc =
      Number.isFinite(maxPriceRaw) && maxPriceRaw > 0 ? maxPriceRaw : X402_AUTO_PAY_CAP_USDC;
    const dryRun = body.dryRun !== false;

    const logId = `x402_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const startMs = Date.now();
    const probedAt = new Date().toISOString();

    let logEntry: X402LogDto;
    try {
      const response = await fetch(parsedUrl.toString(), {
        method: probeMethod,
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      });
      const latencyMs = Date.now() - startMs;
      const rawHeader =
        response.headers.get("www-authenticate") ??
        response.headers.get("payment-required") ??
        response.headers.get("x-payment-required");

      if (response.status === 402) {
        const parsed = rawHeader
          ? parseX402ChallengeHeader(rawHeader)
          : { amountUsdc: null, payTo: null };
        const withinCap = parsed.amountUsdc === null || parsed.amountUsdc <= maxPriceUsdc;

        logEntry = {
          id: logId,
          url: parsedUrl.toString(),
          method: probeMethod,
          httpStatus: 402,
          challengeDetected: true,
          amountUsdc: parsed.amountUsdc,
          payTo: parsed.payTo,
          withinCap,
          dryRun,
          status: withinCap ? "CHALLENGE_402" : "CAP_EXCEEDED",
          latencyMs,
          rawChallengeHeader: rawHeader,
          message: withinCap
            ? `HTTP 402 Payment Required challenge detected${parsed.amountUsdc !== null ? ` ($${parsed.amountUsdc} USDC)` : ""}.`
            : `HTTP 402 challenge amount ($${parsed.amountUsdc} USDC) exceeds maxPriceUsdc cap ($${maxPriceUsdc} USDC).`,
          probedAt,
        };
      } else if (response.ok) {
        logEntry = {
          id: logId,
          url: parsedUrl.toString(),
          method: probeMethod,
          httpStatus: response.status,
          challengeDetected: false,
          amountUsdc: 0,
          payTo: null,
          withinCap: true,
          dryRun,
          status: "OK_FREE",
          latencyMs,
          rawChallengeHeader: rawHeader,
          message: `Endpoint responded HTTP ${response.status} without requiring x402 payment.`,
          probedAt,
        };
      } else {
        logEntry = {
          id: logId,
          url: parsedUrl.toString(),
          method: probeMethod,
          httpStatus: response.status,
          challengeDetected: false,
          amountUsdc: null,
          payTo: null,
          withinCap: true,
          dryRun,
          status: "HTTP_ERROR",
          latencyMs,
          rawChallengeHeader: rawHeader,
          message: `Endpoint returned HTTP ${response.status}.`,
          probedAt,
        };
      }
    } catch (err: unknown) {
      const latencyMs = Date.now() - startMs;
      const errMsg = err instanceof Error ? err.message : String(err);
      logEntry = {
        id: logId,
        url: parsedUrl.toString(),
        method: probeMethod,
        httpStatus: 0,
        challengeDetected: false,
        amountUsdc: null,
        payTo: null,
        withinCap: true,
        dryRun,
        status: "NETWORK_ERROR",
        latencyMs,
        rawChallengeHeader: null,
        message: `Probe failed: ${errMsg}`,
        probedAt,
      };
    }

    recordTenantX402Log(tenantId, logEntry);
    sendJson(200, {
      success: true,
      data: logEntry,
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // 12. GET /api/rails/fiat
  // --------------------------------------------------------------------------
  if (method === "GET" && pathname === "/api/rails/fiat") {
    let payouts: FiatPayoutDto[] = [];
    try {
      const rows = await FiatPayoutRepo.getPayoutsByCompany(tenantId, 50);
      payouts = rows.map(mapFiatPayoutRow);
    } catch {
      payouts = [];
    }

    sendJson(200, {
      success: true,
      data: {
        methods: FIAT_METHOD_CATALOG,
        payouts,
      },
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // 13. POST /api/rails/fiat/dispatch
  // --------------------------------------------------------------------------
  if (method === "POST" && pathname === "/api/rails/fiat/dispatch") {
    if (!enforceMutationRbac(ctx)) return true;

    const parsedBody = await safeParseBody<{
      accountId?: string;
      vendorId?: string;
      amountUsdc?: number | string;
      method?: FiatMethodCode;
      invoiceRef?: string;
      adminSignature?: string;
      beneficiary?: {
        accountHolderName?: string;
        accountNumberOrIban?: string;
        routingOrSwiftOrSortCode?: string;
        bankCountry?: string;
        bankName?: string;
      };
    }>(ctx);
    if (!parsedBody.ok) return true;
    const body = parsedBody.body;

    const accountId = typeof body.accountId === "string" ? body.accountId.trim() : "";
    const vendorId = typeof body.vendorId === "string" ? body.vendorId.trim() : "";
    const amountUsdc = Number(body.amountUsdc);
    const methodCode =
      typeof body.method === "string"
        ? (body.method.toUpperCase() as FiatMethodCode)
        : ("" as FiatMethodCode);
    const methodInfo = FIAT_METHOD_MAP[methodCode];
    const beneficiary = body.beneficiary;
    const invoiceRef =
      typeof body.invoiceRef === "string" && body.invoiceRef.trim().length > 0
        ? body.invoiceRef.trim()
        : null;
    const adminSignature =
      typeof body.adminSignature === "string" && body.adminSignature.trim().length > 0
        ? (body.adminSignature.trim() as `0x${string}`)
        : undefined;

    if (!accountId || !vendorId) {
      sendJson(400, {
        success: false,
        error: "INVALID_PARAM",
        message: "accountId and vendorId are required.",
      });
      return true;
    }

    if (!Number.isFinite(amountUsdc) || amountUsdc <= 0) {
      sendJson(400, {
        success: false,
        error: "INVALID_AMOUNT",
        message: "amountUsdc must be a positive number.",
      });
      return true;
    }

    if (!methodInfo) {
      sendJson(400, {
        success: false,
        error: "INVALID_METHOD",
        message: "method must be one of ACH, WIRE, SEPA, FASTER_PAYMENTS, or INSTANT_RTP.",
      });
      return true;
    }

    if (
      !beneficiary ||
      typeof beneficiary !== "object" ||
      !beneficiary.accountHolderName?.trim() ||
      !beneficiary.accountNumberOrIban?.trim() ||
      !beneficiary.routingOrSwiftOrSortCode?.trim() ||
      !beneficiary.bankCountry?.trim()
    ) {
      sendJson(400, {
        success: false,
        error: "INCOMPLETE_BENEFICIARY",
        message:
          "beneficiary must include accountHolderName, accountNumberOrIban, routingOrSwiftOrSortCode, and bankCountry.",
      });
      return true;
    }

    // 1. Fail-closed tenant isolation: verify accountId belongs to tenantId
    let account: TreasuryAccountRecord | null = null;
    try {
      const tenantAccounts = await TreasuryAccountsRepo.getAccountsByCompany(tenantId);
      if (tenantAccounts.length === 0) {
        sendJson(404, {
          success: false,
          error: "ACCOUNT_NOT_FOUND",
          message: `No treasury accounts found for this organization; cannot verify account '${accountId}'.`,
        });
        return true;
      }
      account = tenantAccounts.find((a) => a.account_id === accountId) ?? null;
      if (!account) {
        sendJson(403, {
          success: false,
          error: "ACCOUNT_FORBIDDEN",
          message: `Treasury account '${accountId}' does not belong to this organization.`,
        });
        return true;
      }
      if (!account.is_active) {
        sendJson(403, {
          success: false,
          error: "ACCOUNT_INACTIVE",
          message: `Treasury account '${accountId}' is inactive and cannot dispatch fiat payouts.`,
        });
        return true;
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to verify treasury account.";
      sendJson(500, { success: false, error: "DB_ERROR", message: msg });
      return true;
    }

    // 2. Fail-closed tenant isolation: verify vendorId belongs to tenantId
    let vendorName = vendorId;
    try {
      const vendor = await VendorMasterRepo.getVendorById(vendorId, tenantId);
      if (!vendor) {
        sendJson(404, {
          success: false,
          error: "VENDOR_NOT_FOUND",
          message: `Vendor '${vendorId}' was not found for this organization.`,
        });
        return true;
      }
      vendorName = vendor.name || vendorId;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to verify vendor ownership.";
      sendJson(500, { success: false, error: "DB_ERROR", message: msg });
      return true;
    }

    // 3. Enforce account policy cap & recorded available balance check
    const roundedAmount = roundUsdc(amountUsdc);
    const totalRequiredUsdc = roundUsdc(roundedAmount + methodInfo.feeEstimateUsdc);

    if (
      account.daily_cap_usdc !== undefined &&
      account.daily_cap_usdc > 0 &&
      roundedAmount > account.daily_cap_usdc
    ) {
      sendJson(400, {
        success: false,
        error: "POLICY_CAP_EXCEEDED",
        message: `Requested payout ($${roundedAmount.toFixed(2)} USDC) exceeds account daily cap ($${account.daily_cap_usdc.toFixed(2)} USDC).`,
      });
      return true;
    }

    try {
      const balRes = await DbClient.query<{
        available_balance_usdc: string | number | null;
        liquid_cash_usdc: string | number | null;
      }>(
        `SELECT available_balance_usdc, liquid_cash_usdc
         FROM dynamic_safe_to_invest
         WHERE account_id = $1
         ORDER BY record_id DESC
         LIMIT 1;`,
        [accountId]
      );
      let availableBalance: number;
      if (balRes.rows.length > 0) {
        const rawBalance = balRes.rows[0].available_balance_usdc ?? balRes.rows[0].liquid_cash_usdc;
        const parsedBalance = rawBalance !== null && rawBalance !== undefined ? Number(rawBalance) : NaN;
        availableBalance = Number.isFinite(parsedBalance) ? parsedBalance : 0;
      } else {
        // Fail-closed when dynamic_safe_to_invest has 0 rows (treasury_accounts has no liquid_usdc_balance column
        // in schema; honor optional property if present on record, otherwise fail closed at 0).
        const accountFallbackRaw = (account as unknown as { liquid_usdc_balance?: string | number }).liquid_usdc_balance;
        const parsedFallback =
          accountFallbackRaw !== undefined && accountFallbackRaw !== null
            ? Number(accountFallbackRaw)
            : NaN;
        availableBalance = Number.isFinite(parsedFallback) ? parsedFallback : 0;
      }

      if (!Number.isFinite(availableBalance) || totalRequiredUsdc > availableBalance) {
        sendJson(400, {
          success: false,
          error: "INSUFFICIENT_FUNDS",
          message: `Insufficient available balance on account '${accountId}': required $${totalRequiredUsdc.toFixed(2)} USDC (including $${methodInfo.feeEstimateUsdc.toFixed(2)} fee), available $${(Number.isFinite(availableBalance) ? availableBalance : 0).toFixed(2)} USDC.`,
        });
        return true;
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to verify account balance.";
      sendJson(500, { success: false, error: "DB_ERROR", message: msg });
      return true;
    }

    // 4. Persist beneficiary bank details scoped to tenant
    let beneficiaryBankId: string | null = null;
    try {
      const savedBank = await VendorBankRepo.createBankAccount({
        vendor_id: vendorId,
        company_id: tenantId,
        account_holder_name: beneficiary.accountHolderName.trim(),
        iban_account_number: beneficiary.accountNumberOrIban.trim(),
        routing_swift: beneficiary.routingOrSwiftOrSortCode.trim(),
        bank_name: beneficiary.bankName?.trim() || undefined,
        bank_country: beneficiary.bankCountry.trim().toUpperCase(),
        is_verified: true,
        verified_by_admin: ctx.auth?.user?.user_id || ctx.auth?.session?.operatorId || "API_OPERATOR",
        payment_sub_method: methodInfo.backendSubMethod,
      });
      beneficiaryBankId = savedBank.bank_account_id;
    } catch (err: unknown) {
      const statusCode = (err as { statusCode?: number })?.statusCode === 409 ? 409 : 500;
      const msg = err instanceof Error ? err.message : "Failed to persist beneficiary bank details.";
      sendJson(statusCode, {
        success: false,
        error: statusCode === 409 ? "TENANT_CONFLICT" : "BENEFICIARY_PERSIST_FAILED",
        message: msg,
      });
      return true;
    }

    const payoutId = `payout_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const etaMs =
      methodCode === "INSTANT_RTP"
        ? 15_000
        : methodCode === "SEPA"
          ? 30_000
          : methodCode === "FASTER_PAYMENTS"
            ? 120_000
            : methodCode === "WIRE"
              ? 4 * 3600_000
              : 24 * 3600_000;
    const estimatedArrival = new Date(Date.now() + etaMs);
    const docRef = invoiceRef || payoutId;

    const liveFiatConfigured = Boolean(
      process.env.CIRCLE_API_KEY &&
        process.env.FIAT_SETTLEMENT_VAULT_ADDRESS &&
        (process.env.BIZARC_EXECUTOR_PRIVATE_KEY || process.env.TEST_ADMIN_PRIVATE_KEY)
    );

    // 5. Route through FiatPayoutRail when live provider + settlement signer are configured
    if (liveFiatConfigured) {
      try {
        const fiatRail = new FiatPayoutRail({
          singleTxHumanGateThresholdUsdc: account.per_tx_cap_usdc,
          fiatSettlementMethod: methodInfo.backendSubMethod as
            | "FEDWIRE"
            | "ACH"
            | "SEPA"
            | "SWIFT"
            | "PUSH_TO_CARD",
        });

        const railResult = await fiatRail.execute(
          {
            intentId: payoutId,
            primaryAccountId: accountId,
            vendorId,
            vendorName,
            amountUsdc: roundedAmount,
            invoiceId: invoiceRef ?? undefined,
            declaredReason: `API fiat ${methodCode} payout (${docRef})`,
            beneficiaryBank: {
              accountHolderName: beneficiary.accountHolderName.trim(),
              ibanOrAccountNumber: beneficiary.accountNumberOrIban.trim(),
              routingOrSwift: beneficiary.routingOrSwiftOrSortCode.trim(),
              bankCountry: beneficiary.bankCountry.trim().toUpperCase(),
              bankName: beneficiary.bankName?.trim(),
              paymentSubMethod: methodInfo.backendSubMethod,
            },
            ...( { companyId: tenantId } as Record<string, unknown> ),
          },
          [{ accountId, amountUsdc: roundedAmount, isPrimary: true }],
          adminSignature
        );

        if (railResult.status === "ESCALATE_TO_SPRS") {
          sendJson(202, {
            success: true,
            data: {
              payoutId,
              accountId,
              vendorId,
              amountUsdc: roundedAmount,
              feeUsdc: methodInfo.feeEstimateUsdc,
              method: methodCode,
              subMethod: methodInfo.backendSubMethod,
              status: "ESCALATED",
              settlementMode: "SPRS_APPROVAL_REQUIRED",
              sprsRequestId: railResult.sprsRequestId ?? null,
              beneficiaryBankId,
              message: railResult.error,
            },
          });
          return true;
        }

        if (railResult.success && railResult.fiatPayoutId) {
          const persisted = await FiatPayoutRepo.getPayoutById(railResult.fiatPayoutId);

          await MasterJournalRepo.appendEntry({
            account_id: accountId,
            company_id: tenantId,
            action_type: `FIAT_PAYOUT_${methodCode}`,
            debit_account: `Expense:Vendor:${vendorId}`,
            credit_account: `Asset:Cash:USDC:${accountId}`,
            amount_usdc: roundedAmount,
            document_ref: docRef,
          }).catch(() => {});

          await AuditLogRepo.appendAuditLog({
            account_id: accountId,
            company_id: tenantId,
            action_type: `FIAT_PAYOUT_LIVE_${methodCode}`,
            amount_usdc: roundedAmount,
            is_autonomous: !adminSignature,
            tx_hash: railResult.txHash ?? null,
            counterparty_address: null,
            reason: `Dispatched live fiat ${methodCode} payout to vendor '${vendorId}' via Circle Mint.`,
            pre_state_snapshot: { accountId, vendorId, method: methodCode, amountUsdc: roundedAmount },
            post_state_snapshot: {
              payoutId: railResult.fiatPayoutId,
              settlementMode: "LIVE_PROVIDER",
              txHash: railResult.txHash ?? null,
              beneficiaryBankId,
            },
            actor_agent: ctx.auth?.user?.user_id || ctx.auth?.session?.operatorId || "API_OPERATOR",
          }).catch(() => {});

          const dto: FiatPayoutDto = persisted
            ? {
                ...mapFiatPayoutRow(persisted),
                settlementMode: "LIVE_PROVIDER",
                beneficiaryBankId,
              }
            : {
                payoutId: railResult.fiatPayoutId,
                accountId,
                vendorId,
                amountUsdc: roundedAmount,
                feeUsdc: methodInfo.feeEstimateUsdc,
                method: methodCode,
                subMethod: methodInfo.backendSubMethod,
                status: "PROCESSING",
                settlementMode: "LIVE_PROVIDER",
                beneficiaryBankId,
                circlePayoutRef: railResult.cardPayoutRef ?? null,
                burnTxHash: railResult.txHash ?? null,
                invoiceRef,
                imadOmadTrace: railResult.imadOmadTrace ?? null,
                estimatedArrival: railResult.estimatedArrivalTimestamp ?? estimatedArrival.toISOString(),
                createdAt: new Date().toISOString(),
                settledAt: null,
              };

          sendJson(201, {
            success: true,
            data: dto,
          });
          return true;
        }

        if (railResult.status === "REJECTED_BY_POLICY") {
          const reason = railResult.error || "Fiat payout was rejected by settlement policy.";
          const isUpstreamFailure =
            reason.includes("Circle Mint") || reason.includes("Arc L1 USDC settlement");
          sendJson(isUpstreamFailure ? 502 : 422, {
            success: false,
            error: isUpstreamFailure ? "FIAT_PROVIDER_FAILED" : "REJECTED_BY_POLICY",
            message: reason,
          });
          return true;
        }

        sendJson(502, {
          success: false,
          error: "FIAT_PROVIDER_FAILED",
          message: railResult.error || "Live fiat payout rail did not complete settlement.",
        });
        return true;
      } catch (err: unknown) {
        const msg =
          err instanceof Error ? err.message : "Live fiat payout provider execution failed.";
        sendJson(502, {
          success: false,
          error: "FIAT_PROVIDER_UNAVAILABLE",
          message: msg,
        });
        return true;
      }
    }

    // 6. Unconfigured live provider (liveFiatConfigured === false): record explicit QUEUED_MANUAL_SETTLEMENT
    try {
      const created = await FiatPayoutRepo.createPayoutRecord({
        payout_id: payoutId,
        account_id: accountId,
        company_id: tenantId,
        vendor_id: vendorId,
        amount_usdc: roundedAmount,
        fee_usdc: methodInfo.feeEstimateUsdc,
        status: "INITIATED",
        beneficiary_bank_id: beneficiaryBankId,
        invoice_ref: invoiceRef,
        estimated_arrival: estimatedArrival,
        sub_method: methodInfo.backendSubMethod,
        circle_payout_ref: null,
      });

      await MasterJournalRepo.appendEntry({
        account_id: accountId,
        company_id: tenantId,
        action_type: `FIAT_PAYOUT_QUEUED_${methodCode}`,
        debit_account: `Expense:Vendor:${vendorId}`,
        credit_account: `Asset:Cash:USDC:${accountId}`,
        amount_usdc: roundedAmount,
        document_ref: docRef,
      }).catch(() => {});

      await AuditLogRepo.appendAuditLog({
        account_id: accountId,
        company_id: tenantId,
        action_type: "FIAT_PAYOUT_QUEUED_MANUAL_SETTLEMENT",
        amount_usdc: roundedAmount,
        is_autonomous: false,
        tx_hash: null,
        counterparty_address: null,
        reason: `Queued manual fiat ${methodCode} settlement for vendor '${vendorId}' (live fiat provider not configured or unavailable).`,
        pre_state_snapshot: { accountId, vendorId, method: methodCode, amountUsdc: roundedAmount },
        post_state_snapshot: {
          payoutId,
          status: created.status,
          settlementMode: "QUEUED_MANUAL_SETTLEMENT",
          beneficiaryBankId,
        },
        actor_agent: ctx.auth?.user?.user_id || ctx.auth?.session?.operatorId || "API_OPERATOR",
      }).catch(() => {});

      sendJson(201, {
        success: true,
        data: {
          ...mapFiatPayoutRow(created),
          settlementMode: "QUEUED_MANUAL_SETTLEMENT",
          beneficiaryBankId,
        },
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to dispatch fiat payout.";
      sendJson(500, { success: false, error: "FIAT_DISPATCH_FAILED", message: msg });
    }
    return true;
  }

  return false;
};
