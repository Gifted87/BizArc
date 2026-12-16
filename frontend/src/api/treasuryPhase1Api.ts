/**
 * BizArc Phase 1 Treasury API Client
 * Typed wrapper around centralized httpClient covering:
 * - Account Detail & Policy Config
 * - USYC Yield Positions, History, Sweep & Recall
 * - Funding Options, CCTP Quotes & Testnet Faucet
 * - Internal Transfers & Cross-Chain Swaps
 * - Guided Onboarding Questions, Policy Proposal & Completion
 */

import { apiRequest, type ApiResponse } from "./httpClient";

export type { ApiResponse };

/* ───────────────────────── Account Detail ───────────────────────── */

export interface AccountPolicyConfig {
  minOperatingFloorUsdc?: string | number;
  safetyBufferRatio?: string | number;
  perTxCapUsdc?: string | number;
  dailyCapUsdc?: string | number;
  weeklyCapUsdc?: string | number;
  monthlyCapUsdc?: string | number;
  maxAutonomousSweepUsdc?: string | number;
  maxAutonomousSweepLimit?: string | number;
  excludeFromWaterfall?: boolean;
  authorizedCategories?: string[];
  [key: string]: any;
}

export interface AccountJournalEntry {
  entryId?: string;
  sequenceId?: number | string;
  sequence_id?: number | string;
  id?: string;
  timestamp?: string;
  createdAt?: string;
  created_at?: string;
  accountId?: string;
  account_id?: string;
  companyId?: string;
  entryType?: string;
  actionType?: string;
  action_type?: string;
  direction?: "INFLOW" | "OUTFLOW" | string;
  debitAccount?: string;
  debit_account?: string;
  creditAccount?: string;
  credit_account?: string;
  amountUsdc?: string | number;
  amount_usdc?: string | number;
  assetSymbol?: string;
  counterparty?: string;
  description?: string;
  documentRef?: string;
  document_ref?: string;
  txHash?: string | null;
  tx_hash?: string | null;
  memo?: string;
  currentHash?: string;
  current_hash?: string;
  previousHash?: string;
  previous_hash?: string;
  [key: string]: any;
}

export interface AccountDetailResponse {
  account: {
    accountId: string;
    name: string;
    role: string;
    chain?: string;
    address: string;
    liquidUsdc: string | number;
    investedUsyc: string | number;
    totalEffectiveUsdc: string | number;
    committedLiabilities30dUsdc?: string | number;
    protectedReserveUsdc?: string | number;
    freeCapitalUsdc?: string | number;
    safeToInvestUsdc?: string | number;
    excludeFromWaterfall?: boolean;
    isActive?: boolean;
    vaultRegistered?: boolean;
    authorizedCategories?: string[];
    policy?: AccountPolicyConfig;
    [key: string]: any;
  };
  policy?: AccountPolicyConfig;
  journalEntries?: AccountJournalEntry[];
  yieldPosition?: {
    shares?: string | number;
    investedUsyc?: string | number;
    accruedYieldUsdc?: string | number;
    apyPct?: string | number;
    [key: string]: any;
  };
  recentYieldMoves?: YieldMoveItem[];
  [key: string]: any;
}

/* ───────────────────────── Yield (USYC) ───────────────────────── */

export interface YieldPosition {
  accountId: string;
  accountName: string;
  name?: string;
  role?: string;
  address?: string;
  chain?: string;
  liquidUsdc: string | number;
  investedUsyc: string | number;
  shares?: string | number;
  totalEffectiveUsdc: string | number;
  protectedReserveUsdc: string | number;
  committedLiabilities30dUsdc?: string | number;
  safeToInvestUsdc: string | number;
  apyPct?: string | number;
  accruedYieldUsdc?: string | number;
  excludeFromWaterfall?: boolean;
  vaultRegistered?: boolean;
  isActive?: boolean;
  status?: "SAFE_TO_INVEST" | "RECALL_REQUIRED" | "BALANCED" | string;
  [key: string]: any;
}

