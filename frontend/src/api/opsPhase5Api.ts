/**
 * BizArc Phase 5 Operations, Daemon Runtime, Wallets Config & System Diagnostics API Client
 */

import { apiRequest, type ApiResponse } from "./httpClient";

// ============================================================================
// 1. DAEMON & RUNTIME TYPES (/api/daemon/*)
// ============================================================================

export interface BlockchainListenerStatusDto {
  running: boolean;
  active: boolean;
  latestBlock: number | null;
  watchedAccountsCount: number;
  watchedAddresses: string[];
  queuedEventsCount: number;
  lastPollAt: string | null;
}

export interface SchedulerStatusDto {
  running: boolean;
  enabled: boolean;
  intervalSeconds: number;
  nextRunAt: string | null;
  lastTickAt: string | null;
  tickCount: number;
}

export interface DaemonStatusResponse {
  success: boolean;
  uptimeSeconds: number;
  startedAt: string | null;
  isRunning: boolean;
  daemonAttached: boolean;
  blockchainListener: BlockchainListenerStatusDto;
  scheduler: SchedulerStatusDto;
}

export interface ToggleSchedulerResponse {
  success: boolean;
  scheduler: SchedulerStatusDto;
  daemonAttached: boolean;
}

export interface SchedulerTickSummaryDto {
  polledJobs: number;
  discoveredLiabilities: number;
  settledDisbursals: number;
  mode?: string;
}

export interface RunSchedulerTickResponse {
  success: boolean;
  executedAt: string;
  summary: SchedulerTickSummaryDto;
}

export interface RefreshListenerResponse {
  success: boolean;
  accountCount: number;
  watchedAccountsCount: number;
  watchedAddresses: string[];
  refreshedAt: string;
}

// ============================================================================
// 2. WALLETS & EXECUTION CONFIG TYPES (/api/wallets/config)
// ============================================================================

export type SigningMode = "CIRCLE_MANAGED" | "SERVER_WALLET" | "BROWSER_WALLET";

export interface AccountWalletMappingDto {
  accountId: string;
  accountName: string;
  role: string;
  walletAddress: string;
  circleWalletId: string | null;
}

export interface ServerWalletBalancesDto {
  nativeBalance: string;
  usdcBalance: string;
  rpcReachable: boolean;
  error?: string;
}

export interface WalletsConfigDto {
  signingMode: SigningMode;
  serverWalletAddress: string;
  serverWalletBalances: ServerWalletBalancesDto;
  circleConfigured: boolean;
  approvedSigners: string[];
  accountMappings: AccountWalletMappingDto[];
  updatedAt: string | null;
}

export interface WalletsConfigResponse {
  success: boolean;
  config: WalletsConfigDto;
}

export interface UpdateWalletsConfigRequest {
  signingMode?: SigningMode;
  approvedSigners?: string[];
  accountMappings?: Array<
    Pick<AccountWalletMappingDto, "accountId" | "circleWalletId"> &
      Partial<AccountWalletMappingDto>
  >;
}

// ============================================================================
// 3. SYSTEM NETWORK & HEALTH TYPES (/api/system/network & /health)
// ============================================================================

export interface SystemNetworkDto {
  success?: boolean;
  name: string;
  chainId: number;
  rpcUrl: string;
  explorerUrl: string;
  usdcPredeploy: string;
  rpcOk?: boolean;
  rpcLatencyMs?: number | null;
  latestBlock?: number | null;
  dbOk?: boolean;
  dbLatencyMs?: number | null;
  checkedAt?: string;
}

export interface HealthCheckItemDto {
  ok?: boolean;
  status?: string;
  latencyMs?: number | null;
  error?: string;
  [key: string]: unknown;
}

export interface HealthCheckDto {
  success?: boolean;
  ok?: boolean;
  status?: string;
  uptimeSeconds?: number;
  uptime?: number;
  timestamp?: string;
  db?: boolean | HealthCheckItemDto;
  checks?: Record<string, HealthCheckItemDto | boolean | string | undefined>;
  dependencies?: Record<string, string | boolean | undefined>;
  circuitBreaker?:
    | boolean
    | {
        tripped?: boolean;
        active?: boolean;
        status?: string;
        reason?: string;
      };
  [key: string]: unknown;
}

