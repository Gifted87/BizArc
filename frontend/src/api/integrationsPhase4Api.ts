/**
 * BizArc Phase 4 Integrations API Client
 * Typed wrappers for the 14-Provider Connector Studio, ERP Sync & Checkpoints,
 * and Background Polling Scheduler endpoints.
 */

import { apiRequest, type ApiResponse } from "./httpClient";

export type ConnectorCategory =
  | "PAYMENT_INFRA"
  | "BANKING_FIAT"
  | "ERP"
  | "NOTIFICATIONS"
  | "ONCHAIN_COMPLIANCE";

export type ConnectorStatus = "CONNECTED" | "DISCONNECTED" | "ERROR";

export type ConnectorTestStatus = "PASS" | "FAIL";

export interface ConnectorFieldDef {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  placeholder?: string;
}

export interface ConnectorDto {
  providerId: string;
  name: string;
  description: string;
  category: ConnectorCategory;
  status: ConnectorStatus;
  fields: ConnectorFieldDef[];
  maskedConfig: Record<string, string>;
  connectedAt: string | null;
  lastTestedAt: string | null;
  lastTestStatus: ConnectorTestStatus | null;
  lastTestLatencyMs: number | null;
  lastTestMessage: string | null;
}

export interface ConnectorsListResponse {
  connectors: ConnectorDto[];
  connectedCount: number;
  totalCount: number;
}

export interface TestConnectorResponse {
  providerId: string;
  ok: boolean;
  latencyMs: number;
  message: string;
  testedAt: string;
  connector: ConnectorDto;
}

export interface DisconnectConnectorResponse {
  providerId: string;
  disconnected: true;
}

export type ErpProviderId =
  | "QUICKBOOKS"
  | "QUICKBOOKS_ONLINE"
  | "XERO"
  | "NETSUITE"
  | "ERPNEXT"
  | "ODOO";

export function normalizeErpProvider(provider: string): string {
  const upper = (provider || "").trim().toUpperCase();
  if (upper === "QUICKBOOKS_ONLINE" || upper === "QUICKBOOKS") {
    return "QUICKBOOKS";
  }
  return upper;
}

export interface OAuthConnectResponse {
  companyId: string;
  provider: string;
  state: string;
  expiresInSeconds: number;
  callbackUrl: string;
}

export interface OAuthCallbackRequest {
  provider: string;
  state: string;
  code: string;
  redirectUri?: string;
  scope?: string;
}

export interface OAuthCallbackResponse {
  companyId: string;
  provider: string;
  status: string;
  message?: string;
}

export type ErpSyncStatus = "SYNCED" | "SYNCING" | "FAILED";

export interface ErpSyncCheckpointDto {
  syncId: string;
  provider: string;
  entityType: string;
  status: ErpSyncStatus;
  lastSyncTimestamp: string;
  lastSyncedDocumentId: string | null;
  recordsSynced: number;
  errorMessage: string | null;
  checkpointData: Record<string, unknown>;
}

export interface ErpSyncSummaryDto {
  totalSynced: number;
  failedCount: number;
  lastSyncAt: string | null;
}

export interface ErpSyncOverviewResponse {
  checkpoints: ErpSyncCheckpointDto[];
  summary: ErpSyncSummaryDto;
}

export interface RunErpSyncRequest {
  provider: ErpProviderId;
  entityType?: string;
}

export interface RunErpSyncResponse {
  checkpoint: ErpSyncCheckpointDto;
  recordsProcessed: number;
  durationMs: number;
  message: string;
}

export type PollingJobStatus = "IDLE" | "RUNNING" | "FAILED" | "PAUSED";

export interface PollingJobDto {
  jobId: string;
  companyId: string;
  appType: string;
  pollingFrequencyCron: string;
  intervalSeconds: number;
  enabled: boolean;
  status: PollingJobStatus;
  lastPolledAt: string | null;
  nextPollAt: string;
  lastDiscoveredCount: number;
  lastError: string | null;
}

export interface PollingJobsOverviewResponse {
  jobs: PollingJobDto[];
  activeCount: number;
  failedCount: number;
}

export interface UpsertPollingJobRequest {
  jobId?: string;
  appType: string;
  pollingFrequencyCron?: string;
  intervalSeconds?: number;
  enabled?: boolean;
}