export interface YieldPositionsResponse {
  positions: YieldPosition[];
  summary?: {
    totalInvestedUsyc: string | number;
    totalLiquidUsdc: string | number;
    totalEffectiveUsdc?: string | number;
    totalSafeToInvestUsdc: string | number;
    totalProtectedReserveUsdc?: string | number;
    totalCommittedLiabilities30dUsdc?: string | number;
    protectedReserveUsdc?: string | number;
    committedLiabilities30dUsdc?: string | number;
    weightedApyPct?: string | number;
    totalAccruedYieldUsdc?: string | number;
    [key: string]: any;
  };
  apyPct?: string | number;
  [key: string]: any;
}

export interface YieldHistoryPoint {
  date: string;
  label?: string;
  liquidUsdc: string | number;
  investedUsyc: string | number;
  totalEffectiveUsdc?: string | number;
  accruedYieldUsdc?: string | number;
  apyPct?: string | number;
  [key: string]: any;
}

export interface YieldMoveItem {
  id: string;
  accountId: string;
  accountName?: string;
  kind: "SWEEP" | "RECALL" | string;
  actionType?: string;
  amountUsdc: string;
  reason?: string;
  actor?: string;
  autonomous?: boolean;
  txHash?: string;
  status?: string;
  at?: string;
  createdAt?: string;
  timestamp?: string;
  [key: string]: any;
}

export interface YieldHistoryResponse {
  days?: number;
  accountId?: string;
  series: YieldHistoryPoint[];
  moves?: YieldMoveItem[];
  currentApyPct?: string | number;
  [key: string]: any;
}

/* ───────────────────────── Funding & CCTP ───────────────────────── */

export interface FundingSessionItem {
  id?: string;
  session_id?: string;
  rail?: string;
  method?: string;
  accountId?: string;
  account_id?: string;
  amountUsdc?: string | number;
  amount_usdc?: string | number;
  reference?: string;
  tracking_memo?: string;
  checkoutUrl?: string | null;
  checkout_url?: string | null;
  cli_command?: string | null;
  status?: string;
  createdAt?: string;
  created_at?: string;
  confirmedAt?: string | null;
  confirmed_at?: string | null;
  [key: string]: any;
}

export interface FundingOptionsResponse {
  accountId?: string;
  accountName?: string;
  accountRole?: string;
  walletAddress?: string;
  network?: string;
  chain?: string;
  chainId?: number;
  rails?: Record<string, any>;
  recentSessions?: FundingSessionItem[];
  fiat?: {
    fedwire?: {
      available?: boolean;
      beneficiary?: string;
      bank?: string;
      routing?: string;
      account?: string;
      memo?: string;
      speed?: string;
      [key: string]: any;
    };
    ach?: {
      available?: boolean;
      routing?: string;
      account?: string;
      memo?: string;
      speed?: string;
      [key: string]: any;
    };
    sepa?: {
      available?: boolean;
      iban?: string;
      bic?: string;
      memo?: string;
      speed?: string;
      [key: string]: any;
    };
    card?: {
      available?: boolean;
      currencies?: string[];
      speed?: string;
      maxUsdc?: string;
      [key: string]: any;
    };
    [key: string]: any;
  };
  crypto?: {
    arcNative?: {
      available?: boolean;
      chain?: string;
      chainId?: number;
      token?: string;
      depositAddress?: string;
      speed?: string;
      [key: string]: any;
    };
    cctp?: {
      available?: boolean;
      supportedChains?: string[];
      targetAddress?: string;
      speed?: string;
      [key: string]: any;
    };
    bridge?: {
      available?: boolean;
      chains?: string[];
      targetAddress?: string;
      speed?: string;
      [key: string]: any;
    };
    [key: string]: any;
  };
  faucetAvailable?: boolean;
  [key: string]: any;
}

