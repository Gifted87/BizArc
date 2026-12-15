/**
 * BizArc Phase 3 Governance, SPRS Approvals, Policies, Liquidity Waterfall,
 * Production Readiness, Circuit Breakers, Smart Contracts Admin & Enforcer Console
 * Typed API Client.
 */

import { apiRequest, type ApiResponse } from "./httpClient";

// ============================================================================
// 1. SPRS / APPROVALS TYPES
// ============================================================================

export type SprDecisionType =
  | "APPROVE"
  | "REJECT"
  | "CANCEL_WITH_INSTRUCTIONS"
  | "ESCALATE";

export interface SprRequestRecord {
  request_id?: string;
  requestId?: string;
  company_id?: string;
  companyId?: string;
  action_type?: string;
  actionType?: string;
  status: string;
  amount_usdc?: string | number | null;
  amountUsdc?: string | number | null;
  reason?: string;
  rationale?: string;
  account_id?: string;
  accountId?: string;
  vendor_id?: string;
  vendorId?: string;
  requested_by?: string;
  requestedBy?: string;
  decided_by?: string;
  decidedBy?: string;
  admin_instruction?: string;
  adminInstruction?: string;
  admin_signature?: string;
  adminSignature?: string;
  created_at?: string;
  createdAt?: string;
  updated_at?: string;
  updatedAt?: string;
  payload?: Record<string, any>;
}

export interface SprSigningPayloadResponse {
  requestId: string;
  domain: {
    name?: string;
    version?: string;
    chainId?: number;
    verifyingContract?: `0x${string}`;
    salt?: `0x${string}`;
  };
  types: Record<string, Array<{ name: string; type: string }>>;
  primaryType: string;
  message: Record<string, any>;
  typedData?: {
    domain: Record<string, any>;
    types: Record<string, Array<{ name: string; type: string }>>;
    primaryType: string;
    message: Record<string, any>;
  };
  deadline?: number | string;
  signerAllowlist?: string[];
}

export interface SprDecisionPayload {
  decision: SprDecisionType;
  adminSignature?: string;
  signerAddress?: string;
  instructions?: string;
  reason?: string;
}

// ============================================================================
// 2. POLICIES & LIQUIDITY WATERFALL TYPES
// ============================================================================

export type RedemptionLatencyTier =
  | "TIER_A_INSTANT"
  | "TIER_B_BATCH_T0"
  | "TIER_C_BATCH_T1";

export interface GovernancePolicyProfile {
  profile_name?: string;
  profileName?: string;
  spending_limits?: {
    daily_hard_cap_usdc?: string | number;
    single_tx_human_gate_threshold_usdc?: string | number;
    monthly_budget_cap_usdc?: string | number;
  };
  investment_rules?: {
    target_vault?: string;
    max_company_allocation_ratio?: number;
    min_sweep_amount_usdc?: string | number;
    redemption_latency_tier?: RedemptionLatencyTier;
    auto_sweep_enabled?: boolean;
    auto_recall_enabled?: boolean;
  };
  anomaly_tolerances?: {
    max_price_hike_percentage?: number;
    max_price_hike_pct?: number;
    flag_unregistered_vendors?: boolean;
    require_three_way_match?: boolean;
  };
  declared_policies?: {
    tax_holdback_percentage?: number;
    tax_holdback_pct?: number;
    require_three_way_match?: boolean;
    flag_unregistered_vendors?: boolean;
    max_price_hike_pct?: number;
    anomaly_tolerances?: {
      max_price_hike_percentage?: number;
      max_price_hike_pct?: number;
      flag_unregistered_vendors?: boolean;
      require_three_way_match?: boolean;
    };
    [key: string]: any;
  };
  [key: string]: any;
}

export interface WaterfallAccountEntry {
  accountId: string;
  name?: string;
  role?: string;
  accountName?: string;
  accountType?: string;
  priority: number;
  excludeFromWaterfall: boolean;
  minFloorUsdc: string;
  maxBorrowRatioPct: number;
  approvalThresholdUsdc: string;
  isPayrollProtected?: boolean;
  liquidBalanceUsdc?: string;
}

export interface WaterfallPolicyConfig {
  companyId?: string;
  updatedAt?: string;
  accounts: WaterfallAccountEntry[];
}

// ============================================================================
// 3. PRODUCTION READINESS & CIRCUIT BREAKER TYPES
// ============================================================================

export interface ReadinessPillar {
  pillar: string;
  isReady: boolean;
  score: number;
  details: string;
  metadata?: Record<string, any>;
}

export interface CircuitBreakerStatus {
  active: boolean;
  reason?: string;
  triggeredAt?: string | null;
  disarmedAt?: string | null;
}

export interface ReadinessReport {
  overallReady: boolean;
  overallScore: number;
  evaluatedAt: string;
  activeProfile: string;
  pillars: Record<string, ReadinessPillar>;
  blockingIssues: string[];
  warnings: string[];
  circuitBreaker?: CircuitBreakerStatus;
  vaultOverride?: {
    address?: string | null;
    isAllowlisted?: boolean;
  };
  usycVaultOverride?: {
    vaultAddress?: string | null;
    isAllowlisted?: boolean;
  };
}

