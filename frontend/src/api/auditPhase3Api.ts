/**
 * BizArc Phase 3 Audit API Client
 * Typed client for Master Hash-Chained Journal, SHA-256 Chain Verification,
 * CSV Export, Immutable Audit Trail, and Arc Testnet Transaction Witness.
 */

import {
  apiRequest,
  getAuthToken,
  getActiveCompanyId,
  type ApiResponse,
} from "./httpClient";

export interface JournalEntryItem {
  sequence_id: string;
  company_id: string;
  timestamp: string;
  account_id: string;
  action_type: string;
  debit_account: string;
  credit_account: string;
  amount_usdc: string;
  document_ref: string;
  previous_hash: string;
  current_hash: string;
}

export interface AuditJournalResponse {
  entries: JournalEntryItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface BrokenJournalLink {
  sequenceId: string | number;
  expectedHash: string;
  actualHash: string;
  reason: string;
}

export interface JournalVerifyResponse {
  isValid: boolean;
  verifiedCount: number;
  totalCount: number;
  brokenLinks: BrokenJournalLink[];
  headHash: string | null;
  verifiedAt: string;
}

export interface AuditTrailEvent {
  log_id: string;
  account_id: string;
  company_id: string;
  timestamp: string;
  action_type: string;
  amount_usdc: string;
  is_autonomous: boolean;
  permission_request_id: string | null;
  tx_hash: string | null;
  counterparty_address: string | null;
  reason: string;
  pre_state_snapshot: Record<string, unknown>;
  post_state_snapshot: Record<string, unknown>;
  actor_agent: string;
}

export interface AuditTrailResponse {
  events: AuditTrailEvent[];
  total: number;
  limit: number;
  offset: number;
}

export interface TxWitnessRpcInfo {
  reachable: boolean;
  found: boolean;
  status: string;
  blockNumber: string | number | null;
  blockHash: string | null;
  from: string | null;
  to: string | null;
  valueWei: string | null;
  gasUsed: string | null;
  logsCount: number | null;
  error: string | null;
}

export interface TxWitnessDbInfo {
  matched: boolean;
  journalMatches: JournalEntryItem[];
  auditLogMatches: AuditTrailEvent[];
}

export type WitnessStatus =
  | "VERIFIED"
  | "ONCHAIN_ONLY"
  | "DB_ONLY"
  | "NOT_FOUND"
  | "RPC_UNAVAILABLE";

export interface TxWitnessResult {
  txHash: string;
  network: string;
  chainId: number;
  explorerUrl: string;
  rpc: TxWitnessRpcInfo;
  dbWitness: TxWitnessDbInfo;
  witnessStatus: WitnessStatus;
  checkedAt: string;
}

function safeJsonRecord(val: unknown): Record<string, unknown> {
  if (!val) return {};
  if (typeof val === "string") {
    try {
      const parsed = JSON.parse(val);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  if (typeof val === "object" && !Array.isArray(val)) {
    return val as Record<string, unknown>;
  }
  return {};
}

function normalizeJournalEntry(raw: any): JournalEntryItem {
  return {
    sequence_id: String(raw?.sequence_id ?? raw?.sequenceId ?? ""),
    company_id: String(raw?.company_id ?? raw?.companyId ?? ""),
    timestamp: String(raw?.timestamp ?? raw?.createdAt ?? raw?.created_at ?? ""),
    account_id: String(raw?.account_id ?? raw?.accountId ?? ""),
    action_type: String(raw?.action_type ?? raw?.actionType ?? ""),
    debit_account: String(raw?.debit_account ?? raw?.debitAccount ?? ""),
    credit_account: String(raw?.credit_account ?? raw?.creditAccount ?? ""),
    amount_usdc: String(raw?.amount_usdc ?? raw?.amountUsdc ?? "0"),
    document_ref: String(raw?.document_ref ?? raw?.documentRef ?? ""),
    previous_hash: String(raw?.previous_hash ?? raw?.previousHash ?? ""),
    current_hash: String(raw?.current_hash ?? raw?.currentHash ?? ""),
  };
}

function normalizeAuditEvent(raw: any): AuditTrailEvent {
  return {
    log_id: String(raw?.log_id ?? raw?.logId ?? raw?.id ?? ""),
    account_id: String(raw?.account_id ?? raw?.accountId ?? ""),
    company_id: String(raw?.company_id ?? raw?.companyId ?? ""),
    timestamp: String(raw?.timestamp ?? raw?.createdAt ?? raw?.created_at ?? ""),
    action_type: String(raw?.action_type ?? raw?.actionType ?? ""),
    amount_usdc: String(raw?.amount_usdc ?? raw?.amountUsdc ?? "0"),
    is_autonomous: Boolean(raw?.is_autonomous ?? raw?.isAutonomous ?? false),
    permission_request_id:
      raw?.permission_request_id ?? raw?.permissionRequestId ?? null,
    tx_hash: raw?.tx_hash ?? raw?.txHash ?? null,
    counterparty_address:
      raw?.counterparty_address ?? raw?.counterpartyAddress ?? null,
    reason: String(raw?.reason ?? ""),
    pre_state_snapshot: safeJsonRecord(
      raw?.pre_state_snapshot ?? raw?.preStateSnapshot
    ),
    post_state_snapshot: safeJsonRecord(
      raw?.post_state_snapshot ?? raw?.postStateSnapshot
    ),
    actor_agent: String(raw?.actor_agent ?? raw?.actorAgent ?? raw?.actor ?? ""),
  };
}

function buildQuery(params: Record<string, string | number | undefined | null>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v).trim() !== "") {
      qs.set(k, String(v).trim());
    }
  }
  const str = qs.toString();
  return str ? `?${str}` : "";
}

