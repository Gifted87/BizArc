/**
 * BizArc Phase 4 Payment Rails Hub Typed API Client.
 * Covers DisbursalVault, Modular Session Keys, ERC-3009 Authorizations,
 * Gateway x402 Micropayments, and 5-Method Fiat Payouts.
 */

import { apiRequest, type ApiResponse } from "./httpClient";

/* ─────────────────────────── Summary ─────────────────────────── */

export interface RailSummaryItem {
  id?: string;
  rail?: string;
  label?: string;
  name?: string;
  status: string;
  active?: boolean;
  txCount?: number;
  count?: number;
  totalVolumeUsdc?: number;
  volumeUsdc?: number;
  lastActivityAt?: string | null;
  details?: Record<string, unknown>;
  description?: string;
  metricLabel?: string;
  metricValue?: string;
}

export interface RailsSummaryResponse {
  rails: RailSummaryItem[];
  totalVolumeUsdc: number;
  activeRailsCount: number;
  updatedAt: string;
}

/* ───────────────────────── DisbursalVault ───────────────────────── */

export interface DisbursalVaultTx {
  executionId?: string;
  id?: string;
  accountId?: string;
  vendorId?: string;
  payoutAddress: string;
  amountUsdc: number;
  invoiceId?: string | null;
  status: string;
  txHash?: string | null;
  simulated?: boolean;
  idempotencyKey?: string;
  message?: string;
  executedAt: string;
}

export interface DisbursalVaultState {
  vaultAddress: string;
  network: string;
  chainId: number;
  perTxCapUsdc: number;
  dailyCapUsdc: number;
  dailySpentUsdc: number;
  vaultBalanceUsdc: number;
  executorGranted: boolean;
  adminApprover: string;
  recentDisbursals: DisbursalVaultTx[];
}

export interface ExecuteDisbursalVaultRequest {
  accountId: string;
  vendorId?: string;
  payoutAddress: string;
  amountUsdc: number;
  invoiceId?: string;
  simulateOnly?: boolean;
  adminSignature?: string;
}

export interface ExecuteDisbursalVaultResponse {
  executionId: string;
  status: string;
  txHash: string | null;
  simulated: boolean;
  amountUsdc: number;
  payoutAddress: string;
  idempotencyKey: string;
  message: string;
  executedAt: string;
}

/* ───────────────────────── Session Keys ───────────────────────── */

export interface SessionKeyDto {
  sessionKeyId: string;
  accountId: string;
  allowedRecipient: string;
  maxAmountPerCycleUsdc: number;
  currentCycleSpentUsdc: number;
  cycleDurationSeconds: number;
  validUntilTimestamp: number;
  publicKeyHex?: string | null;
  isActive: boolean;
  createdAt?: string;
  revokedAt?: string | null;
}

export interface SessionKeysListResponse {
  sessionKeys: SessionKeyDto[];
  activeCount: number;
  revokedCount: number;
}

export interface CreateSessionKeyRequest {
  accountId: string;
  allowedRecipient: string;
  maxAmountPerCycleUsdc: number;
  cycleDurationSeconds?: number;
  validUntilTimestamp?: number;
  publicKeyHex?: string;
}

export interface RevokeSessionKeyResponse {
  sessionKeyId: string;
  isActive: false;
  revokedAt: string;
}

/* ─────────────────────────── ERC-3009 ─────────────────────────── */

export type Erc3009Method =
  | "transferWithAuthorization"
  | "receiveWithAuthorization";

export interface Erc3009AuthDto {
  nonce: string;
  fromAddress?: string;
  toAddress?: string;
  from?: string;
  to?: string;
  amountRaw?: string;
  amountUsdc: number;
  value?: string;
  validAfter?: number;
  validBefore?: number;
  intentId?: string | null;
  method?: Erc3009Method;
  status?: string;
  txHash?: string | null;
  executedAt: string;
}

export interface Erc3009ListResponse {
  chainId: number;
  usdcContract: string;
  authorizations: Erc3009AuthDto[];
}

export interface PrepareErc3009Request {
  from: string;
  to: string;
  amountUsdc: number;
  validForSeconds?: number;
  method?: Erc3009Method;
}

export interface Erc3009TypedData {
  domain: {
    name?: string;
    version?: string;
    chainId?: number | string;
    verifyingContract?: string;
    [key: string]: unknown;
  };
  types: Record<string, Array<{ name: string; type: string }>>;
  primaryType: string;
  message: Record<string, unknown>;
}

export interface PrepareErc3009Response {
  method: Erc3009Method;
  chainId: number;
  usdcContract: string;
  nonce: string;
  amountRaw: string;
  validAfter: number;
  validBefore: number;
  typedData: Erc3009TypedData;
}

export interface SubmitErc3009Request {
  from: string;
  to: string;
  value: string;
  validAfter: number;
  validBefore: number;
  nonce: string;
  signature: string;
  method?: Erc3009Method;
  intentId?: string;
}

export interface SubmitErc3009Response {
  nonce: string;
  status: string;
  txHash: string | null;
  from: string;
  to: string;
  amountUsdc: number;
  executedAt: string;
}

/* ───────────────────────── Gateway x402 ───────────────────────── */

export interface X402LogDto {
  id?: string;
  logId?: string;
  url: string;
  method: "GET" | "POST" | string;
  httpStatus: number;
  challengeDetected?: boolean;
  paymentRequired?: boolean;
  amountUsdc?: number | null;
  priceUsdc?: number | null;
  payTo?: string | null;
  withinCap?: boolean;
  scheme?: string | null;
  network?: string | null;
  status: string;
  dryRun?: boolean;
  latencyMs: number;
  rawChallengeHeader?: string | null;
  txHash?: string | null;
  message?: string | null;
  probedAt?: string;
  createdAt?: string;
}

