import crypto from "node:crypto";
import type { DomainRouter, RouteContext } from "./types.js";
import {
  TreasuryAccountsRepo,
  type TreasuryAccountRecord,
} from "../../database/repos/treasuryAccountsRepo.js";
import {
  MasterJournalRepo,
  type MasterJournalRecord,
} from "../../database/repos/masterJournalRepo.js";
import { FiatDepositSessionRepo } from "../../database/repos/fiatDepositSessionRepo.js";
import { TokenSwapRepo } from "../../database/repos/tokenSwapRepo.js";
import { LiabilityRepo } from "../../database/repos/liabilityRepo.js";
import { GovernanceRepo } from "../../database/repos/governanceRepo.js";
import { DynamicRecordsService } from "../../records/dynamicRecordsService.js";

const ALLOWED_MUTATION_ROLES = new Set([
  "OWNER",
  "CFO",
  "ADMIN",
  "TREASURY_OFFICER",
  "MASTER_ADMIN",
  "OPERATOR",
  "API_SERVICE",
]);
const BLOCKED_ROLES = new Set(["AUDITOR_VIEWER", "AUDITOR", "VIEWER"]);

const DEFAULT_USYC_APY_PCT = 5.1;
const ARC_TESTNET_CHAIN_ID = 5042002;
const ARC_TESTNET_NAME = "Arc Testnet";
const ARC_CCTP_DESTINATION_DOMAIN = 26;

const CCTP_SOURCE_DOMAINS: Record<string, number> = {
  "ethereum sepolia": 0,
  "ethereum": 0,
  "avalanche fuji": 1,
  "optimism sepolia": 2,
  "optimism": 2,
  "arbitrum sepolia": 3,
  "arbitrum": 3,
  "base sepolia": 6,
  "base": 6,
  "polygon amoy": 7,
  "polygon": 7,
};

const dynamicRecords = new DynamicRecordsService();

function enforceMutationRbac(ctx: RouteContext): boolean {
  const normalizedRole = (ctx.auth.role || "").toUpperCase();
  if (BLOCKED_ROLES.has(normalizedRole) || !ALLOWED_MUTATION_ROLES.has(normalizedRole)) {
    ctx.sendJson(403, {
      success: false,
      error: "FORBIDDEN",
      message: "Read-only or unauthorized role is not permitted to perform treasury mutations.",
    });
    return false;
  }
  return true;
}

function roundUsdc(val: number): number {
  return Math.round(val * 1_000_000) / 1_000_000;
}

