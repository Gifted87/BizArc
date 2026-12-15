/**
 * BizArc Phase 2 Payables, Bills, 48h Pre-Flight Radar, Invoice Intake,
 * Unified Payments, Fiat Payouts & Vendor Master (Rule 3) Typed API Client.
 */

import { apiRequest, type ApiResponse } from "./httpClient";

export interface RadarLiabilityItem {
  liabilityId: string;
  accountId: string;
  accountName?: string;
  vendorId: string;
  title: string;
  category?: string;
  amountUsdc: string | number;
  dueDate: string;
  status: string;
  preferredRail?: string;
  preferredPaymentRail?: string;
  hoursUntilDue: number;
  cashReady?: boolean;
  shortfallUsdc?: string | number;
}

export interface RadarAccountShortfall {
  accountId: string;
  accountName?: string;
  liquidCashUsdc: string;
  investedUsycUsdc: string;
  totalDueUsdc: string;
  shortfallUsdc: string;
  recommendedRecallUsdc: string;
  requiresRecall: boolean;
  canCoverFromUsyc: boolean;
  liabilitiesCount: number;
}

export interface PreflightRadarResponse {
  windowHours: number;
  upcomingLiabilities: RadarLiabilityItem[];
  accountShortfalls: RadarAccountShortfall[];
  totalDueUsdc: string;
  totalShortfallUsdc: string;
  totalRecommendedRecallUsdc: string;
}

export interface RecurringProposalItem {
  proposalId: string;
  actionType: "ADD" | "EDIT" | "REMOVE";
  liabilityId?: string;
  accountId: string;
  vendorId: string;
  proposedBy: string;
  status: "PENDING_HUMAN_APPROVAL" | "APPROVED" | "REJECTED";
  sprsRequestId?: string;
  details: {
    title: string;
    category?: string;
    amountUsdc: string;
    payoutAddress?: string;
    frequencyCron?: string;
    dueDateIso?: string;
    rationale?: string;
    confidence?: number;
  };
  createdAt?: string;
}

export interface PriceCreepAlert {
  alertId: string;
  liabilityId?: string;
  vendorId: string;
  vendorName: string;
  title: string;
  baselineAmountUsdc: string | number;
  currentAmountUsdc: string | number;
  deltaUsdc: string | number;
  deltaPct: number;
  detectedAt: string;
  severity: "WARNING" | "CRITICAL";
}

export interface PayVendorRequest {
  vendorId: string;
  primaryAccountId: string;
  amountUsdc: string;
  rail: string;
  subMethod?: string;
  invoiceRef?: string;
  poReference?: string;
  declaredReason: string;
  payoutAddress?: string;
  bankAccountId?: string;
  paymentEndpointUrl?: string;
  adminSignature?: string;
  typedData?: Record<string, any>;
  sprsRequestId?: string;
  clearanceCode?: string;
  dryRun?: boolean;
}

export interface PayVendorResponse {
  status: string;
  railUsed: string;
  txHash?: string;
  payoutId?: string;
  sprsRequestId?: string;
  clearanceCode?: string;
  routeType?: string;
  message?: string;
  journalSequenceId?: string;
  policyChecks?: Array<{
    code?: string;
    label?: string;
    name?: string;
    passed: boolean;
    detail?: string;
  }>;
}

export interface UnifiedPaymentItem {
  paymentId: string;
  source: "JOURNAL" | "FIAT_PAYOUT" | "DISBURSAL";
  accountId: string;
  vendorId?: string;
  vendorName?: string;
  amountUsdc: string;
  rail: string;
  subMethod?: string;
  fiatSubMethod?: string;
  paymentSubMethod?: string;
  status: string;
  txHash?: string;
  circlePayoutRef?: string;
  imadOmadTrace?: string;
  invoiceRef?: string;
  reference?: string;
  estimatedArrival?: string;
  createdAt: string;
  settledAt?: string;
}

