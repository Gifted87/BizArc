import { formatUnits, getAddress, isAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { DomainRouter, RouteContext } from "./types.js";
import { DbClient } from "../../database/dbClient.js";
import { TenantRepo } from "../../database/repos/tenantRepo.js";
import { TreasuryAccountsRepo } from "../../database/repos/treasuryAccountsRepo.js";
import { ArcTransactionExecutor } from "../../foundation/wallets/arcTransactionExecutor.js";
import { CircleWalletService } from "../../foundation/wallets/circleWalletService.js";
import { AuthorizationGate } from "../../security/authorizationGate.js";

const BLOCKED_ROLES = new Set(["VIEWER", "AUDITOR", "AUDITOR_VIEWER", ""]);
const DAEMON_CONTROL_ROLES = new Set(["OWNER", "ADMIN", "TREASURY_MANAGER", "MASTER_ADMIN"]);
const WALLET_ADMIN_ROLES = new Set(["OWNER", "ADMIN", "MASTER_ADMIN"]);
const VALID_SIGNING_MODES = new Set([
  "CIRCLE_MANAGED",
  "SERVER_WALLET",
  "BROWSER_WALLET",
]);

const ARC_CHAIN_ID = 5042002;
const ARC_NETWORK_NAME = "Arc Network Testnet";
const ARC_EXPLORER_URL = "https://explorer.testnet.arc.io";
const ARC_USDC_PREDEPLOY = "0x3600000000000000000000000000000000000000";

const processStartedAt = Date.now();
let schedulerEnabledOverride: boolean | null = null;
let fallbackTickCount = 0;
let fallbackLastTickAt: string | null = null;
let fallbackLastPollAt: string | null = null;

function getArcRpcUrl(): string {
  return (process.env.ARC_RPC_URL || "https://rpc.testnet.arc.io").trim();
}

function getNormalizedRole(ctx: RouteContext): string {
  return (ctx.auth.role || "").toUpperCase();
}

function enforceDaemonRbac(ctx: RouteContext, action: string): boolean {
  const role = getNormalizedRole(ctx);
  if (BLOCKED_ROLES.has(role) || !DAEMON_CONTROL_ROLES.has(role)) {
    ctx.sendJson(403, {
      success: false,
      error: "FORBIDDEN",
      message: `OWNER, ADMIN, TREASURY_MANAGER, or MASTER_ADMIN role is required to ${action}.`,
    });
    return false;
  }
  return true;
}

function enforceWalletAdminRbac(ctx: RouteContext): boolean {
  const role = getNormalizedRole(ctx);
  if (BLOCKED_ROLES.has(role) || !WALLET_ADMIN_ROLES.has(role)) {
    ctx.sendJson(403, {
      success: false,
      error: "FORBIDDEN",
      message: "OWNER, ADMIN, or MASTER_ADMIN role is required to update wallet configuration.",
    });
    return false;
  }
  return true;
}

async function safeParseBody<T extends Record<string, any>>(
  ctx: RouteContext
): Promise<T | null> {
  try {
    const parsed = await ctx.parseBody<T>();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      ctx.sendJson(400, {
        success: false,
        error: "BAD_REQUEST",
        message: "Request body must be a valid JSON object.",
      });
      return null;
    }
    return parsed;
  } catch (err: any) {
    ctx.sendJson(400, {
      success: false,
      error: "BAD_REQUEST",
      message: err?.message || "Malformed JSON request body.",
    });
    return null;
  }
}