export interface CctpQuoteRequest {
  sourceChain: string;
  destinationChain?: string;
  amountUsdc: string;
  destinationAccountId?: string;
  destinationAddress?: string;
  [key: string]: any;
}

export interface CctpQuoteResponse {
  quoteId?: string;
  sourceChain: string;
  destinationChain: string;
  amountUsdc: string;
  estimatedReceiveUsdc?: string;
  estimatedReceivedUsdc?: string;
  feeUsdc?: string;
  bridgeFeeUsdc?: string;
  gasEstimateUsdc?: string;
  etaSeconds?: number;
  estimatedTimeSeconds?: number;
  etaLabel?: string;
  bridgeProtocol?: string;
  route?: string;
  sourceDomain?: number;
  destinationDomain?: number;
  burnContract?: string;
  depositAddress?: string;
  destinationAddress?: string;
  expiresAt?: string;
  quote?: CctpQuoteResponse;
  [key: string]: any;
}

export interface FaucetRequest {
  accountId: string;
  amountUsdc?: string;
  token?: "USDC" | "USYC" | string;
  [key: string]: any;
}

export interface FaucetResponse {
  accountId: string;
  amountUsdc?: string;
  creditedUsdc?: string;
  token?: string;
  txHash?: string;
  newLiquidUsdc?: string;
  message?: string;
  [key: string]: any;
}

export interface SwapEstimateResponse {
  fromChain?: string;
  fromToken?: string;
  fromAmount?: string;
  toChain?: string;
  toToken?: string;
  estimatedToAmount?: string;
  exchangeRate?: number;
  slippagePercent?: number;
  estimatedFeeUsdc?: string;
  routeAggregator?: string;
  isCrossChain?: boolean;
  warnings?: string[];
  [key: string]: any;
}

export interface SwapExecuteResponse {
  swapId?: string;
  success?: boolean;
  status?: string;
  fromAmount?: string;
  toAmount?: string;
  sourceTxHash?: string;
  destinationTxHash?: string;
  txHash?: string;
  realizedRate?: number;
  error?: string;
  journalSequenceId?: string;
  timestamp?: string;
  [key: string]: any;
}

/* ───────────────────────── Transfers & Swaps ───────────────────────── */

export interface TransferHistoryItem {
  id: string;
  type?: "INTERNAL_TRANSFER" | "SWAP" | "CCTP" | "DEPOSIT" | string;
  fromAccountId?: string;
  fromAccountName?: string;
  toAccountId?: string;
  toAccountName?: string;
  fromChain?: string;
  toChain?: string;
  fromToken?: string;
  toToken?: string;
  amountUsdc: string;
  memo?: string;
  status?: string;
  txHash?: string;
  createdAt: string;
  [key: string]: any;
}

export interface TransferHistoryResponse {
  transfers: TransferHistoryItem[];
  total?: number;
  [key: string]: any;
}

/* ───────────────────────── Onboarding ───────────────────────── */

export interface OnboardingQuestion {
  questionId: string;
  id?: string;
  section?: string;
  category?: string;
  questionText: string;
  label?: string;
  helpText?: string;
  derivedParameterName?: string;
  formulaDescription?: string;
  responseType: "NUMBER" | "PERCENTAGE" | "SELECT" | "BOOLEAN" | "TEXT" | string;
  options?: Array<{ label: string; value: string | number | boolean; numericValue?: number }>;
  defaultValue?: string | number | boolean;
  required?: boolean;
  [key: string]: any;
}

export interface OnboardingSection {
  id: string;
  title: string;
  description?: string;
  count?: number;
  questions: OnboardingQuestion[];
  [key: string]: any;
}

export interface OnboardingQuestionsResponse {
  totalCount?: number;
  sections?: OnboardingSection[];
  questions?: OnboardingQuestion[];
  version?: string;
  [key: string]: any;
}