export interface FiatPayoutItem {
  payoutId: string;
  accountId: string;
  vendorId: string;
  amountUsdc: string;
  feeUsdc: string;
  status: "INITIATED" | "PROCESSING" | "SETTLED" | "FAILED" | "ESCALATED";
  beneficiaryBankId?: string | null;
  circlePayoutRef?: string | null;
  burnTxHash?: string | null;
  sprsRequestId?: string | null;
  invoiceRef?: string | null;
  reference?: string | null;
  estimatedArrival?: string | null;
  subMethod?: string;
  fiatSubMethod?: string;
  paymentSubMethod?: string;
  cardPayoutRef?: string | null;
  imadOmadTrace?: string | null;
  createdAt: string;
  settledAt?: string | null;
}

export interface VendorBankItem {
  bankAccountId: string;
  vendorId: string;
  accountHolderName: string;
  ibanAccountNumber: string;
  routingSwift: string;
  bankName?: string;
  bankCountry: string;
  isVerified: boolean;
  verifiedByAdmin: string;
  paymentSubMethod?: string;
  cardLast4?: string | null;
  cardToken?: string | null;
  cardNetwork?: string | null;
  createdAt?: string;
}

export interface VendorDetailResponse {
  vendor: {
    vendorId: string;
    companyId?: string;
    name: string;
    verifiedPayoutAddress?: string | null;
    verifiedByAdmin: string;
    lastVerifiedAt?: string;
    changeLock: boolean;
    payoutRail?: string;
    paymentEndpointUrl?: string | null;
    authorizedCategory?: string;
    taxId?: string | null;
    allowlistedOnVault: boolean;
  };
  banks: VendorBankItem[];
  cards: VendorBankItem[];
  recentLiabilities: any[];
  recentPayments: UnifiedPaymentItem[];
}

export function getPreflightRadar(
  hours = 48
): Promise<ApiResponse<PreflightRadarResponse>> {
  const query = `?hours=${encodeURIComponent(String(hours))}`;
  return apiRequest<PreflightRadarResponse>(`/api/payables/radar${query}`, {
    method: "GET",
  });
}

export function triggerLiabilityDiscovery(payload?: {
  source?: string;
  accountId?: string;
}): Promise<
  ApiResponse<{
    discoveredCount: number;
    proposals: RecurringProposalItem[];
    message?: string;
  }>
> {
  return apiRequest("/api/liabilities/discover", {
    method: "POST",
    body: JSON.stringify(payload ?? {}),
  });
}

export function getRecurringProposals(): Promise<
  ApiResponse<RecurringProposalItem[] | { proposals: RecurringProposalItem[] }>
> {
  return apiRequest("/api/liability-proposals", {
    method: "GET",
  });
}

export function approveProposal(
  proposalId: string,
  instruction?: string
): Promise<ApiResponse<{ proposal: RecurringProposalItem }>> {
  return apiRequest(
    `/api/liabilities/proposals/${encodeURIComponent(proposalId)}/approve`,
    {
      method: "POST",
      body: JSON.stringify(instruction ? { instruction } : {}),
    }
  );
}

export function rejectProposal(
  proposalId: string,
  instruction?: string
): Promise<ApiResponse<{ proposal: RecurringProposalItem }>> {
  return apiRequest(
    `/api/liabilities/proposals/${encodeURIComponent(proposalId)}/reject`,
    {
      method: "POST",
      body: JSON.stringify(instruction ? { instruction } : {}),
    }
  );
}

export function getPriceCreepAlerts(): Promise<
  ApiResponse<{ alerts: PriceCreepAlert[] }>
> {
  return apiRequest("/api/liabilities/price-creep", {
    method: "GET",
  });
}

export function submitInboundInvoice(payload: {
  vendorId?: string;
  vendorName?: string;
  accountId: string;
  title: string;
  amountUsdc: string;
  dueDate: string;
  invoiceRef?: string;
  poReference?: string;
  rawText?: string;
  preferredRail?: string;
  preferredPaymentRail?: string;
}): Promise<ApiResponse<any>> {
  return apiRequest("/api/liabilities", {
    method: "POST",
    body: JSON.stringify({
      ...payload,
      preferredPaymentRail: payload.preferredPaymentRail ?? payload.preferredRail,
      preferredRail: payload.preferredRail ?? payload.preferredPaymentRail,
    }),
  });
}