// ============================================================================
// 4. SMART CONTRACTS ADMIN TYPES
// ============================================================================

export interface ContractDescriptor {
  id?: string;
  key?: string;
  name: string;
  address: string | null;
  role?: string;
  configured?: boolean;
  verified?: boolean;
  explorerUrl?: string | null;
  status?: string;
}

export interface VaultWhitelistEntry {
  address: string;
  label?: string;
  addedBy?: string;
  addedAt?: string;
}

export interface ContractsStatusResponse {
  chainId: number;
  network: string;
  rpcUrl?: string;
  explorerUrl?: string;
  rpcConnected: boolean;
  latestBlock?: number | null;
  addresses?: {
    usdcPredeploy?: string | null;
    disbursalVault?: string | null;
    yieldVault?: string | null;
    mockUsycVault?: string | null;
  };
  contracts: ContractDescriptor[];
  vaultPaused: boolean;
  pausedReason?: string | null;
  pausedAt?: string | null;
  whitelist: VaultWhitelistEntry[];
}

// ============================================================================
// 5. ENFORCER CONSOLE TYPES
// ============================================================================

export interface EnforcerRuleItem {
  ruleId: string;
  tier: "TIER_A_MATH" | "TIER_B_POLICY" | string;
  category: string;
  name: string;
  description?: string;
  threshold: string;
  action: "ALLOW" | "ESCALATE" | "DENY" | string;
  isActive: boolean;
  active?: boolean;
}

export interface EnforcerSimulationInput {
  actionType: string;
  accountId?: string;
  amountUsdc: string;
  recipientAddress?: string;
  vendorVerified?: boolean;
  hasThreeWayMatch?: boolean;
  priceIncreasePct?: number;
  declaredReason?: string;
}

export interface EnforcerMatchedRule {
  ruleId: string;
  tier?: string;
  name?: string;
  triggered?: boolean;
  outcome: "PASS" | "WARN" | "TRIGGERED" | "ALLOW" | "ESCALATE" | "DENY" | string;
  detail: string;
}

export interface EnforcerSimulationResult {
  decision: "ALLOW" | "ESCALATE" | "DENY" | string;
  reason?: string;
  summary?: string;
  evaluatedAt?: string;
  matchedRules: EnforcerMatchedRule[];
}

// ============================================================================
// API FUNCTIONS
// ============================================================================

export async function listSprs(
  status?: string
): Promise<ApiResponse<SprRequestRecord[]>> {
  if (status === "PENDING") {
    return apiRequest<SprRequestRecord[]>("/api/sprs/pending", { method: "GET" });
  }
  const qs = status ? `?status=${encodeURIComponent(status)}` : "";
  return apiRequest<SprRequestRecord[]>(`/api/sprs${qs}`, { method: "GET" });
}

export async function getSprSigningPayload(
  requestId: string
): Promise<ApiResponse<SprSigningPayloadResponse>> {
  return apiRequest<SprSigningPayloadResponse>(
    `/api/sprs/${encodeURIComponent(requestId)}/signing-payload`,
    { method: "GET" }
  );
}

export async function decideSpr(
  requestId: string,
  body: SprDecisionPayload
): Promise<ApiResponse<any>> {
  return apiRequest<any>(
    `/api/sprs/${encodeURIComponent(requestId)}/decision`,
    {
      method: "POST",
      body: JSON.stringify({
        decision: body.decision,
        adminSignature: body.adminSignature,
        signerAddress: body.signerAddress,
        instructions: body.instructions,
        adminInstruction: body.instructions,
        reason: body.reason ?? body.instructions,
      }),
    }
  );
}

export async function getPolicies(): Promise<ApiResponse<GovernancePolicyProfile>> {
  return apiRequest<GovernancePolicyProfile>("/api/policies", { method: "GET" });
}