// ============================================================================
// HELPERS
// ============================================================================

function unwrapPayload<T>(res: ApiResponse<T>): ApiResponse<T> {
  if (!res.success) return res;
  if (res.data !== undefined) return res;
  return {
    ...res,
    data: res as unknown as T,
  };
}

function looksLikeHealthPayload(obj: unknown): obj is HealthCheckDto {
  if (!obj || typeof obj !== "object") return false;
  const candidate = obj as Record<string, unknown>;
  return (
    typeof candidate.status === "string" ||
    typeof candidate.ok === "boolean" ||
    (candidate.checks !== undefined && typeof candidate.checks === "object") ||
    (candidate.dependencies !== undefined && typeof candidate.dependencies === "object") ||
    typeof candidate.uptimeSeconds === "number" ||
    typeof candidate.uptime === "number" ||
    candidate.db !== undefined
  );
}

// ============================================================================
// API FUNCTIONS
// ============================================================================

export async function getDaemonStatus(): Promise<ApiResponse<DaemonStatusResponse>> {
  const res = await apiRequest<DaemonStatusResponse>("/api/daemon/status", {
    method: "GET",
  });
  return unwrapPayload(res);
}

export async function toggleDaemonScheduler(
  enabled?: boolean
): Promise<ApiResponse<ToggleSchedulerResponse>> {
  const res = await apiRequest<ToggleSchedulerResponse>("/api/daemon/scheduler/toggle", {
    method: "POST",
    body: JSON.stringify(enabled !== undefined ? { enabled } : {}),
  });
  return unwrapPayload(res);
}

export async function runDaemonSchedulerTick(): Promise<ApiResponse<RunSchedulerTickResponse>> {
  const res = await apiRequest<RunSchedulerTickResponse>("/api/daemon/scheduler/tick", {
    method: "POST",
    body: JSON.stringify({}),
  });
  return unwrapPayload(res);
}

export async function refreshDaemonListener(): Promise<ApiResponse<RefreshListenerResponse>> {
  const res = await apiRequest<RefreshListenerResponse>("/api/daemon/listener/refresh", {
    method: "POST",
    body: JSON.stringify({}),
  });
  return unwrapPayload(res);
}

export async function getWalletsConfig(): Promise<ApiResponse<WalletsConfigResponse>> {
  const res = await apiRequest<WalletsConfigResponse>("/api/wallets/config", {
    method: "GET",
  });
  return unwrapPayload(res);
}

export async function updateWalletsConfig(
  payload: UpdateWalletsConfigRequest
): Promise<ApiResponse<WalletsConfigResponse>> {
  const res = await apiRequest<WalletsConfigResponse>("/api/wallets/config", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
  return unwrapPayload(res);
}

export async function getSystemNetwork(): Promise<ApiResponse<SystemNetworkDto>> {
  const res = await apiRequest<SystemNetworkDto>("/api/system/network", {
    method: "GET",
  });
  return unwrapPayload(res);
}

export async function getHealthCheck(): Promise<ApiResponse<HealthCheckDto>> {
  const res = await apiRequest<HealthCheckDto>("/health", {
    method: "GET",
    companyId: null,
  });

  const payload = res.data ?? (res as unknown as HealthCheckDto);
  if (res.success && looksLikeHealthPayload(payload)) {
    return {
      ...res,
      data: payload,
    };
  }

  // Fallback to /api/health when Vite dev proxy only forwards /api/*
  const fallbackRes = await apiRequest<HealthCheckDto>("/api/health", {
    method: "GET",
    companyId: null,
  });
  const fallbackPayload = fallbackRes.data ?? (fallbackRes as unknown as HealthCheckDto);
  if (fallbackRes.success && looksLikeHealthPayload(fallbackPayload)) {
    return {
      ...fallbackRes,
      data: fallbackPayload,
    };
  }

  return res.success
    ? {
        success: false,
        error: "Health endpoint did not return a valid diagnostic JSON payload.",
      }
    : res;
}