export interface RunPollingJobResponse {
  job: PollingJobDto;
  discoveredCount: number;
  durationMs: number;
  message: string;
}

export function listConnectors(): Promise<ApiResponse<ConnectorsListResponse>> {
  return apiRequest<ConnectorsListResponse>("/api/integrations/connectors", {
    method: "GET",
  });
}

export function saveConnectorConfig(
  providerId: string,
  config: Record<string, string>
): Promise<ApiResponse<ConnectorDto>> {
  return apiRequest<ConnectorDto>(
    `/api/integrations/connectors/${encodeURIComponent(providerId)}`,
    {
      method: "PUT",
      body: JSON.stringify({ config }),
    }
  );
}

export function testConnectorConnection(
  providerId: string,
  config?: Record<string, string>
): Promise<ApiResponse<TestConnectorResponse>> {
  return apiRequest<TestConnectorResponse>(
    `/api/integrations/connectors/${encodeURIComponent(providerId)}/test`,
    {
      method: "POST",
      body: JSON.stringify(config ? { config } : {}),
    }
  );
}

export function disconnectConnector(
  providerId: string
): Promise<ApiResponse<DisconnectConnectorResponse>> {
  return apiRequest<DisconnectConnectorResponse>(
    `/api/integrations/connectors/${encodeURIComponent(providerId)}`,
    {
      method: "DELETE",
    }
  );
}

export function getErpSyncOverview(): Promise<ApiResponse<ErpSyncOverviewResponse>> {
  return apiRequest<ErpSyncOverviewResponse>("/api/integrations/erp/sync", {
    method: "GET",
  });
}

export function runErpSync(
  payload: RunErpSyncRequest
): Promise<ApiResponse<RunErpSyncResponse>> {
  return apiRequest<RunErpSyncResponse>("/api/integrations/erp/sync/run", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function listPollingJobs(): Promise<ApiResponse<PollingJobsOverviewResponse>> {
  return apiRequest<PollingJobsOverviewResponse>("/api/integrations/polling", {
    method: "GET",
  });
}

export function upsertPollingJob(
  payload: UpsertPollingJobRequest
): Promise<ApiResponse<PollingJobDto>> {
  return apiRequest<PollingJobDto>("/api/integrations/polling", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function togglePollingJob(
  jobId: string,
  enabled?: boolean
): Promise<ApiResponse<PollingJobDto>> {
  return apiRequest<PollingJobDto>(
    `/api/integrations/polling/${encodeURIComponent(jobId)}/toggle`,
    {
      method: "POST",
      body: JSON.stringify(enabled !== undefined ? { enabled } : {}),
    }
  );
}

export async function startOAuthConnect(
  providerId: string
): Promise<ApiResponse<OAuthConnectResponse>> {
  const res = await apiRequest<OAuthConnectResponse>("/api/integrations/oauth/connect", {
    method: "POST",
    body: JSON.stringify({ provider: providerId }),
  });
  if (res.success && !res.data) {
    const raw = res as unknown as Partial<OAuthConnectResponse>;
    if (typeof raw.state === "string" && typeof raw.callbackUrl === "string") {
      return {
        ...res,
        data: {
          companyId: String(raw.companyId || ""),
          provider: String(raw.provider || providerId),
          state: raw.state,
          expiresInSeconds: Number(raw.expiresInSeconds ?? 600),
          callbackUrl: raw.callbackUrl,
        },
      };
    }
  }
  return res;
}

export async function completeOAuthCallback(
  payload: OAuthCallbackRequest
): Promise<ApiResponse<OAuthCallbackResponse>> {
  const res = await apiRequest<OAuthCallbackResponse>("/api/integrations/oauth/callback", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  if (res.success && !res.data) {
    const raw = res as unknown as Partial<OAuthCallbackResponse>;
    return {
      ...res,
      data: {
        companyId: String(raw.companyId || ""),
        provider: String(raw.provider || payload.provider),
        status: String(raw.status || "CONNECTED"),
        message: raw.message,
      },
    };
  }
  return res;
}

export function runPollingJobNow(
  jobId: string
): Promise<ApiResponse<RunPollingJobResponse>> {
  return apiRequest<RunPollingJobResponse>(
    `/api/integrations/polling/${encodeURIComponent(jobId)}/run`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}