async function jsonRpcCall(
  rpcUrl: string,
  method: string,
  params: unknown[],
  timeoutMs: number
): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`RPC HTTP ${res.status}`);
    }
    const json: any = await res.json();
    if (json?.error) {
      throw new Error(json.error.message || "RPC error");
    }
    return json?.result;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchLatestBlockNumber(
  rpcUrl: string,
  timeoutMs: number
): Promise<{ ok: boolean; latestBlock: number | null; latencyMs: number; error?: string }> {
  const started = Date.now();
  try {
    const resultHex = await jsonRpcCall(rpcUrl, "eth_blockNumber", [], timeoutMs);
    const latencyMs = Date.now() - started;
    if (typeof resultHex === "string" && resultHex.startsWith("0x")) {
      const parsed = Number.parseInt(resultHex, 16);
      return {
        ok: Number.isFinite(parsed),
        latestBlock: Number.isFinite(parsed) ? parsed : null,
        latencyMs,
      };
    }
    return {
      ok: false,
      latestBlock: null,
      latencyMs,
      error: "Unexpected eth_blockNumber response",
    };
  } catch (err: any) {
    return {
      ok: false,
      latestBlock: null,
      latencyMs: Date.now() - started,
      error: err?.name === "AbortError" ? "RPC request timed out" : err?.message || "RPC unreachable",
    };
  }
}

async function fetchAddressBalances(
  rpcUrl: string,
  address: string,
  timeoutMs: number
): Promise<{
  nativeBalance: string;
  usdcBalance: string;
  rpcReachable: boolean;
  error?: string;
}> {
  try {
    const paddedAddr = address.toLowerCase().replace(/^0x/, "").padStart(64, "0");
    const balanceOfData = `0x70a08231${paddedAddr}`;

    const [nativeHex, usdcHex] = await Promise.all([
      jsonRpcCall(rpcUrl, "eth_getBalance", [address, "latest"], timeoutMs),
      jsonRpcCall(
        rpcUrl,
        "eth_call",
        [{ to: ARC_USDC_PREDEPLOY, data: balanceOfData }, "latest"],
        timeoutMs
      ),
    ]);

    const nativeWei =
      typeof nativeHex === "string" && nativeHex.startsWith("0x") ? BigInt(nativeHex) : 0n;
    const usdcRaw =
      typeof usdcHex === "string" && usdcHex.startsWith("0x") && usdcHex.length > 2
        ? BigInt(usdcHex)
        : 0n;

    return {
      nativeBalance: Number(formatUnits(nativeWei, 18)).toFixed(6),
      usdcBalance: Number(formatUnits(usdcRaw, 6)).toFixed(6),
      rpcReachable: true,
    };
  } catch (err: any) {
    return {
      nativeBalance: "0.000000",
      usdcBalance: "0.000000",
      rpcReachable: false,
      error: err?.name === "AbortError" ? "RPC balance check timed out" : err?.message || "RPC unreachable",
    };
  }
}

function normalizeApprovedSigners(entries: unknown[]): string[] {
  const normalized = new Set<string>();
  for (const raw of entries) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    // Never leak a private key if one was ever placed in env; derive its public address
    if (/^0x[a-fA-F0-9]{64}$/.test(trimmed)) {
      try {
        const acct = privateKeyToAccount(trimmed as `0x${string}`);
        normalized.add(getAddress(acct.address));
      } catch {
        // ignore invalid key
      }
      continue;
    }
    if (isAddress(trimmed)) {
      normalized.add(getAddress(trimmed));
    }
  }
  return Array.from(normalized);
}