export interface PolicySuggestedAccount {
  accountId: string;
  name: string;
  role: string;
  minOperatingFloorUsdc: string | number;
  safetyBufferRatio: string | number;
  perTxCapUsdc?: string | number;
  dailyCapUsdc?: string | number;
  weeklyCapUsdc?: string | number;
  monthlyCapUsdc?: string | number;
  maxAutonomousSweepUsdc?: string | number;
  excludeFromWaterfall?: boolean;
  authorizedCategories?: string[];
  [key: string]: any;
}

export interface PolicyProposal {
  summary?: string;
  riskProfile?: "CONSERVATIVE" | "BALANCED" | "GROWTH" | string;
  derivedParameters?:
    | Record<string, number>
    | Array<{ name: string; label?: string; value: string | number; unit?: string }>;
  spendingLimits?: {
    singleTxHumanGateUsdc?: string | number;
    dailyHardCapUsdc?: string | number;
    dailyCapUsdc?: string | number;
    weeklyCapUsdc?: string | number;
    monthlyCapUsdc?: string | number;
    [key: string]: any;
  };
  investmentRules?: {
    maxAllocationRatio?: string | number;
    maxAllocationRatioPct?: string | number;
    minSweepUsdc?: string | number;
    hysteresisBandUsdc?: string | number;
    hysteresisBandPct?: string | number;
    autoSweep?: boolean;
    autoSweepEnabled?: boolean;
    autoRecall?: boolean;
    autoRecallEnabled?: boolean;
    [key: string]: any;
  };
  suggestedAccounts?: PolicySuggestedAccount[];
  circleCliGuardrails?: string[];
  accounts?: PolicySuggestedAccount[];
  guardrails?: {
    minOperatingFloorUsdc?: string | number;
    safetyBufferRatio?: string | number;
    singleTxHumanGateUsdc?: string | number;
    dailyHardCapUsdc?: string | number;
    maxAutonomousSweepUsdc?: string | number;
    autoSweep?: boolean;
    autoSweepEnabled?: boolean;
    [key: string]: any;
  };
  rationale?: string | string[];
  llmMode?: string;
  [key: string]: any;
}

export interface ProposePolicyRequest {
  companyProfile?: {
    companyName?: string;
    legalName?: string;
    jurisdiction?: string;
    industry?: string;
    monthlyBurnUsdc?: string | number;
    [key: string]: any;
  };
  answers: Record<string, any> | Array<{ questionId: string; answer: any }>;
  path?: "GUIDED" | "GUIDED_FULL" | "QUICK_START" | string;
  [key: string]: any;
}

export interface ProposePolicyResponse {
  proposal: PolicyProposal;
  sessionId?: string;
  [key: string]: any;
}

export interface OnboardingCompleteRequest {
  sessionId?: string;
  companyProfile?: Record<string, any>;
  answers?: Record<string, any> | Array<{ questionId: string; answer: any }>;
  policy?: Record<string, any>;
  proposal?: PolicyProposal;
  accounts?: Array<Record<string, any>>;
  approverWallet?: string;
  vaultRegistered?: boolean;
  circleCliAcknowledged?: boolean;
  [key: string]: any;
}

export interface OnboardingCompleteResponse {
  completed?: boolean;
  companyId?: string;
  completedAt?: string;
  accountsCreated?: number;
  vaultRegistered?: boolean;
  status?: string;
  createdAccounts?: Array<Record<string, any>>;
  message?: string;
  [key: string]: any;
}

export interface OnboardingStatusChecklist {
  companyProfile?: boolean;
  mathQaCompleted?: boolean;
  policyApproved?: boolean;
  accountsConfigured?: boolean;
  vaultRegistered?: boolean;
  funded?: boolean;
  [key: string]: boolean | undefined;
}