export interface X402LogsResponse {
  logs: X402LogDto[];
  autoPayCapUsdc: number;
  totalProbes: number;
}

export interface TestX402Request {
  url: string;
  method?: "GET" | "POST";
  maxPriceUsdc?: number;
  dryRun?: boolean;
}

/* ───────────────────────── Fiat Payouts ───────────────────────── */

export type FiatMethodCode =
  | "ACH"
  | "WIRE"
  | "SEPA"
  | "FASTER_PAYMENTS"
  | "INSTANT_RTP";

export interface FiatMethodInfo {
  method: FiatMethodCode;
  backendSubMethod?: string;
  label?: string;
  name?: string;
  currency: string;
  settlementEta?: string;
  eta?: string;
  feeEstimateUsdc?: number;
  estimatedFeeUsdc?: number;
  feeUsdc?: number;
  feeDescription?: string;
  provider: string;
  available: boolean;
  requiredFields?: string[];
  minAmountUsdc?: number;
  maxAmountUsdc?: number;
}

export interface FiatPayoutDto {
  payoutId: string;
  accountId: string;
  vendorId: string;
  method: FiatMethodCode | string;
  subMethod?: string;
  amountUsdc: number;
  feeUsdc: number;
  status: string;
  imadOmadTrace?: string | null;
  traceRef?: string | null;
  circlePayoutRef?: string | null;
  burnTxHash?: string | null;
  invoiceRef?: string | null;
  eta?: string | null;
  estimatedArrival?: string | null;
  beneficiaryName?: string | null;
  createdAt: string;
  settledAt?: string | null;
}

export interface FiatRailsResponse {
  methods: FiatMethodInfo[];
  payouts: FiatPayoutDto[];
}

export interface FiatBeneficiaryInput {
  accountHolderName: string;
  accountNumberOrIban: string;
  routingOrSwiftOrSortCode: string;
  bankCountry: string;
  bankName?: string;
}

export interface DispatchFiatPayoutRequest {
  accountId: string;
  vendorId: string;
  amountUsdc: number;
  method: FiatMethodCode;
  invoiceRef?: string;
  beneficiary: FiatBeneficiaryInput;
}

/* ─────────────────────────── API Calls ─────────────────────────── */

export function getRailsSummary(): Promise<ApiResponse<RailsSummaryResponse>> {
  return apiRequest<RailsSummaryResponse>("/api/rails/summary", {
    method: "GET",
  });
}

export function getDisbursalVault(): Promise<ApiResponse<DisbursalVaultState>> {
  return apiRequest<DisbursalVaultState>("/api/rails/disbursal-vault", {
    method: "GET",
  });
}

export function executeDisbursalVault(
  payload: ExecuteDisbursalVaultRequest
): Promise<ApiResponse<ExecuteDisbursalVaultResponse>> {
  return apiRequest<ExecuteDisbursalVaultResponse>(
    "/api/rails/disbursal-vault/execute",
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

export function getSessionKeys(): Promise<ApiResponse<SessionKeysListResponse>> {
  return apiRequest<SessionKeysListResponse>("/api/rails/session-keys", {
    method: "GET",
  });
}

export function createSessionKey(
  payload: CreateSessionKeyRequest
): Promise<ApiResponse<SessionKeyDto>> {
  return apiRequest<SessionKeyDto>("/api/rails/session-keys", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function revokeSessionKey(
  sessionKeyId: string
): Promise<ApiResponse<RevokeSessionKeyResponse>> {
  return apiRequest<RevokeSessionKeyResponse>(
    `/api/rails/session-keys/${encodeURIComponent(sessionKeyId)}/revoke`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function getErc3009Authorizations(): Promise<
  ApiResponse<Erc3009ListResponse>
> {
  return apiRequest<Erc3009ListResponse>("/api/rails/erc3009", {
    method: "GET",
  });
}

export function prepareErc3009(
  payload: PrepareErc3009Request
): Promise<ApiResponse<PrepareErc3009Response>> {
  return apiRequest<PrepareErc3009Response>("/api/rails/erc3009/prepare", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function submitErc3009(
  payload: SubmitErc3009Request
): Promise<ApiResponse<SubmitErc3009Response>> {
  return apiRequest<SubmitErc3009Response>("/api/rails/erc3009/submit", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function getX402Logs(): Promise<ApiResponse<X402LogsResponse>> {
  return apiRequest<X402LogsResponse>("/api/rails/x402/logs", {
    method: "GET",
  });
}

export function testX402Endpoint(
  payload: TestX402Request
): Promise<ApiResponse<X402LogDto>> {
  return apiRequest<X402LogDto>("/api/rails/x402/test", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function getFiatRails(): Promise<ApiResponse<FiatRailsResponse>> {
  return apiRequest<FiatRailsResponse>("/api/rails/fiat", {
    method: "GET",
  });
}

export function dispatchFiatPayout(
  payload: DispatchFiatPayoutRequest
): Promise<ApiResponse<FiatPayoutDto>> {
  return apiRequest<FiatPayoutDto>("/api/rails/fiat/dispatch", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export const railsPhase4Api = {
  getRailsSummary,
  getDisbursalVault,
  executeDisbursalVault,
  getSessionKeys,
  createSessionKey,
  revokeSessionKey,
  getErc3009Authorizations,
  prepareErc3009,
  submitErc3009,
  getX402Logs,
  testX402Endpoint,
  getFiatRails,
  dispatchFiatPayout,
};