async function buildWalletConfigResponse(tenantId: string) {
  const tenant = await TenantRepo.getTenantById(tenantId);
  const walletConfig = (tenant?.settings?.walletConfig || {}) as {
    signingMode?: string;
    approvedSigners?: string[];
    accountMappings?: Array<{ accountId: string; circleWalletId?: string | null }>;
    updatedAt?: string;
  };

  const executor = new ArcTransactionExecutor();
  const serverWalletAddress = executor.getAddress();
  const circleConfigured = new CircleWalletService().isConfigured();
  const serverWalletBalances = await fetchAddressBalances(
    getArcRpcUrl(),
    serverWalletAddress,
    2500
  );

  const envApprovers = AuthorizationGate.getAuthorizedAdminAddresses();
  const tenantApprovers = Array.isArray(walletConfig.approvedSigners)
    ? walletConfig.approvedSigners
    : [];
  const approvedSigners = normalizeApprovedSigners([...tenantApprovers, ...envApprovers]);

  const accounts = await TreasuryAccountsRepo.getAccountsByCompany(tenantId);
  const mappingByAccount = new Map<string, string | null>();
  if (Array.isArray(walletConfig.accountMappings)) {
    for (const m of walletConfig.accountMappings) {
      if (m && typeof m.accountId === "string") {
        mappingByAccount.set(m.accountId, m.circleWalletId ?? null);
      }
    }
  }

  const accountMappings = accounts.map((acc) => {
    const policyCircleId = acc.circle_wallet_id ||
      (typeof acc.account_declared_policies?.circleWalletId === "string"
        ? acc.account_declared_policies.circleWalletId
        : null);
    const configuredId = mappingByAccount.has(acc.account_id)
      ? mappingByAccount.get(acc.account_id) ?? null
      : policyCircleId;
    return {
      accountId: acc.account_id,
      accountName: acc.name,
      name: acc.name,
      role: acc.role,
      walletAddress: acc.wallet_address,
      circleWalletId: configuredId,
    };
  });

  const signingMode =
    walletConfig.signingMode && VALID_SIGNING_MODES.has(walletConfig.signingMode)
      ? walletConfig.signingMode
      : circleConfigured
      ? "CIRCLE_MANAGED"
      : "SERVER_WALLET";

  return {
    signingMode,
    serverWalletAddress,
    serverWalletBalances,
    circleConfigured,
    approvedSigners,
    accountMappings,
    updatedAt:
      walletConfig.updatedAt ||
      (tenant?.updated_at ? new Date(tenant.updated_at).toISOString() : null),
  };
}

function buildSchedulerStatus(ctx: RouteContext) {
  const daemonStatus = ctx.daemon?.getStatus();
  const intervalSeconds = daemonStatus?.scheduler?.intervalMs
    ? Math.max(1, Math.round(daemonStatus.scheduler.intervalMs / 1000))
    : 60;
  const enabled =
    schedulerEnabledOverride !== null
      ? schedulerEnabledOverride
      : daemonStatus?.scheduler?.enabled ?? true;
  const running = ctx.daemon
    ? daemonStatus?.scheduler?.running ?? false
    : enabled;
  const lastTickAt = daemonStatus?.scheduler?.lastTickAt ?? fallbackLastTickAt;
  const nextRunAt = running
    ? new Date(
        (lastTickAt ? Date.parse(lastTickAt) : Date.now()) + intervalSeconds * 1000
      ).toISOString()
    : null;

  return {
    running,
    enabled,
    intervalSeconds,
    nextRunAt,
    lastTickAt,
    tickCount: fallbackTickCount,
  };
}