export async function updatePolicies(
  body: Record<string, any>
): Promise<ApiResponse<GovernancePolicyProfile>> {
  return apiRequest<GovernancePolicyProfile>("/api/policies", {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export async function getWaterfallPolicy(): Promise<ApiResponse<WaterfallPolicyConfig>> {
  return apiRequest<WaterfallPolicyConfig>("/api/policies/waterfall", {
    method: "GET",
  });
}

export async function updateWaterfallPolicy(
  body: { accounts: WaterfallAccountEntry[] } | Record<string, any>
): Promise<ApiResponse<WaterfallPolicyConfig>> {
  return apiRequest<WaterfallPolicyConfig>("/api/policies/waterfall", {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export async function getReadiness(): Promise<ApiResponse<ReadinessReport>> {
  return apiRequest<ReadinessReport>("/api/governance/readiness", {
    method: "GET",
  });
}

export async function promoteReadiness(body: {
  targetProfile?: "PRODUCTION" | "PRODUCTION_TESTNET";
  force?: boolean;
  rationale?: string;
}): Promise<ApiResponse<any>> {
  return apiRequest<any>("/api/governance/readiness/promote", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function overrideUsycVault(body: {
  vaultAddress: string;
  isAllowlisted?: boolean;
  reason: string;
}): Promise<ApiResponse<any>> {
  return apiRequest<any>("/api/governance/usyc-vault/override", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function tripCircuitBreaker(
  reason: string
): Promise<ApiResponse<any>> {
  return apiRequest<any>("/api/governance/circuit-breaker", {
    method: "POST",
    body: JSON.stringify({ reason }),
  });
}

export async function disarmCircuitBreaker(
  clearanceCode?: string
): Promise<ApiResponse<any>> {
  return apiRequest<any>("/api/governance/circuit-breaker/disarm", {
    method: "POST",
    body: JSON.stringify({ clearanceCode: clearanceCode ?? "" }),
  });
}

function normalizeContractsStatus(raw: any): ContractsStatusResponse {
  const isNestedNetwork = raw?.network && typeof raw.network === "object";
  const network = isNestedNetwork
    ? String(raw.network.name || "Arc Testnet")
    : String(raw?.network || "Arc Testnet");
  const chainId = Number(
    raw?.chainId ?? (isNestedNetwork ? raw.network.chainId : undefined) ?? 5042002
  );
  const rpcUrl = raw?.rpcUrl ?? (isNestedNetwork ? raw.network.rpcUrl : undefined);
  const explorerUrl =
    raw?.explorerUrl ?? (isNestedNetwork ? raw.network.explorerBaseUrl : undefined);
  const rpcConnected =
    typeof raw?.rpcConnected === "boolean"
      ? raw.rpcConnected
      : isNestedNetwork
        ? ["CONNECTED", "HEALTHY", "ONLINE"].includes(
            String(raw.network.rpcStatus || "").toUpperCase()
          )
        : false;
  const rawBlock =
    raw?.latestBlock !== undefined
      ? raw.latestBlock
      : isNestedNetwork
        ? raw.network.latestBlock
        : null;
  const latestBlock =
    rawBlock !== null && rawBlock !== undefined && Number.isFinite(Number(rawBlock))
      ? Number(rawBlock)
      : null;
  const vaultPaused =
    typeof raw?.vaultPaused === "boolean"
      ? raw.vaultPaused
      : Boolean(raw?.vaultPauseState?.paused ?? false);
  const pausedReason =
    raw?.pausedReason !== undefined
      ? raw.pausedReason
      : raw?.vaultPauseState?.reason ?? null;
  const pausedAt =
    raw?.pausedAt !== undefined
      ? raw.pausedAt
      : raw?.vaultPauseState?.updatedAt ?? null;
  const addresses = raw?.addresses ?? {
    disbursalVault: raw?.vaultPauseState?.vaultAddress ?? null,
  };

  return {
    chainId,
    network,
    rpcUrl,
    explorerUrl,
    rpcConnected,
    latestBlock,
    addresses,
    contracts: Array.isArray(raw?.contracts) ? raw.contracts : [],
    vaultPaused,
    pausedReason,
    pausedAt,
    whitelist: Array.isArray(raw?.whitelist) ? raw.whitelist : [],
  };
}

export async function getContractsStatus(): Promise<
  ApiResponse<ContractsStatusResponse>
> {
  const res = await apiRequest<any>("/api/contracts/status", {
    method: "GET",
  });
  if (!res.success) {
    return res as ApiResponse<ContractsStatusResponse>;
  }
  const raw = res.data || (res as any).status || res;
  return {
    ...res,
    data: normalizeContractsStatus(raw),
  };
}

export async function pauseVault(body: {
  reason?: string;
  vaultAddress?: string;
}): Promise<ApiResponse<any>> {
  return apiRequest<any>("/api/contracts/vault/pause", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function unpauseVault(body: {
  reason?: string;
  vaultAddress?: string;
}): Promise<ApiResponse<any>> {
  return apiRequest<any>("/api/contracts/vault/unpause", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function updateVaultWhitelist(body: {
  action: "ADD" | "REMOVE";
  address: string;
  label?: string;
}): Promise<ApiResponse<any>> {
  return apiRequest<any>("/api/contracts/vault/whitelist", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function getEnforcerRules(): Promise<ApiResponse<EnforcerRuleItem[]>> {
  const res = await apiRequest<any>("/api/governance/enforcer/rules", {
    method: "GET",
  });
  if (!res.success) {
    return res as ApiResponse<EnforcerRuleItem[]>;
  }
  const rawList: any[] = Array.isArray(res.data)
    ? res.data
    : Array.isArray(res.data?.rules)
      ? res.data.rules
      : Array.isArray((res as any).rules)
        ? (res as any).rules
        : [];
  const normalized: EnforcerRuleItem[] = rawList.map((r) => {
    const isActive = Boolean(r?.isActive ?? r?.active ?? false);
    return {
      ...r,
      isActive,
      active: isActive,
    };
  });
  return {
    ...res,
    data: normalized,
  };
}

export async function simulateEnforcer(
  body: EnforcerSimulationInput
): Promise<ApiResponse<EnforcerSimulationResult>> {
  return apiRequest<EnforcerSimulationResult>(
    "/api/governance/enforcer/simulate",
    {
      method: "POST",
      body: JSON.stringify(body),
    }
  );
}