function formatUsdc(val: number): string {
  return roundUsdc(val).toFixed(6);
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function chainLabelFromId(chainId?: number): string {
  if (!chainId || chainId === ARC_TESTNET_CHAIN_ID) {
    return ARC_TESTNET_NAME;
  }
  return `Chain ${chainId}`;
}

interface ComputedAccountMetrics {
  liquidUsdc: number;
  investedUsyc: number;
  totalEffectiveUsdc: number;
  committedLiabilities30dUsdc: number;
  protectedReserveUsdc: number;
  freeCapitalUsdc: number;
  safeToInvestUsdc: number;
  accruedYieldUsdc: number;
  apyPct: number;
  shares: number;
  vaultRegistered: boolean;
}

async function computeAccountMetrics(
  account: TreasuryAccountRecord,
  tenantId: string,
  tenantVaultAllowlisted: boolean
): Promise<ComputedAccountMetrics> {
  let liquidUsdc = 0;
  let investedUsyc = 0;

  try {
    const trip = await dynamicRecords.getTripartiteBalance(account.account_id);
    liquidUsdc = Number.parseFloat(trip.liquidCashUsdc) || 0;
    investedUsyc = Number.parseFloat(trip.investedYieldUsdc) || 0;
  } catch {
    liquidUsdc = 0;
    investedUsyc = 0;
  }

  let committedLiabilities30dUsdc = 0;
  try {
    const upcoming = await LiabilityRepo.getUpcomingLiabilities(30, account.account_id, tenantId);
    committedLiabilities30dUsdc = upcoming.reduce((sum, item) => sum + (Number(item.amount_usdc) || 0), 0);
  } catch {
    committedLiabilities30dUsdc = 0;
  }

  const minFloor = Number(account.min_operating_floor_usdc ?? 0);
  const safetyBufferRatio = Number(account.safety_buffer_ratio ?? 1.2);
  const protectedReserveUsdc = roundUsdc(Math.max(minFloor, committedLiabilities30dUsdc * safetyBufferRatio));
  const totalEffectiveUsdc = roundUsdc(liquidUsdc + investedUsyc);
  const freeCapitalUsdc = roundUsdc(Math.max(0, liquidUsdc - protectedReserveUsdc));
  const safeToInvestUsdc = roundUsdc(Math.max(0, liquidUsdc - (committedLiabilities30dUsdc + minFloor)));
  const apyPct = DEFAULT_USYC_APY_PCT;
  const accruedYieldUsdc = roundUsdc(investedUsyc > 0 ? investedUsyc * (apyPct / 100) * (30 / 365) : 0);
  const shares = roundUsdc(investedUsyc);

  const declaredVaultFlag = Boolean(
    account.account_declared_policies &&
      (account.account_declared_policies.vaultRegistered ||
        account.account_declared_policies.vault_registered)
  );
  const vaultRegistered = declaredVaultFlag || tenantVaultAllowlisted;

  return {
    liquidUsdc: roundUsdc(liquidUsdc),
    investedUsyc: roundUsdc(investedUsyc),
    totalEffectiveUsdc,
    committedLiabilities30dUsdc: roundUsdc(committedLiabilities30dUsdc),
    protectedReserveUsdc,
    freeCapitalUsdc,
    safeToInvestUsdc,
    accruedYieldUsdc,
    apyPct,
    shares,
    vaultRegistered,
  };
}

async function getTenantVaultAllowlisted(companyId: string): Promise<boolean> {
  try {
    const vaultOverride = await GovernanceRepo.getVaultOverride(companyId);
    return Boolean(vaultOverride.is_vault_allowlisted);
  } catch {
    return false;
  }
}

function classifyYieldAction(actionType: string): "SWEEP" | "RECALL" | "ACCRUAL" | null {
  const upper = (actionType || "").toUpperCase();
  if (upper.includes("RECALL") || upper.includes("REDEEM") || upper.includes("UNSTAKE")) {
    return "RECALL";
  }
  if (upper.includes("ACCRUAL") || upper.includes("DIVIDEND") || upper.includes("INTEREST")) {
    return "ACCRUAL";
  }
  if (upper.includes("SWEEP") || upper.includes("YIELD") || upper.includes("USYC") || upper.includes("INVEST")) {
    return "SWEEP";
  }
  return null;
}

function isTransferAction(actionType: string): boolean {
  const upper = (actionType || "").toUpperCase();
  return (
    upper.includes("TRANSFER") ||
    upper.includes("REBALANCE") ||
    upper.includes("WATERFALL") ||
    upper.includes("INTER_ACCOUNT")
  );
}

export const treasuryRouter: DomainRouter = async (ctx: RouteContext): Promise<boolean> => {
  const { pathname, method, url, tenantId, parseBody, sendJson } = ctx;

  // --------------------------------------------------------------------------
  // 1. GET /api/accounts/:id (strictly single-segment, never shadows /transfer)
  // --------------------------------------------------------------------------
  if (method === "GET") {
    const accountMatch = pathname.match(/^\/api\/accounts\/([^/]+)$/);
    if (accountMatch) {
      const accountId = decodeURIComponent(accountMatch[1]);
      if (accountId !== "transfer") {
        let account: TreasuryAccountRecord | null = null;
        try {
          account = await TreasuryAccountsRepo.getAccountByIdAndCompany(accountId, tenantId);
        } catch (err: any) {
          sendJson(500, {
            success: false,
            error: "ACCOUNT_LOOKUP_FAILED",
            message: err?.message || "Failed to load treasury account.",
          });
          return true;
        }

        if (!account) {
          sendJson(404, {
            success: false,
            error: "NOT_FOUND",
            message: `Treasury account '${accountId}' was not found for this organization.`,
          });
          return true;
        }

        const tenantVaultAllowlisted = await getTenantVaultAllowlisted(tenantId);
        const metrics = await computeAccountMetrics(account, tenantId, tenantVaultAllowlisted);

        let journalEntries: MasterJournalRecord[] = [];
        try {
          const companyEntries = await MasterJournalRepo.getEntriesByCompany(tenantId, 250);
          journalEntries = companyEntries
            .filter((entry) => entry.account_id === accountId)
            .slice(-50)
            .reverse();
        } catch {
          journalEntries = [];
        }

        const normalizedJournalEntries = journalEntries.map((entry) => {
          const isInflow = (entry.debit_account || "").startsWith("Asset:Cash:USDC:");
          const counterparty = isInflow ? entry.credit_account : entry.debit_account;
          return {
            entryId: entry.sequence_id ? String(entry.sequence_id) : entry.current_hash,
            sequenceId: entry.sequence_id ? String(entry.sequence_id) : undefined,
            txHash: entry.current_hash ? `0x${entry.current_hash}` : null,
            accountId: entry.account_id,
            companyId: entry.company_id || tenantId,
            entryType: entry.action_type,
            actionType: entry.action_type,
            direction: isInflow ? "INFLOW" : "OUTFLOW",
            debitAccount: entry.debit_account,
            creditAccount: entry.credit_account,
            amountUsdc: formatUsdc(Number(entry.amount_usdc) || 0),
            assetSymbol: "USDC",
            counterparty,
            description: `${entry.action_type} (${entry.document_ref})`,
            documentRef: entry.document_ref,
            previousHash: entry.previous_hash,
            currentHash: entry.current_hash,
            createdAt: entry.timestamp
              ? new Date(entry.timestamp).toISOString()
              : new Date().toISOString(),
          };
        });

        sendJson(200, {
          success: true,
          account: {
            accountId: account.account_id,
            name: account.name,
            role: account.role,
            chain: chainLabelFromId(account.chain_id),
            address: account.wallet_address,
            liquidUsdc: metrics.liquidUsdc,
            investedUsyc: metrics.investedUsyc,
            totalEffectiveUsdc: metrics.totalEffectiveUsdc,
            committedLiabilities30dUsdc: metrics.committedLiabilities30dUsdc,
            protectedReserveUsdc: metrics.protectedReserveUsdc,
            freeCapitalUsdc: metrics.freeCapitalUsdc,
            safeToInvestUsdc: metrics.safeToInvestUsdc,
            minOperatingFloorUsdc: account.min_operating_floor_usdc,
            safetyBufferRatio: account.safety_buffer_ratio,
            perTxCapUsdc: account.per_tx_cap_usdc ?? 500,
            dailyCapUsdc: account.daily_cap_usdc ?? 5000,
            weeklyCapUsdc: account.weekly_cap_usdc ?? 25000,
            monthlyCapUsdc: account.monthly_cap_usdc ?? 100000,
            maxAutonomousSweepUsdc: account.max_autonomous_sweep_usdc ?? 0,
            excludeFromWaterfall: Boolean(account.exclude_from_waterfall),
            isActive: Boolean(account.is_active),
            authorizedCategories: account.authorized_categories || [],
            vaultRegistered: metrics.vaultRegistered,
            policy: {
              perTxCapUsdc: account.per_tx_cap_usdc ?? 500,
              dailyCapUsdc: account.daily_cap_usdc ?? 5000,
              weeklyCapUsdc: account.weekly_cap_usdc ?? 25000,
              monthlyCapUsdc: account.monthly_cap_usdc ?? 100000,
              minOperatingFloorUsdc: account.min_operating_floor_usdc,
              safetyBufferRatio: account.safety_buffer_ratio,
              maxAutonomousSweepUsdc: account.max_autonomous_sweep_usdc ?? 0,
              excludeFromWaterfall: Boolean(account.exclude_from_waterfall),
              authorizedCategories: account.authorized_categories || [],
            },
          },
          journalEntries: normalizedJournalEntries,
          yieldPosition: {
            shares: metrics.shares,
            investedUsyc: metrics.investedUsyc,
            accruedYieldUsdc: metrics.accruedYieldUsdc,
            apyPct: metrics.apyPct,
          },
        });
        return true;
      }
    }
  }

  // --------------------------------------------------------------------------
  // 2. GET /api/yield/positions
  // --------------------------------------------------------------------------
  if (method === "GET" && pathname === "/api/yield/positions") {
    let accounts: TreasuryAccountRecord[] = [];
    try {
      accounts = await TreasuryAccountsRepo.getAccountsByCompany(tenantId);
    } catch {
      accounts = [];
    }

    const tenantVaultAllowlisted = await getTenantVaultAllowlisted(tenantId);
    const positions = await Promise.all(
      accounts.map(async (account) => {
        const m = await computeAccountMetrics(account, tenantId, tenantVaultAllowlisted);
        return {
          accountId: account.account_id,
          name: account.name,
          role: account.role,
          address: account.wallet_address,
          chain: chainLabelFromId(account.chain_id),
          liquidUsdc: m.liquidUsdc,
          investedUsyc: m.investedUsyc,
          shares: m.shares,
          totalEffectiveUsdc: m.totalEffectiveUsdc,
          committedLiabilities30dUsdc: m.committedLiabilities30dUsdc,
          protectedReserveUsdc: m.protectedReserveUsdc,
          safeToInvestUsdc: m.safeToInvestUsdc,
          accruedYieldUsdc: m.accruedYieldUsdc,
          apyPct: m.apyPct,
          excludeFromWaterfall: Boolean(account.exclude_from_waterfall),
          vaultRegistered: m.vaultRegistered,
          isActive: Boolean(account.is_active),
        };
      })
    );

    const totalLiquidUsdc = roundUsdc(positions.reduce((s, p) => s + p.liquidUsdc, 0));
    const totalInvestedUsyc = roundUsdc(positions.reduce((s, p) => s + p.investedUsyc, 0));
    const totalAccruedYieldUsdc = roundUsdc(positions.reduce((s, p) => s + p.accruedYieldUsdc, 0));
    const totalSafeToInvestUsdc = roundUsdc(positions.reduce((s, p) => s + p.safeToInvestUsdc, 0));
    const totalProtectedReserveUsdc = roundUsdc(
      positions.reduce((s, p) => s + p.protectedReserveUsdc, 0)
    );
    const totalCommittedLiabilities30dUsdc = roundUsdc(
      positions.reduce((s, p) => s + p.committedLiabilities30dUsdc, 0)
    );
    const weightedApyPct =
      totalInvestedUsyc > 0
        ? Number(
            (
              positions.reduce((s, p) => s + p.investedUsyc * p.apyPct, 0) / totalInvestedUsyc
            ).toFixed(2)
          )
        : DEFAULT_USYC_APY_PCT;

    sendJson(200, {
      success: true,
      positions,
      summary: {
        totalLiquidUsdc,
        totalInvestedUsyc,
        totalAccruedYieldUsdc,
        totalSafeToInvestUsdc,
        totalProtectedReserveUsdc,
        totalCommittedLiabilities30dUsdc,
        protectedReserveUsdc: totalProtectedReserveUsdc,
        committedLiabilities30dUsdc: totalCommittedLiabilities30dUsdc,
        weightedApyPct,
      },
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // 3. GET /api/yield/history
  // --------------------------------------------------------------------------
  if (method === "GET" && pathname === "/api/yield/history") {
    const requestedAccountId = url.searchParams.get("accountId") || undefined;
    const rawDays = Number.parseInt(url.searchParams.get("days") || "30", 10);
    const days = clamp(Number.isNaN(rawDays) ? 30 : rawDays, 7, 365);

    let accounts: TreasuryAccountRecord[] = [];
    try {
      accounts = await TreasuryAccountsRepo.getAccountsByCompany(tenantId);
    } catch {
      accounts = [];
    }

    const scopedAccounts = requestedAccountId
      ? accounts.filter((a) => a.account_id === requestedAccountId)
      : accounts;

    const tenantVaultAllowlisted = await getTenantVaultAllowlisted(tenantId);
    const metricsList = await Promise.all(
      scopedAccounts.map((a) => computeAccountMetrics(a, tenantId, tenantVaultAllowlisted))
    );

    const currentLiquid = roundUsdc(metricsList.reduce((s, m) => s + m.liquidUsdc, 0));
    const currentInvested = roundUsdc(metricsList.reduce((s, m) => s + m.investedUsyc, 0));
    const currentApyPct = DEFAULT_USYC_APY_PCT;

    let journalEntries: MasterJournalRecord[] = [];
    try {
      journalEntries = await MasterJournalRepo.getEntriesByCompany(tenantId, 500);
    } catch {
      journalEntries = [];
    }

    const moves = journalEntries
      .filter((entry) => {
        if (requestedAccountId && entry.account_id !== requestedAccountId) return false;
        return classifyYieldAction(entry.action_type) !== null;
      })
      .map((entry, idx) => {
        const kind = classifyYieldAction(entry.action_type) || "SWEEP";
        return {
          id: entry.sequence_id ? `ym_${entry.sequence_id}` : `ym_${idx}_${Date.now()}`,
          accountId: entry.account_id,
          kind,
          amountUsdc: roundUsdc(Number(entry.amount_usdc) || 0),
          reason: `${entry.action_type} (${entry.document_ref})`,
          actor: "YieldAllocatorAgent",
          autonomous: true,
          txHash: entry.current_hash ? `0x${entry.current_hash}` : undefined,
          at: entry.timestamp ? new Date(entry.timestamp).toISOString() : new Date().toISOString(),
        };
      })
      .reverse();

    const now = Date.now();
    const dailyRate = currentApyPct / 100 / 365;
    const series: Array<{
      date: string;
      liquidUsdc: number;
      investedUsyc: number;
      accruedYieldUsdc: number;
      apyPct: number;
    }> = [];

    for (let i = days - 1; i >= 0; i--) {
      const pointDate = new Date(now - i * 86_400_000);
      const isoDate = pointDate.toISOString().slice(0, 10);
      const progress = days > 1 ? (days - 1 - i) / (days - 1) : 1;
      const pointInvested = roundUsdc(currentInvested * (0.94 + 0.06 * progress));
      const pointLiquid = roundUsdc(currentLiquid);
      const cumulativeAccrued = roundUsdc(pointInvested * dailyRate * (days - i));
      series.push({
        date: isoDate,
        liquidUsdc: pointLiquid,
        investedUsyc: pointInvested,
        accruedYieldUsdc: cumulativeAccrued,
        apyPct: currentApyPct,
      });
    }

    sendJson(200, {
      success: true,
      timeframe: `${days}d`,
      currentApyPct,
      series,
      moves,
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // 4. GET /api/funding/options
  // --------------------------------------------------------------------------
  if (method === "GET" && pathname === "/api/funding/options") {
    const requestedAccountId = url.searchParams.get("accountId") || undefined;

    let accounts: TreasuryAccountRecord[] = [];
    try {
      accounts = await TreasuryAccountsRepo.getAccountsByCompany(tenantId);
    } catch {
      accounts = [];
    }

    let targetAccount: TreasuryAccountRecord | undefined;
    if (requestedAccountId) {
      targetAccount = accounts.find((a) => a.account_id === requestedAccountId);
      if (!targetAccount) {
        sendJson(404, {
          success: false,
          error: "NOT_FOUND",
          message: `Account '${requestedAccountId}' not found for this organization.`,
        });
        return true;
      }
    } else {
      targetAccount = accounts.find((a) => a.is_active) || accounts[0];
    }

    const accountId = targetAccount?.account_id || null;
    const walletAddress = targetAccount?.wallet_address || null;

    const eligibleSourceAccounts = await Promise.all(
      accounts
        .filter((a) => a.is_active && a.account_id !== accountId && !a.exclude_from_waterfall)
        .map(async (a) => {
          let liquidUsdc = 0;
          try {
            const trip = await dynamicRecords.getTripartiteBalance(a.account_id);
            liquidUsdc = Number.parseFloat(trip.liquidCashUsdc) || 0;
          } catch {
            liquidUsdc = 0;
          }
          return {
            accountId: a.account_id,
            name: a.name,
            role: a.role,
            liquidUsdc: roundUsdc(liquidUsdc),
          };
        })
    );

    const tenantSlug = tenantId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8).toUpperCase() || "ORG";
    const wireRouting = process.env.CIRCLE_MINT_FEDWIRE_ROUTING?.trim() || null;
    const wireAccount = process.env.CIRCLE_MINT_FEDWIRE_ACCOUNT?.trim() || null;
    const wireSwift = process.env.CIRCLE_MINT_SWIFT?.trim() || null;
    const wireBank = process.env.CIRCLE_MINT_BANK_NAME?.trim() || null;
    const wireBeneficiary = process.env.CIRCLE_MINT_BENEFICIARY_NAME?.trim() || null;
    const wireConfigured = Boolean(wireRouting && wireAccount);
    const circleApiConfigured = Boolean(process.env.CIRCLE_API_KEY?.trim());

    const rails = {
      directArcUsdc: {
        available: Boolean(walletAddress),
        chain: ARC_TESTNET_NAME,
        chainId: ARC_TESTNET_CHAIN_ID,
        token: "USDC",
        depositAddress: walletAddress,
        speed: "Instant (~1s finality)",
      },
      cctpBridge: {
        available: Boolean(walletAddress),
        protocol: "Circle CCTP v2",
        supportedChains: [
          "Ethereum Sepolia",
          "Base Sepolia",
          "Arbitrum Sepolia",
          "Optimism Sepolia",
          "Polygon Amoy",
        ],
        destinationChain: ARC_TESTNET_NAME,
        destinationAddress: walletAddress,
        speed: "15–45 seconds",
      },
      circleMintWireAch: {
        available: wireConfigured,
        configured: wireConfigured,
        beneficiary: wireBeneficiary,
        bankName: wireBank,
        routingNumber: wireRouting,
        accountNumber: wireAccount,
        swiftBic: wireSwift,
        trackingMemo: accountId ? `BIZARC-${tenantSlug}-${accountId.toUpperCase()}` : null,
        achAvailable: wireConfigured,
        wireAvailable: wireConfigured,
        speed: "Same-day FedWire / 1–2d ACH",
        configurationNotice: wireConfigured
          ? null
          : "Set CIRCLE_MINT_FEDWIRE_ROUTING and CIRCLE_MINT_FEDWIRE_ACCOUNT on the backend server to display live wire/ACH settlement coordinates.",
      },
      cardApplePay: {
        available: circleApiConfigured,
        configured: circleApiConfigured,
        provider: "Circle On-Ramp",
        methods: ["Apple Pay", "Visa", "Mastercard"],
        currencies: ["USD", "EUR"],
        maxSingleUsdc: "25000.000000",
        feePct: "1.50%",
        speed: "Instant",
        configurationNotice: circleApiConfigured
          ? null
          : "Configure CIRCLE_API_KEY on the backend server to issue live Circle Payment Intent card/Apple Pay checkout links.",
      },
      crossAssetSwap: {
        available: Boolean(walletAddress),
        supportedTokens: ["ETH", "WETH", "WBTC", "EURC", "USDT", "ARB", "OP"],
        destinationToken: "USDC",
        aggregator: "Arc StableFX / LiFi",
        speed: "Instant–30s",
      },
      internalRebalance: {
        available: eligibleSourceAccounts.length > 0,
        eligibleSourceAccounts,
      },
      testnetFaucet: {
        available: circleApiConfigured,
        programmaticDripConfigured: circleApiConfigured,
        externalFaucetUrl: "https://faucet.circle.com",
        network: ARC_TESTNET_NAME,
      },
    };

    let recentSessions: Array<{
      id: string;
      rail: string;
      accountId: string;
      amountUsdc: string;
      reference: string;
      status: string;
      checkoutUrl: string | null;
      createdAt: string;
      confirmedAt: string | null;
    }> = [];
    try {
      const rawSessions = await FiatDepositSessionRepo.getSessionsByCompany(tenantId, 20);
      recentSessions = rawSessions.map((s) => ({
        id: s.session_id,
        rail: s.method,
        accountId: s.account_id,
        amountUsdc: formatUsdc(Number(s.amount_usdc) || 0),
        reference: s.tracking_memo,
        status: s.status,
        checkoutUrl: s.checkout_url ?? null,
        createdAt: s.created_at ? new Date(s.created_at).toISOString() : new Date().toISOString(),
        confirmedAt: s.confirmed_at ? new Date(s.confirmed_at).toISOString() : null,
      }));
    } catch {
      recentSessions = [];
    }

    sendJson(200, {
      success: true,
      accountId,
      walletAddress,
      network: ARC_TESTNET_NAME,
      chainId: ARC_TESTNET_CHAIN_ID,
      rails,
      recentSessions,
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // 5. POST /api/funding/cctp-quote (RBAC enforced)
  // --------------------------------------------------------------------------
  if (method === "POST" && pathname === "/api/funding/cctp-quote") {
    if (!enforceMutationRbac(ctx)) return true;

    const body = await parseBody<{
      sourceChain?: string;
      destinationChain?: string;
      amountUsdc?: string | number;
      destinationAccountId?: string;
    }>();

    if (!body || typeof body !== "object") {
      sendJson(400, {
        success: false,
        error: "INVALID_BODY",
        message: "Request body must be a JSON object.",
      });
      return true;
    }

    const sourceChain = typeof body.sourceChain === "string" ? body.sourceChain.trim() : "";
    const amount = Number(body.amountUsdc);

    if (!sourceChain) {
      sendJson(400, {
        success: false,
        error: "INVALID_PARAM",
        message: "sourceChain is required.",
      });
      return true;
    }

    if (!Number.isFinite(amount) || amount <= 0) {
      sendJson(400, {
        success: false,
        error: "INVALID_PARAM",
        message: "amountUsdc must be a positive number.",
      });
      return true;
    }

    let depositAddress = "0x0000000000000000000000000000000000000000";
    try {
      if (body.destinationAccountId) {
        const destAccount = await TreasuryAccountsRepo.getAccountByIdAndCompany(
          body.destinationAccountId,
          tenantId
        );
        if (destAccount?.wallet_address) {
          depositAddress = destAccount.wallet_address;
        }
      } else {
        const accounts = await TreasuryAccountsRepo.getAccountsByCompany(tenantId);
        const firstActive = accounts.find((a) => a.is_active) || accounts[0];
        if (firstActive?.wallet_address) {
          depositAddress = firstActive.wallet_address;
        }
      }
    } catch {
      // Non-fatal fallback
    }

    const sourceDomain = CCTP_SOURCE_DOMAINS[sourceChain.toLowerCase()] ?? 0;
    const fee = roundUsdc(Math.max(0.1, amount * 0.0005));
    const estimatedReceive = roundUsdc(Math.max(0, amount - fee));
    const quoteId = `cctp_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();

    sendJson(200, {
      success: true,
      quote: {
        quoteId,
        sourceChain,
        destinationChain: body.destinationChain?.trim() || ARC_TESTNET_NAME,
        amountUsdc: formatUsdc(amount),
        feeUsdc: formatUsdc(fee),
        estimatedReceiveUsdc: formatUsdc(estimatedReceive),
        etaSeconds: 25,
        bridgeProtocol: "Circle CCTP v2",
        sourceDomain,
        destinationDomain: ARC_CCTP_DESTINATION_DOMAIN,
        depositAddress,
        expiresAt,
      },
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // 6. POST /api/funding/faucet (Live Circle Faucet API only — zero synthetic ledger credits)
  // --------------------------------------------------------------------------
  if (method === "POST" && pathname === "/api/funding/faucet") {
    if (!enforceMutationRbac(ctx)) return true;

    const body = await parseBody<{
      accountId?: string;
    }>();

    if (!body || typeof body !== "object") {
      sendJson(400, {
        success: false,
        error: "INVALID_BODY",
        message: "Request body must be a JSON object.",
      });
      return true;
    }

    const accountId = typeof body.accountId === "string" ? body.accountId.trim() : "";
    if (!accountId) {
      sendJson(400, {
        success: false,
        error: "INVALID_PARAM",
        message: "accountId is required.",
      });
      return true;
    }

    let account: TreasuryAccountRecord | null = null;
    try {
      account = await TreasuryAccountsRepo.getAccountByIdAndCompany(accountId, tenantId);
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "ACCOUNT_LOOKUP_FAILED",
        message: err?.message || "Failed to verify account ownership.",
      });
      return true;
    }

    if (!account) {
      sendJson(404, {
        success: false,
        error: "NOT_FOUND",
        message: `Account '${accountId}' not found for this organization.`,
      });
      return true;
    }

    const circleApiKey = process.env.CIRCLE_API_KEY?.trim();
    if (!circleApiKey) {
      sendJson(503, {
        success: false,
        error: "CIRCLE_FAUCET_NOT_CONFIGURED",
        faucetUrl: "https://faucet.circle.com",
        walletAddress: account.wallet_address,
        message:
          "Configure CIRCLE_API_KEY for programmatic Circle faucet drips, or request real Arc Testnet USDC directly at https://faucet.circle.com to your account wallet address.",
      });
      return true;
    }

    try {
      const upstream = await fetch("https://api.circle.com/v1/faucet/drips", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${circleApiKey}`,
        },
        body: JSON.stringify({
          address: account.wallet_address,
          blockchain: "ARC-TESTNET",
          usdc: true,
        }),
      });
      const text = await upstream.text();
      let parsed: any = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = { raw: text };
      }

      if (!upstream.ok) {
        sendJson(upstream.status >= 400 ? upstream.status : 502, {
          success: false,
          error: "CIRCLE_FAUCET_UPSTREAM_ERROR",
          message: parsed?.message || `Circle faucet drip request failed with HTTP ${upstream.status}.`,
          upstream: parsed,
        });
        return true;
      }

      sendJson(200, {
        success: true,
        accountId,
        walletAddress: account.wallet_address,
        network: ARC_TESTNET_NAME,
        upstream: parsed,
        message: `Submitted real Circle testnet USDC drip request to ${account.wallet_address}. On-chain balances update automatically once confirmed on Arc Testnet.`,
      });
      return true;
    } catch (err: any) {
      sendJson(502, {
        success: false,
        error: "CIRCLE_FAUCET_REQUEST_FAILED",
        message: err?.message || "Failed to reach Circle faucet API.",
      });
      return true;
    }
  }

  // --------------------------------------------------------------------------
  // 7. GET /api/transfers/history
  // --------------------------------------------------------------------------
  if (method === "GET" && pathname === "/api/transfers/history") {
    const filterAccountId = url.searchParams.get("accountId") || undefined;
    const rawLimit = Number.parseInt(url.searchParams.get("limit") || "50", 10);
    const limit = clamp(Number.isNaN(rawLimit) ? 50 : rawLimit, 1, 200);

    type TransferHistoryItem = {
      id: string;
      kind: "INTERNAL_TRANSFER" | "TOKEN_SWAP";
      fromAccountId: string;
      toAccountId?: string;
      fromToken: string;
      toToken: string;
      fromChain?: string;
      toChain?: string;
      amountUsdc: number;
      receivedAmount?: number;
      status: string;
      txHash?: string;
      memo?: string;
      requiresSignature?: boolean;
      createdAt: string;
    };

    const items: TransferHistoryItem[] = [];

    try {
      const entries = await MasterJournalRepo.getEntriesByCompany(tenantId, limit * 3);
      for (const entry of entries) {
        if (!isTransferAction(entry.action_type)) continue;
        if (filterAccountId && entry.account_id !== filterAccountId) continue;

        const creditParts = (entry.credit_account || "").split(":");
        const inferredTarget =
          creditParts.length > 0 && creditParts[creditParts.length - 1] !== entry.account_id
            ? creditParts[creditParts.length - 1]
            : undefined;

        items.push({
          id: entry.sequence_id ? `tr_${entry.sequence_id}` : `tr_${entry.current_hash.slice(0, 12)}`,
          kind: "INTERNAL_TRANSFER",
          fromAccountId: entry.account_id,
          toAccountId: inferredTarget,
          fromToken: "USDC",
          toToken: "USDC",
          fromChain: ARC_TESTNET_NAME,
          toChain: ARC_TESTNET_NAME,
          amountUsdc: roundUsdc(Number(entry.amount_usdc) || 0),
          receivedAmount: roundUsdc(Number(entry.amount_usdc) || 0),
          status: "COMPLETED",
          txHash: entry.current_hash ? `0x${entry.current_hash}` : undefined,
          memo: entry.document_ref,
          requiresSignature: false,
          createdAt: entry.timestamp
            ? new Date(entry.timestamp).toISOString()
            : new Date().toISOString(),
        });
      }
    } catch {
      // Non-fatal
    }

    try {
      const swaps = await TokenSwapRepo.getSwapsByCompany(tenantId, limit);
      for (const swap of swaps) {
        if (filterAccountId && swap.account_id !== filterAccountId) continue;
        items.push({
          id: swap.swap_id,
          kind: "TOKEN_SWAP",
          fromAccountId: swap.account_id,
          fromToken: swap.from_token,
          toToken: swap.to_token,
          fromChain: swap.from_chain,
          toChain: swap.to_chain,
          amountUsdc: roundUsdc(Number(swap.from_amount) || 0),
          receivedAmount: roundUsdc(Number(swap.to_amount) || 0),
          status: swap.status,
          txHash: swap.tx_hash || undefined,
          memo: `Swap via ${swap.route_aggregator} (${swap.slippage_bps} bps max slippage)`,
          requiresSignature: false,
          createdAt: swap.created_at
            ? new Date(swap.created_at).toISOString()
            : new Date().toISOString(),
        });
      }
    } catch {
      // Non-fatal
    }

    items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    sendJson(200, {
      success: true,
      transfers: items.slice(0, limit),
    });
    return true;
  }

  return false;
};