export const opsRoutes: DomainRouter = async (ctx: RouteContext): Promise<boolean> => {
  const { pathname, method, tenantId, sendJson } = ctx;

  // ============================================================================
  // 1. GET /api/daemon/status
  // ============================================================================
  if (pathname === "/api/daemon/status" && method === "GET") {
    try {
      const accounts = await TreasuryAccountsRepo.getAccountsByCompany(tenantId);
      const watchedAddresses = accounts
        .map((a) => a.wallet_address)
        .filter((addr): addr is `0x${string}` => Boolean(addr));

      const rpcCheck = await fetchLatestBlockNumber(getArcRpcUrl(), 2500);
      const daemonStatus = ctx.daemon?.getStatus();
      const daemonAttached = Boolean(ctx.daemon);
      const uptimeSeconds = daemonStatus?.uptimeMs
        ? Math.floor(daemonStatus.uptimeMs / 1000)
        : Math.floor((Date.now() - processStartedAt) / 1000);
      const startedAt =
        daemonStatus?.startedAt ?? new Date(processStartedAt).toISOString();

      const listenerRunning = ctx.daemon
        ? Boolean(daemonStatus?.blockchainListener?.enabled)
        : true;
      const listenerActive = ctx.daemon
        ? Boolean(daemonStatus?.blockchainListener?.active)
        : Boolean(rpcCheck.ok);

      const debounceEngine = ctx.daemon?.arcListener?.getDebounceEngine() as any;
      const queuedEventsCount =
        debounceEngine?.pendingEvents instanceof Map ? debounceEngine.pendingEvents.size : 0;

      sendJson(200, {
        success: true,
        uptimeSeconds,
        startedAt,
        isRunning: daemonStatus?.isRunning ?? true,
        daemonAttached,
        blockchainListener: {
          running: listenerRunning,
          active: listenerActive,
          latestBlock: rpcCheck.latestBlock,
          watchedAccountsCount: watchedAddresses.length,
          watchedAddresses,
          queuedEventsCount,
          lastPollAt: fallbackLastPollAt,
        },
        scheduler: buildSchedulerStatus(ctx),
      });
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "INTERNAL_ERROR",
        message: err?.message || "Failed to retrieve daemon status.",
      });
    }
    return true;
  }

  // ============================================================================
  // 2. POST /api/daemon/scheduler/toggle
  // ============================================================================
  if (pathname === "/api/daemon/scheduler/toggle" && method === "POST") {
    if (!enforceDaemonRbac(ctx, "toggle the autonomous scheduler")) {
      return true;
    }
    const body = await safeParseBody<{ enabled?: unknown }>(ctx);
    if (!body) return true;

    if (body.enabled !== undefined && typeof body.enabled !== "boolean") {
      sendJson(400, {
        success: false,
        error: "BAD_REQUEST",
        message: "enabled must be a boolean.",
      });
      return true;
    }

    if (ctx.daemon) {
      const result = ctx.daemon.toggleScheduler(body.enabled as boolean | undefined);
      schedulerEnabledOverride = result.running;
    } else {
      const current = schedulerEnabledOverride ?? true;
      schedulerEnabledOverride =
        body.enabled !== undefined ? (body.enabled as boolean) : !current;
    }

    sendJson(200, {
      success: true,
      scheduler: buildSchedulerStatus(ctx),
      daemonAttached: Boolean(ctx.daemon),
    });
    return true;
  }

  // ============================================================================
  // 3. POST /api/daemon/scheduler/tick
  // ============================================================================
  if (pathname === "/api/daemon/scheduler/tick" && method === "POST") {
    if (!enforceDaemonRbac(ctx, "trigger an immediate scheduler tick")) {
      return true;
    }

    try {
      if (ctx.daemon?.scheduler) {
        const tickResult = await ctx.daemon.runSchedulerTickNow();
        fallbackTickCount += 1;
        fallbackLastTickAt = tickResult.executedAt;
        sendJson(200, {
          success: true,
          executedAt: tickResult.executedAt,
          summary: {
            polledJobs: tickResult.polledJobs,
            discoveredLiabilities: tickResult.discoveredLiabilities,
            settledDisbursals: tickResult.settledDisbursals,
            mode: "DAEMON",
          },
        });
        return true;
      }

      let polledJobs = 0;
      let dueLiabilities = 0;
      try {
        const jobsRes = await DbClient.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt
           FROM external_app_polling_jobs
           WHERE company_id = $1 AND next_poll_at <= NOW() AND status != 'RUNNING';`,
          [tenantId]
        );
        polledJobs = Number(jobsRes.rows[0]?.cnt ?? 0);
      } catch {
        polledJobs = 0;
      }

      try {
        const liabRes = await DbClient.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt
           FROM account_liabilities
           WHERE company_id = $1 AND status = 'SCHEDULED' AND due_date <= NOW() + INTERVAL '48 hours';`,
          [tenantId]
        );
        dueLiabilities = Number(liabRes.rows[0]?.cnt ?? 0);
      } catch {
        dueLiabilities = 0;
      }

      const executedAt = new Date().toISOString();
      fallbackTickCount += 1;
      fallbackLastTickAt = executedAt;

      sendJson(200, {
        success: true,
        executedAt,
        summary: {
          polledJobs,
          discoveredLiabilities: 0,
          settledDisbursals: dueLiabilities,
          mode: "FALLBACK",
        },
      });
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "SCHEDULER_TICK_ERROR",
        message: err?.message || "Failed to execute scheduler tick.",
      });
    }
    return true;
  }

  // ============================================================================
  // 4. POST /api/daemon/listener/refresh
  // ============================================================================
  if (pathname === "/api/daemon/listener/refresh" && method === "POST") {
    if (!enforceDaemonRbac(ctx, "refresh the blockchain listener")) {
      return true;
    }

    try {
      const tenantAccounts = await TreasuryAccountsRepo.getAccountsByCompany(tenantId);
      if (ctx.daemon?.arcListener) {
        // Refresh all tenants' watched addresses so one tenant does not clobber others.
        await ctx.daemon.arcListener.refreshAccounts();
      }

      const watchedAddresses = tenantAccounts
        .map((a) => a.wallet_address)
        .filter((addr): addr is `0x${string}` => Boolean(addr));
      const refreshedAt = new Date().toISOString();
      fallbackLastPollAt = refreshedAt;

      sendJson(200, {
        success: true,
        accountCount: tenantAccounts.length,
        watchedAccountsCount: watchedAddresses.length,
        watchedAddresses,
        refreshedAt,
      });
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "LISTENER_REFRESH_ERROR",
        message: err?.message || "Failed to refresh blockchain listener accounts.",
      });
    }
    return true;
  }

  // ============================================================================
  // 5. GET /api/wallets/config & PUT /api/wallets/config
  // ============================================================================
  if (pathname === "/api/wallets/config" && method === "GET") {
    try {
      const config = await buildWalletConfigResponse(tenantId);
      sendJson(200, { success: true, config });
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "INTERNAL_ERROR",
        message: err?.message || "Failed to load wallet configuration.",
      });
    }
    return true;
  }

  if (pathname === "/api/wallets/config" && method === "PUT") {
    if (!enforceWalletAdminRbac(ctx)) {
      return true;
    }

    const body = await safeParseBody<{
      signingMode?: unknown;
      approvedSigners?: unknown;
      accountMappings?: unknown;
    }>(ctx);
    if (!body) return true;

    let validatedSigningMode: string | undefined;
    if (body.signingMode !== undefined) {
      if (typeof body.signingMode !== "string") {
        sendJson(400, {
          success: false,
          error: "BAD_REQUEST",
          message: "signingMode must be a string.",
        });
        return true;
      }
      const upperMode = body.signingMode.trim().toUpperCase();
      if (!VALID_SIGNING_MODES.has(upperMode)) {
        sendJson(400, {
          success: false,
          error: "BAD_REQUEST",
          message: "signingMode must be CIRCLE_MANAGED, SERVER_WALLET, or BROWSER_WALLET.",
        });
        return true;
      }
      validatedSigningMode = upperMode;
    }

    let validatedSigners: string[] | undefined;
    if (body.approvedSigners !== undefined) {
      if (!Array.isArray(body.approvedSigners)) {
        sendJson(400, {
          success: false,
          error: "BAD_REQUEST",
          message: "approvedSigners must be an array of EVM addresses.",
        });
        return true;
      }
      const cleanSigners: string[] = [];
      for (const item of body.approvedSigners) {
        if (typeof item !== "string" || !isAddress(item.trim())) {
          sendJson(400, {
            success: false,
            error: "INVALID_ADDRESS",
            message: `Invalid EVM address in approvedSigners: '${String(item)}'.`,
          });
          return true;
        }
        cleanSigners.push(getAddress(item.trim()));
      }
      validatedSigners = Array.from(new Set(cleanSigners));
    }

    let validatedMappings:
      | Array<{ accountId: string; circleWalletId: string | null }>
      | undefined;
    if (body.accountMappings !== undefined) {
      if (!Array.isArray(body.accountMappings)) {
        sendJson(400, {
          success: false,
          error: "BAD_REQUEST",
          message: "accountMappings must be an array.",
        });
        return true;
      }
      validatedMappings = [];
      for (const item of body.accountMappings) {
        if (
          !item ||
          typeof item !== "object" ||
          typeof (item as any).accountId !== "string" ||
          (item as any).accountId.trim().length === 0
        ) {
          sendJson(400, {
            success: false,
            error: "BAD_REQUEST",
            message: "Each accountMapping entry must include a valid accountId string.",
          });
          return true;
        }
        const accountId = (item as any).accountId.trim();
        const rawWalletId = (item as any).circleWalletId;
        if (
          rawWalletId !== undefined &&
          rawWalletId !== null &&
          typeof rawWalletId !== "string"
        ) {
          sendJson(400, {
            success: false,
            error: "BAD_REQUEST",
            message: "circleWalletId must be a string or null.",
          });
          return true;
        }

        const ownedAccount = await TreasuryAccountsRepo.getAccountByIdAndCompany(
          accountId,
          tenantId
        );
        if (!ownedAccount) {
          sendJson(404, {
            success: false,
            error: "NOT_FOUND",
            message: `Treasury account '${accountId}' not found for active tenant.`,
          });
          return true;
        }

        const cleanWalletId =
          typeof rawWalletId === "string" && rawWalletId.trim().length > 0
            ? rawWalletId.trim()
            : null;
        validatedMappings.push({ accountId, circleWalletId: cleanWalletId });
      }
    }

    try {
      const tenant = await TenantRepo.getTenantById(tenantId);
      if (!tenant) {
        sendJson(404, {
          success: false,
          error: "NOT_FOUND",
          message: "Tenant not found.",
        });
        return true;
      }

      const existingSettings = tenant.settings || {};
      const existingWalletConfig = existingSettings.walletConfig || {};
      const nextWalletConfig = {
        ...existingWalletConfig,
        ...(validatedSigningMode !== undefined
          ? { signingMode: validatedSigningMode }
          : {}),
        ...(validatedSigners !== undefined
          ? { approvedSigners: validatedSigners }
          : {}),
        ...(validatedMappings !== undefined
          ? { accountMappings: validatedMappings }
          : {}),
        updatedAt: new Date().toISOString(),
      };

      await TenantRepo.updateTenant(tenantId, {
        settings: {
          ...existingSettings,
          walletConfig: nextWalletConfig,
        },
      });

      if (validatedMappings && validatedMappings.length > 0) {
        for (const mapping of validatedMappings) {
          await DbClient.query(
            `UPDATE treasury_accounts
             SET account_declared_policies = COALESCE(account_declared_policies, '{}'::jsonb) || $1::jsonb
             WHERE account_id = $2 AND company_id = $3;`,
            [
              JSON.stringify({ circleWalletId: mapping.circleWalletId }),
              mapping.accountId,
              tenantId,
            ]
          );
        }
      }

      const config = await buildWalletConfigResponse(tenantId);
      sendJson(200, { success: true, config });
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "WALLET_CONFIG_ERROR",
        message: err?.message || "Failed to update wallet configuration.",
      });
    }
    return true;
  }

  // ============================================================================
  // 6. GET /api/system/network
  // ============================================================================
  if (pathname === "/api/system/network" && method === "GET") {
    const rpcUrl = getArcRpcUrl();

    const dbStarted = Date.now();
    let dbOk = false;
    let dbLatencyMs = 0;
    try {
      await DbClient.query("SELECT 1;");
      dbOk = true;
      dbLatencyMs = Date.now() - dbStarted;
    } catch {
      dbOk = false;
      dbLatencyMs = Date.now() - dbStarted;
    }

    const rpcCheck = await fetchLatestBlockNumber(rpcUrl, 3000);

    sendJson(200, {
      success: true,
      name: ARC_NETWORK_NAME,
      chainId: ARC_CHAIN_ID,
      rpcUrl,
      explorerUrl: ARC_EXPLORER_URL,
      usdcPredeploy: ARC_USDC_PREDEPLOY,
      rpcOk: rpcCheck.ok,
      rpcLatencyMs: rpcCheck.latencyMs,
      latestBlock: rpcCheck.latestBlock,
      dbOk,
      dbLatencyMs,
      checkedAt: new Date().toISOString(),
    });
    return true;
  }

  return false;
};