export async function getAuditJournal(params?: {
  limit?: number;
  offset?: number;
  accountId?: string;
  actionType?: string;
  search?: string;
}): Promise<ApiResponse<AuditJournalResponse>> {
  const query = buildQuery({
    limit: params?.limit,
    offset: params?.offset,
    accountId: params?.accountId,
    actionType: params?.actionType,
    search: params?.search,
  });

  const res = await apiRequest<any>(`/api/audit/journal${query}`, {
    method: "GET",
  });

  if (!res.success) {
    return { success: false, error: res.error || "Failed to load journal entries" };
  }

  const payload = res.data ?? res;
  const rawEntries = Array.isArray(payload?.entries) ? payload.entries : [];
  return {
    success: true,
    data: {
      entries: rawEntries.map(normalizeJournalEntry),
      total: Number(payload?.total ?? rawEntries.length),
      limit: Number(payload?.limit ?? params?.limit ?? 25),
      offset: Number(payload?.offset ?? params?.offset ?? 0),
    },
  };
}

export async function verifyAuditJournal(): Promise<ApiResponse<JournalVerifyResponse>> {
  const res = await apiRequest<any>("/api/audit/journal/verify", {
    method: "POST",
  });

  if (!res.success) {
    return { success: false, error: res.error || "Failed to verify journal hash chain" };
  }

  const payload = res.data ?? res;
  const rawBroken = Array.isArray(payload?.brokenLinks) ? payload.brokenLinks : [];
  return {
    success: true,
    data: {
      isValid: Boolean(payload?.isValid),
      verifiedCount: Number(payload?.verifiedCount ?? 0),
      totalCount: Number(payload?.totalCount ?? 0),
      brokenLinks: rawBroken.map((b: any) => ({
        sequenceId: b?.sequenceId ?? b?.sequence_id ?? "?",
        expectedHash: String(b?.expectedHash ?? b?.expected_hash ?? ""),
        actualHash: String(b?.actualHash ?? b?.actual_hash ?? ""),
        reason: String(b?.reason ?? "Hash mismatch"),
      })),
      headHash: payload?.headHash ?? payload?.head_hash ?? null,
      verifiedAt: String(payload?.verifiedAt ?? new Date().toISOString()),
    },
  };
}