export interface OnboardingStatusResponse {
  companyId?: string;
  isComplete?: boolean;
  completed?: boolean;
  activationStatus?: string;
  currentStep?: string | number;
  completedSteps?: number[];
  checklist?:
    | OnboardingStatusChecklist
    | Array<{ id?: string; key?: string; label: string; done?: boolean; completed?: boolean }>;
  totalLiquidUsdc?: number | string;
  fundedThresholdMet?: boolean;
  accountsCount?: number;
  hasPolicy?: boolean;
  [key: string]: any;
}

/* ───────────────────────── Named API Functions ───────────────────────── */

export async function getAccountDetail(
  accountId: string
): Promise<ApiResponse<AccountDetailResponse>> {
  return apiRequest<AccountDetailResponse>(
    `/api/accounts/${encodeURIComponent(accountId)}`,
    { method: "GET" }
  );
}

export async function updateAccountConfig(
  accountId: string,
  payload: Record<string, any>
): Promise<ApiResponse<any>> {
  return apiRequest<any>(`/api/accounts/${encodeURIComponent(accountId)}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function getYieldPositions(): Promise<
  ApiResponse<YieldPositionsResponse>
> {
  return apiRequest<YieldPositionsResponse>(`/api/yield/positions`, {
    method: "GET",
  });
}

export async function getYieldHistory(params?: {
  accountId?: string;
  days?: number;
}): Promise<ApiResponse<YieldHistoryResponse>> {
  const qs = new URLSearchParams();
  if (params?.accountId) qs.set("accountId", params.accountId);
  if (params?.days !== undefined) qs.set("days", String(params.days));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return apiRequest<YieldHistoryResponse>(`/api/yield/history${suffix}`, {
    method: "GET",
  });
}

export async function executeSweep(
  accountId: string,
  amountUsdc: string
): Promise<ApiResponse<any>> {
  return apiRequest<any>(`/api/yield/sweep`, {
    method: "POST",
    body: JSON.stringify({ accountId, amountUsdc }),
  });
}

export async function executeRecall(
  accountId: string,
  amountUsdc: string
): Promise<ApiResponse<any>> {
  return apiRequest<any>(`/api/yield/recall`, {
    method: "POST",
    body: JSON.stringify({ accountId, amountUsdc }),
  });
}

export async function getFundingOptions(
  accountId?: string
): Promise<ApiResponse<FundingOptionsResponse>> {
  const suffix = accountId
    ? `?accountId=${encodeURIComponent(accountId)}`
    : "";
  return apiRequest<FundingOptionsResponse>(`/api/funding/options${suffix}`, {
    method: "GET",
  });
}

export async function getCctpQuote(
  payload: CctpQuoteRequest
): Promise<ApiResponse<CctpQuoteResponse>> {
  return apiRequest<CctpQuoteResponse>(`/api/funding/cctp-quote`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function requestFaucet(
  payload: FaucetRequest
): Promise<ApiResponse<FaucetResponse>> {
  return apiRequest<FaucetResponse>(`/api/funding/faucet`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function getTransfersHistory(params?: {
  accountId?: string;
  limit?: number;
}): Promise<ApiResponse<TransferHistoryResponse>> {
  const qs = new URLSearchParams();
  if (params?.accountId) qs.set("accountId", params.accountId);
  if (params?.limit !== undefined) qs.set("limit", String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return apiRequest<TransferHistoryResponse>(
    `/api/transfers/history${suffix}`,
    { method: "GET" }
  );
}

export async function executeInternalTransfer(payload: {
  fromAccountId: string;
  toAccountId: string;
  amountUsdc: string;
  memo?: string;
  adminSignature?: string;
  typedData?: Record<string, any>;
}): Promise<ApiResponse<any>> {
  return apiRequest<any>(`/api/accounts/transfer`, {
    method: "POST",
    body: JSON.stringify({
      ...payload,
      reason: payload.memo,
    }),
  });
}

export async function estimateSwap(payload: {
  fromChain: string;
  fromToken: string;
  toChain?: string;
  toToken?: string;
  amount: string;
}): Promise<ApiResponse<SwapEstimateResponse>> {
  return apiRequest<SwapEstimateResponse>(`/api/swaps/estimate`, {
    method: "POST",
    body: JSON.stringify({
      toChain: "Arc",
      toToken: "USDC",
      ...payload,
    }),
  });
}

export async function executeSwap(
  payload: Record<string, any>
): Promise<ApiResponse<SwapExecuteResponse>> {
  return apiRequest<SwapExecuteResponse>(`/api/swaps/execute`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export interface OnboardingQuestionDto {
  questionId: string;
  category: string;
  scope?: "org" | "account" | "liability";
  questionText: string;
  helpText?: string;
  responseType: "NUMBER" | "PERCENTAGE" | "SELECT" | "BOOLEAN";
  options?: Array<{ label: string; value: any; numericValue?: number }>;
  defaultValue?: any;
  derivedParameterName?: string;
  formulaDescription?: string;
}

export interface OnboardingAccountDto {
  accountId: string;
  companyId?: string;
  name: string;
  role: string;
  walletAddress: string;
  circleWalletId?: string | null;
  chainId: number;
  minOperatingFloorUsdc: number;
  safetyBufferRatio: number;
  perTxCapUsdc: number;
  dailyCapUsdc: number;
  weeklyCapUsdc: number;
  monthlyCapUsdc: number;
  allowYieldSweep: boolean;
  maxAutonomousSweepUsdc: number;
  excludeFromWaterfall: boolean;
  authorizedCategories: string[];
  liquidUsdc: string;
  investedUsyc: string;
  availableUsdc: string;
  fundingOptions?: any;
}

export interface OnboardingLiabilityDto {
  liabilityId: string;
  companyId?: string;
  accountId: string;
  vendorId: string;
  title: string;
  category: string;
  amountUsdc: number;
  dueDate: string | null;
  frequencyCron?: string | null;
  payoutAddress?: string | null;
  status: string;
  preferredPaymentRail: string;
  preferredSubMethod?: string | null;
  paymentRailConfig?: Record<string, any>;
  disbursalRules?: {
    historicalAverageInvoiceUsdc?: number;
    stealthPriceCreepTolerancePct?: number;
    autoPayThresholdUsdc?: number;
    preFlightLeadTimeHours?: number;
    requireThreeWayMatch?: boolean;
    autoFreezeOnPayeeChange?: boolean;
    earlyPayDiscountPct?: number;
  };
}

export interface OnboardingSessionResponse {
  companyId: string;
  session: {
    sessionId: string;
    currentStep: number;
    totalSteps: number;
    entryPath: string;
    completedSteps: number[];
    status: string;
    draftPayload: Record<string, any>;
  };
  profile: {
    companyName: string;
    businessType: string;
    taxId: string;
    jurisdiction: string;
    reportingCurrency: string;
    businessDescription: string;
    entryPath: string;
    activationStatus: string;
    approverWallet: string;
    connectedApps: string[];
  };
  orgPolicies: {
    monthlyOperatingBurnUsdc: number;
    minRunwayMonths: number;
    revenueVolatility: string;
    cashSafetyBufferMultiplier: number;
    maxYieldAllocationPct: number;
    minSweepThresholdUsdc: number;
    hysteresisBandUsdc: number;
    autoSweepEnabled: boolean;
    autoRecallEnabled: boolean;
  };
  accounts: OnboardingAccountDto[];
  liabilities: OnboardingLiabilityDto[];
  vendors: Array<{
    vendorId: string;
    name: string;
    verifiedPayoutAddress?: string | null;
    changeLock?: boolean;
  }>;
  circleConfigured: boolean;
  vaultConfig: {
    vaultAddress?: string | null;
    usycContractAddress?: string | null;
    disbursalVaultAddress?: string | null;
    vaultAllowlisted: boolean;
    vaultRegistered: boolean;
    chainId: number;
    chainName: string;
  };
}

export async function getOnboardingQuestions(
  scope?: "org" | "account" | "liability" | "all"
): Promise<ApiResponse<OnboardingQuestionsResponse>> {
  const qs = scope ? `?scope=${encodeURIComponent(scope)}` : "";
  return apiRequest<OnboardingQuestionsResponse>(`/api/onboarding/questions${qs}`, {
    method: "GET",
  });
}

export async function getOnboardingSession(): Promise<ApiResponse<OnboardingSessionResponse>> {
  return apiRequest<OnboardingSessionResponse>(`/api/onboarding/session`, {
    method: "GET",
  });
}

export async function saveOnboardingProfile(
  payload: Record<string, any>
): Promise<ApiResponse<any>> {
  return apiRequest<any>(`/api/onboarding/profile`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function createOnboardingAccount(
  payload: Record<string, any>
): Promise<ApiResponse<{ account: OnboardingAccountDto; fundingOptions: any }>> {
  return apiRequest<any>(`/api/onboarding/accounts`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function deleteOnboardingAccount(
  accountId: string
): Promise<ApiResponse<any>> {
  return apiRequest<any>(`/api/onboarding/accounts/${encodeURIComponent(accountId)}`, {
    method: "DELETE",
  });
}

export async function createOnboardingLiability(
  payload: Record<string, any>
): Promise<ApiResponse<{ liability: OnboardingLiabilityDto; vendor: any }>> {
  return apiRequest<any>(`/api/onboarding/liabilities`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function deleteOnboardingLiability(
  liabilityId: string
): Promise<ApiResponse<any>> {
  return apiRequest<any>(`/api/onboarding/liabilities/${encodeURIComponent(liabilityId)}`, {
    method: "DELETE",
  });
}

export async function saveOnboardingGovernance(
  payload: Record<string, any>
): Promise<ApiResponse<any>> {
  return apiRequest<any>(`/api/onboarding/governance`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function activateOnboarding(
  payload?: Record<string, any>
): Promise<ApiResponse<OnboardingCompleteResponse>> {
  return apiRequest<OnboardingCompleteResponse>(`/api/onboarding/activate`, {
    method: "POST",
    body: JSON.stringify(payload ?? {}),
  });
}

export async function getAccountFundingOptions(
  accountId: string
): Promise<ApiResponse<FundingOptionsResponse>> {
  return apiRequest<FundingOptionsResponse>(
    `/api/accounts/${encodeURIComponent(accountId)}/funding-options`,
    { method: "GET" }
  );
}

export async function proposePolicy(
  payload: ProposePolicyRequest
): Promise<ApiResponse<ProposePolicyResponse>> {
  return apiRequest<ProposePolicyResponse>(`/api/onboarding/propose-policy`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function completeOnboarding(
  payload: OnboardingCompleteRequest
): Promise<ApiResponse<OnboardingCompleteResponse>> {
  return apiRequest<OnboardingCompleteResponse>(`/api/onboarding/complete`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function getOnboardingStatus(): Promise<
  ApiResponse<OnboardingStatusResponse>
> {
  return apiRequest<OnboardingStatusResponse>(`/api/onboarding/status`, {
    method: "GET",
  });
}

export const treasuryPhase1Api = {
  getAccountDetail,
  updateAccountConfig,
  getYieldPositions,
  getYieldHistory,
  executeSweep,
  executeRecall,
  getFundingOptions,
  getAccountFundingOptions,
  getCctpQuote,
  requestFaucet,
  getTransfersHistory,
  executeInternalTransfer,
  estimateSwap,
  executeSwap,
  getOnboardingSession,
  saveOnboardingProfile,
  createOnboardingAccount,
  deleteOnboardingAccount,
  createOnboardingLiability,
  deleteOnboardingLiability,
  saveOnboardingGovernance,
  activateOnboarding,
  getOnboardingQuestions,
  proposePolicy,
  completeOnboarding,
  getOnboardingStatus,
};