export function getBillDetail(liabilityId: string): Promise<ApiResponse<any>> {
  return apiRequest(`/api/liabilities/${encodeURIComponent(liabilityId)}`, {
    method: "GET",
  });
}

export function triggerDueLiability(
  liabilityId: string
): Promise<ApiResponse<any>> {
  return apiRequest("/api/disbursal/trigger-due", {
    method: "POST",
    body: JSON.stringify({ liabilityId }),
  });
}

export function payVendor(
  payload: PayVendorRequest
): Promise<ApiResponse<PayVendorResponse>> {
  return apiRequest<PayVendorResponse>("/api/payables/pay", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function getPayments(params?: {
  rail?: string;
  accountId?: string;
  vendorId?: string;
  status?: string;
}): Promise<ApiResponse<{ payments: UnifiedPaymentItem[] }>> {
  const qs = new URLSearchParams();
  if (params?.rail) qs.set("rail", params.rail);
  if (params?.accountId) qs.set("accountId", params.accountId);
  if (params?.vendorId) qs.set("vendorId", params.vendorId);
  if (params?.status) qs.set("status", params.status);
  const query = qs.toString();
  return apiRequest(`/api/payments${query ? `?${query}` : ""}`, {
    method: "GET",
  });
}

export function getFiatPayouts(): Promise<
  ApiResponse<{ payouts: FiatPayoutItem[] }>
> {
  return apiRequest("/api/fiat-payouts", {
    method: "GET",
  });
}

export function getVendors(): Promise<ApiResponse<{ vendors: any[] }>> {
  return apiRequest("/api/vendors", {
    method: "GET",
  });
}

export function createVendor(payload: {
  vendorId?: string;
  name: string;
  verifiedPayoutAddress?: string;
  payoutRail?: string;
  authorizedCategory?: string;
  paymentEndpointUrl?: string;
  taxId?: string;
}): Promise<ApiResponse<any>> {
  return apiRequest("/api/vendors", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function getVendorDetail(
  vendorId: string
): Promise<ApiResponse<VendorDetailResponse>> {
  return apiRequest<VendorDetailResponse>(
    `/api/vendors/${encodeURIComponent(vendorId)}`,
    {
      method: "GET",
    }
  );
}

export function addVendorBank(
  vendorId: string,
  payload: {
    accountHolderName: string;
    ibanAccountNumber: string;
    routingSwift: string;
    bankName?: string;
    bankCountry?: string;
    paymentSubMethod: "FEDWIRE" | "ACH" | "SEPA" | "SWIFT";
  }
): Promise<ApiResponse<{ bank: VendorBankItem }>> {
  return apiRequest(
    `/api/vendors/${encodeURIComponent(vendorId)}/banks`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

export function deleteVendorBank(
  vendorId: string,
  bankId: string
): Promise<ApiResponse<{ deleted: boolean }>> {
  return apiRequest(
    `/api/vendors/${encodeURIComponent(vendorId)}/banks/${encodeURIComponent(bankId)}`,
    {
      method: "DELETE",
    }
  );
}

export function addVendorCard(
  vendorId: string,
  payload: {
    accountHolderName: string;
    cardLast4: string;
    cardNetwork: string;
    cardToken?: string;
  }
): Promise<ApiResponse<{ card: VendorBankItem }>> {
  return apiRequest(
    `/api/vendors/${encodeURIComponent(vendorId)}/cards`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

export function setVendorAllowlist(
  vendorId: string,
  allowlisted: boolean
): Promise<ApiResponse<{ vendorId: string; allowlisted: boolean; txHash?: string }>> {
  return apiRequest(
    `/api/vendors/${encodeURIComponent(vendorId)}/allowlist`,
    {
      method: "POST",
      body: JSON.stringify({ allowlisted }),
    }
  );
}

export function unlockVendorRule3(
  vendorId: string,
  payload: {
    reason: string;
    newPayoutAddress?: string;
    adminSignature?: string;
    sprsRequestId?: string;
  }
): Promise<
  ApiResponse<{
    status: string;
    sprsRequestId?: string;
    message: string;
    changeLock?: boolean;
  }>
> {
  return apiRequest(
    `/api/vendors/${encodeURIComponent(vendorId)}/unlock-rule3`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}