export async function exportAuditJournalCsv(params?: {
  accountId?: string;
  actionType?: string;
  search?: string;
}): Promise<{ success: boolean; error?: string }> {
  const companyId = getActiveCompanyId();
  const query = buildQuery({
    accountId: params?.accountId,
    actionType: params?.actionType,
    search: params?.search,
    companyId: companyId ?? undefined,
  });

  const headers: Record<string, string> = {};
  const token = getAuthToken();
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  try {
    const res = await fetch(`/api/audit/journal/export${query}`, {
      method: "GET",
      headers,
    });

    if (!res.ok) {
      let msg = `CSV export failed with status ${res.status}`;
      try {
        const text = await res.text();
        if (text) {
          const parsed = JSON.parse(text);
          if (parsed?.error) msg = String(parsed.error);
          else if (parsed?.message) msg = String(parsed.message);
        }
      } catch {
        // Ignore parse error on error body
      }
      return { success: false, error: msg };
    }

    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    try {
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = "bizarc-journal.csv";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } finally {
      URL.revokeObjectURL(objectUrl);
    }

    return { success: true };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || "Network error during CSV export",
    };
  }
}

export async function getAuditTrail(params?: {
  limit?: number;
  offset?: number;
  accountId?: string;
  actionType?: string;
  actor?: string;
  autonomous?: "true" | "false" | "";
}): Promise<ApiResponse<AuditTrailResponse>> {
  const query = buildQuery({
    limit: params?.limit,
    offset: params?.offset,
    accountId: params?.accountId,
    actionType: params?.actionType,
    actor: params?.actor,
    autonomous: params?.autonomous,
  });

  const res = await apiRequest<any>(`/api/audit/trail${query}`, {
    method: "GET",
  });

  if (!res.success) {
    return { success: false, error: res.error || "Failed to load audit trail" };
  }

  const payload = res.data ?? res;
  const rawEvents = Array.isArray(payload?.events) ? payload.events : [];
  return {
    success: true,
    data: {
      events: rawEvents.map(normalizeAuditEvent),
      total: Number(payload?.total ?? rawEvents.length),
      limit: Number(payload?.limit ?? params?.limit ?? 25),
      offset: Number(payload?.offset ?? params?.offset ?? 0),
    },
  };
}

export async function verifyTransactionWitness(
  txHash: string
): Promise<ApiResponse<TxWitnessResult>> {
  const res = await apiRequest<any>("/api/audit/verify-tx", {
    method: "POST",
    body: JSON.stringify({ txHash: txHash.trim() }),
  });

  if (!res.success) {
    return {
      success: false,
      error: res.error || "Failed to verify transaction witness",
    };
  }

  const payload = res.data ?? res;
  const rawRpc = payload?.rpc ?? {};
  const rawDb = payload?.dbWitness ?? {};

  return {
    success: true,
    data: {
      txHash: String(payload?.txHash ?? txHash.trim()),
      network: String(payload?.network ?? "Arc Testnet"),
      chainId: Number(payload?.chainId ?? 5042002),
      explorerUrl: String(
        payload?.explorerUrl ??
          `https://testnet.arcscan.app/tx/${encodeURIComponent(txHash.trim())}`
      ),
      rpc: {
        reachable: Boolean(rawRpc?.reachable),
        found: Boolean(rawRpc?.found),
        status: String(rawRpc?.status ?? "UNKNOWN"),
        blockNumber: rawRpc?.blockNumber ?? null,
        blockHash: rawRpc?.blockHash ?? null,
        from: rawRpc?.from ?? null,
        to: rawRpc?.to ?? null,
        valueWei: rawRpc?.valueWei ?? null,
        gasUsed: rawRpc?.gasUsed ?? null,
        logsCount:
          rawRpc?.logsCount !== undefined && rawRpc?.logsCount !== null
            ? Number(rawRpc.logsCount)
            : null,
        error: rawRpc?.error ?? null,
      },
      dbWitness: {
        matched: Boolean(rawDb?.matched),
        journalMatches: Array.isArray(rawDb?.journalMatches)
          ? rawDb.journalMatches.map(normalizeJournalEntry)
          : [],
        auditLogMatches: Array.isArray(rawDb?.auditLogMatches)
          ? rawDb.auditLogMatches.map(normalizeAuditEvent)
          : [],
      },
      witnessStatus: (payload?.witnessStatus ?? "NOT_FOUND") as WitnessStatus,
      checkedAt: String(payload?.checkedAt ?? new Date().toISOString()),
    },
  };
}
