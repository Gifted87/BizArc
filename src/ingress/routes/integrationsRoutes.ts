import type { DomainRouter, RouteContext } from "./types.js";
import { DbClient } from "../../database/dbClient.js";
import { TenantOAuthRepo, type TenantOAuthRecord } from "../../database/repos/tenantOAuthRepo.js";
import { PollingJobsRepo, type PollingJobRecord } from "../../database/repos/pollingJobsRepo.js";
import { encryptSecret, decryptSecret } from "../../security/secretCipher.js";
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
const ALLOWED_DELETE_ROLES = new Set(["OWNER", "ADMIN", "MASTER_ADMIN"]);
const BLOCKED_ROLES = new Set(["VIEWER", "AUDITOR", "AUDITOR_VIEWER"]);

const VALID_ERP_PROVIDERS = new Set([
  "QUICKBOOKS",
  "QUICKBOOKS_ONLINE",
  "XERO",
  "NETSUITE",
  "ERPNEXT",
  "ODOO",
]);

const PROVIDER_ALIASES: Record<string, string> = {
  STRIPE_TREASURY: "STRIPE",
  WISE_BUSINESS: "WISE",
  QUICKBOOKS_ONLINE: "QUICKBOOKS",
  USYC_HASHNOTE: "USYC",
};

const LEGACY_ALIASES_BY_CANONICAL: Record<string, string[]> = {
  STRIPE: ["STRIPE_TREASURY"],
  WISE: ["WISE_BUSINESS"],
  QUICKBOOKS: ["QUICKBOOKS_ONLINE"],
  USYC: ["USYC_HASHNOTE"],
};

function resolveProviderId(raw: string): string {
  const upper = raw.trim().toUpperCase();
  return PROVIDER_ALIASES[upper] ?? upper;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ConnectorCategory =
  | "PAYMENT_INFRA"
  | "BANKING_FIAT"
  | "ERP"
  | "NOTIFICATIONS"
  | "ONCHAIN_COMPLIANCE";

export interface ConnectorFieldSpec {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  placeholder?: string;
}

export interface ConnectorCatalogEntry {
  providerId: string;
  name: string;
  description: string;
  category: ConnectorCategory;
  fields: ConnectorFieldSpec[];
}

export interface ConnectorDto {
  providerId: string;
  name: string;
  description: string;
  category: ConnectorCategory;
  fields: ConnectorFieldSpec[];
  status: "CONNECTED" | "DISCONNECTED" | "ERROR";
  maskedConfig: Record<string, string>;
  connectedAt: string | null;
  lastTestedAt: string | null;
  lastTestStatus: "PASS" | "FAIL" | null;
  lastTestLatencyMs: number | null;
  lastTestMessage: string | null;
}

export interface ErpSyncCheckpointDto {
  syncId: string;
  provider: string;
  systemType: string;
  entityType: string;
  status: string;
  lastSyncTimestamp: string;
  lastSyncedDocumentId: string | null;
  recordsProcessed: number;
  recordsSynced: number;
  errorMessage: string | null;
  checkpointData: Record<string, unknown>;
  txHash: string | null;
  invoiceId: string | null;
  updatedAt: string;
}

export interface PollingJobDto {
  jobId: string;
  companyId: string;
  appType: string;
  pollingFrequencyCron: string;
  intervalSeconds: number;
  status: string;
  enabled: boolean;
  lastPolledAt: string | null;
  nextPollAt: string | null;
  lastDiscoveredCount: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

interface StoredConnectorMetadata {
  publicConfig?: Record<string, string>;
  maskedSecrets?: Record<string, string>;
  configuredSecretKeys?: string[];
  connectedAt?: string | null;
  lastTestedAt?: string | null;
  lastTestStatus?: "PASS" | "FAIL" | null;
  lastTestLatencyMs?: number | null;
  lastTestMessage?: string | null;
}

const CONNECTOR_CATALOG: ConnectorCatalogEntry[] = [
  {
    providerId: "CIRCLE_WALLETS",
    name: "Circle Programmable Wallets",
    description: "Developer-controlled MPC treasury wallets and custody on Arc L1.",
    category: "PAYMENT_INFRA",
    fields: [
      { key: "apiKey", label: "API Key", secret: true, required: true, placeholder: "TEST_API_KEY:..." },
      { key: "entitySecret", label: "Entity Secret", secret: true, required: true, placeholder: "64-hex entity secret" },
      { key: "walletSetId", label: "Wallet Set ID", secret: false, required: true, placeholder: "ws_..." },
    ],
  },
  {
    providerId: "CIRCLE_CCTP",
    name: "Circle CCTP v2 Bridge",
    description: "Cross-Chain Transfer Protocol for native USDC burn-and-mint attestation.",
    category: "PAYMENT_INFRA",
    fields: [
      { key: "apiKey", label: "API Key", secret: true, required: true, placeholder: "Circle Iris API key" },
      { key: "irisApiBaseUrl", label: "Iris API Base URL", secret: false, required: true, placeholder: "https://iris-api-sandbox.circle.com" },
      { key: "sourceDomain", label: "Default Source Domain", secret: false, required: false, placeholder: "0 (Ethereum)" },
    ],
  },
  {
    providerId: "STRIPE",
    name: "Stripe Treasury & Payments",
    description: "US financial accounts, ACH, Instant RTP, and commercial wire rails.",
    category: "BANKING_FIAT",
    fields: [
      { key: "secretKey", label: "Secret Key", secret: true, required: true, placeholder: "sk_live_... or sk_test_..." },
      { key: "financialAccountId", label: "Financial Account ID", secret: false, required: true, placeholder: "fa_..." },
      { key: "webhookSecret", label: "Webhook Signing Secret", secret: true, required: false, placeholder: "whsec_..." },
    ],
  },
  {
    providerId: "PLAID",
    name: "Plaid Bank Verification",
    description: "Real-time bank account verification, routing validation, and balance telemetry.",
    category: "BANKING_FIAT",
    fields: [
      { key: "clientId", label: "Client ID", secret: false, required: true, placeholder: "Plaid client_id" },
      { key: "secret", label: "Secret", secret: true, required: true, placeholder: "Plaid secret" },
      { key: "environment", label: "Environment", secret: false, required: true, placeholder: "sandbox | development | production" },
    ],
  },
  {
    providerId: "WISE",
    name: "Wise Business",
    description: "Cross-border FX, UK Faster Payments, and SEPA commercial payouts.",
    category: "BANKING_FIAT",
    fields: [
      { key: "apiToken", label: "API Token", secret: true, required: true, placeholder: "Wise API token" },
      { key: "profileId", label: "Business Profile ID", secret: false, required: true, placeholder: "12345678" },
      { key: "webhookSecret", label: "Webhook Secret", secret: true, required: false, placeholder: "Wise webhook secret" },
    ],
  },
  {
    providerId: "QUICKBOOKS",
    name: "QuickBooks Online",
    description: "Bi-directional AP invoices, bills, vendor masters, and general ledger journal sync.",
    category: "ERP",
    fields: [
      { key: "clientId", label: "OAuth Client ID", secret: false, required: true, placeholder: "Intuit Client ID" },
      { key: "clientSecret", label: "OAuth Client Secret", secret: true, required: true, placeholder: "Intuit Client Secret" },
      { key: "realmId", label: "Company Realm ID", secret: false, required: true, placeholder: "934145..." },
      { key: "refreshToken", label: "OAuth Refresh Token", secret: true, required: false, placeholder: "AB11..." },
      { key: "webhookUrl", label: "ERP Sync Webhook URL", secret: false, required: false, placeholder: "https://erp-bridge.company.com/quickbooks" },
    ],
  },
  {
    providerId: "XERO",
    name: "Xero Accounting",
    description: "Automated invoice ingestion, payment reconciliation, and chart-of-accounts sync.",
    category: "ERP",
    fields: [
      { key: "clientId", label: "OAuth Client ID", secret: false, required: true, placeholder: "Xero Client ID" },
      { key: "clientSecret", label: "OAuth Client Secret", secret: true, required: true, placeholder: "Xero Client Secret" },
      { key: "tenantId", label: "Xero Tenant ID", secret: false, required: true, placeholder: "UUID tenant ID" },
      { key: "refreshToken", label: "OAuth Refresh Token", secret: true, required: false, placeholder: "Xero refresh token" },
      { key: "webhookUrl", label: "ERP Sync Webhook URL", secret: false, required: false, placeholder: "https://erp-bridge.company.com/xero" },
    ],
  },
  {
    providerId: "ODOO",
    name: "Odoo Enterprise ERP",
    description: "JSON-RPC integration for Odoo vendor bills, purchase orders, and journal reconciliation.",
    category: "ERP",
    fields: [
      { key: "baseUrl", label: "Odoo Base URL", secret: false, required: true, placeholder: "https://odoo.company.com" },
      { key: "database", label: "Database Name", secret: false, required: true, placeholder: "company_prod" },
      { key: "username", label: "Username / Email", secret: false, required: true, placeholder: "treasury@company.com" },
      { key: "apiKey", label: "API Key / Password", secret: true, required: true, placeholder: "Odoo API key" },
    ],
  },
  {
    providerId: "ERPNEXT",
    name: "ERPNext (Frappe)",
    description: "Frappe REST API integration for Purchase Orders, GRNs, Purchase Invoices, and Payment Entries.",
    category: "ERP",
    fields: [
      { key: "baseUrl", label: "ERPNext Base URL", secret: false, required: true, placeholder: "https://erpnext.company.com" },
      { key: "apiKey", label: "API Key", secret: true, required: true, placeholder: "Frappe API key" },
      { key: "apiSecret", label: "API Secret", secret: true, required: true, placeholder: "Frappe API secret" },
    ],
  },
  {
    providerId: "NETSUITE",
    name: "Oracle NetSuite",
    description: "Enterprise ERP SuiteTalk REST integration for POs, vendor bills, and GL postings.",
    category: "ERP",
    fields: [
      { key: "accountId", label: "Account ID", secret: false, required: true, placeholder: "1234567_SB1" },
      { key: "consumerKey", label: "Consumer Key", secret: false, required: true, placeholder: "NetSuite consumer key" },
      { key: "consumerSecret", label: "Consumer Secret", secret: true, required: true, placeholder: "NetSuite consumer secret" },
      { key: "tokenId", label: "Token ID", secret: false, required: true, placeholder: "NetSuite token ID" },
      { key: "tokenSecret", label: "Token Secret", secret: true, required: true, placeholder: "NetSuite token secret" },
      { key: "baseUrl", label: "SuiteTalk Base URL", secret: false, required: false, placeholder: "https://1234567.suitetalk.api.netsuite.com" },
    ],
  },
  {
    providerId: "GOOGLE_WORKSPACE",
    name: "Google Workspace",
    description: "Automated AP inbox invoice discovery, Drive document extraction, and directory sync.",
    category: "ERP",
    fields: [
      { key: "clientId", label: "OAuth Client ID", secret: false, required: true, placeholder: "Google OAuth Client ID" },
      { key: "clientSecret", label: "OAuth Client Secret", secret: true, required: true, placeholder: "Google OAuth Client Secret" },
      { key: "refreshToken", label: "Refresh Token", secret: true, required: false, placeholder: "Google OAuth refresh token" },
      { key: "domain", label: "Workspace Domain", secret: false, required: false, placeholder: "company.com" },
    ],
  },
  {
    providerId: "MICROSOFT_365",
    name: "Microsoft 365",
    description: "Outlook / Exchange AP mailbox ingestion and SharePoint document verification via Graph API.",
    category: "ERP",
    fields: [
      { key: "tenantId", label: "Azure AD Tenant ID", secret: false, required: true, placeholder: "UUID tenant ID" },
      { key: "clientId", label: "Application Client ID", secret: false, required: true, placeholder: "Azure App Client ID" },
      { key: "clientSecret", label: "Client Secret", secret: true, required: true, placeholder: "Azure App Client Secret" },
      { key: "mailbox", label: "AP Mailbox", secret: false, required: false, placeholder: "ap@company.com" },
    ],
  },
  {
    providerId: "AWS",
    name: "Amazon Web Services (AWS)",
    description: "Cloud billing ingestion, KMS signing telemetry, and S3 audit archive synchronization.",
    category: "NOTIFICATIONS",
    fields: [
      { key: "accessKeyId", label: "Access Key ID", secret: false, required: true, placeholder: "AKIA..." },
      { key: "secretAccessKey", label: "Secret Access Key", secret: true, required: true, placeholder: "AWS secret access key" },
      { key: "region", label: "AWS Region", secret: false, required: true, placeholder: "us-east-1" },
      { key: "accountId", label: "AWS Account ID", secret: false, required: false, placeholder: "123456789012" },
    ],
  },
  {
    providerId: "DATADOG",
    name: "Datadog Observability",
    description: "Real-time treasury telemetry, anomaly metrics, and agent execution traces.",
    category: "NOTIFICATIONS",
    fields: [
      { key: "apiKey", label: "Datadog API Key", secret: true, required: true, placeholder: "Datadog API key" },
      { key: "appKey", label: "Datadog Application Key", secret: true, required: false, placeholder: "Datadog App key" },
      { key: "site", label: "Datadog Site", secret: false, required: false, placeholder: "datadoghq.com" },
      { key: "baseUrl", label: "API Base URL", secret: false, required: false, placeholder: "https://api.datadoghq.com" },
    ],
  },
  {
    providerId: "TWILIO",
    name: "Twilio SMS & Voice Alerts",
    description: "Urgent CFO escalation SMS notifications, circuit breaker alerts, and 2FA dispatch.",
    category: "NOTIFICATIONS",
    fields: [
      { key: "accountSid", label: "Account SID", secret: false, required: true, placeholder: "AC..." },
      { key: "authToken", label: "Auth Token", secret: true, required: true, placeholder: "Twilio auth token" },
      { key: "fromNumber", label: "Sender Phone Number", secret: false, required: true, placeholder: "+15551234567" },
    ],
  },
  {
    providerId: "SLACK",
    name: "Slack Alerts & Approvals",
    description: "Real-time SPRS escalation alerts, policy breach warnings, and disbursal notifications.",
    category: "NOTIFICATIONS",
    fields: [
      { key: "webhookUrl", label: "Incoming Webhook URL", secret: true, required: true, placeholder: "https://hooks.slack.com/services/..." },
      { key: "botToken", label: "Bot OAuth Token", secret: true, required: false, placeholder: "xoxb-..." },
      { key: "channelId", label: "Default Channel ID", secret: false, required: false, placeholder: "C01234567" },
    ],
  },
  {
    providerId: "MCP",
    name: "Model Context Protocol (MCP)",
    description: "External MCP tool server bridge for autonomous treasury agent extensions.",
    category: "NOTIFICATIONS",
    fields: [
      { key: "serverUrl", label: "MCP Server URL", secret: false, required: true, placeholder: "https://mcp.company.com/sse" },
      { key: "apiKey", label: "Bearer / API Key", secret: true, required: false, placeholder: "Optional MCP API key" },
      { key: "transport", label: "Transport", secret: false, required: false, placeholder: "sse | streamable-http" },
    ],
  },
  {
    providerId: "EMAIL_SMTP",
    name: "SMTP Email Relay",
    description: "Transactional email delivery for CFO approvals, remittance advices, and digests.",
    category: "NOTIFICATIONS",
    fields: [
      { key: "host", label: "SMTP Host", secret: false, required: true, placeholder: "smtp.sendgrid.net" },
      { key: "port", label: "SMTP Port", secret: false, required: true, placeholder: "587" },
      { key: "username", label: "Username", secret: false, required: true, placeholder: "apikey" },
      { key: "password", label: "Password", secret: true, required: true, placeholder: "SMTP password" },
      { key: "fromAddress", label: "From Address", secret: false, required: true, placeholder: "treasury@company.com" },
    ],
  },
  {
    providerId: "WEBHOOK_SINK",
    name: "Outbound Webhook Sink",
    description: "Signed HMAC-SHA256 event stream for ledger mutations, payouts, and agent decisions.",
    category: "NOTIFICATIONS",
    fields: [
      { key: "endpointUrl", label: "Endpoint URL", secret: false, required: true, placeholder: "https://hooks.company.com/bizarc" },
      { key: "signingSecret", label: "HMAC Signing Secret", secret: true, required: true, placeholder: "whsec_..." },
    ],
  },
  {
    providerId: "ARC_RPC",
    name: "Arc L1 RPC Provider",
    description: "Dedicated JSON-RPC node endpoint for Arc Testnet / Mainnet state and tx broadcast.",
    category: "ONCHAIN_COMPLIANCE",
    fields: [
      { key: "rpcUrl", label: "RPC URL", secret: false, required: true, placeholder: "https://rpc.testnet.arc.network" },
      { key: "apiKey", label: "RPC API Key", secret: true, required: false, placeholder: "Optional bearer/API key" },
      { key: "chainId", label: "Chain ID", secret: false, required: false, placeholder: "5042002" },
    ],
  },
  {
    providerId: "USYC",
    name: "USYC / Hashnote Yield Vault",
    description: "Tokenized T-bill yield vault allowlist and automated idle liquidity sweep parameters.",
    category: "ONCHAIN_COMPLIANCE",
    fields: [
      { key: "vaultAddress", label: "Vault Contract Address", secret: false, required: true, placeholder: "0x..." },
      { key: "apiKey", label: "Hashnote API Key", secret: true, required: false, placeholder: "Hashnote API key" },
      { key: "allowlistId", label: "Allowlist ID", secret: false, required: false, placeholder: "al_..." },
    ],
  },
  {
    providerId: "CHAINALYSIS",
    name: "Chainalysis KYT & Sanctions",
    description: "Pre-disbursal wallet screening, OFAC sanctions checks, and risk scoring.",
    category: "ONCHAIN_COMPLIANCE",
    fields: [
      { key: "apiKey", label: "Chainalysis API Key", secret: true, required: true, placeholder: "Chainalysis API key" },
      { key: "baseUrl", label: "API Base URL", secret: false, required: false, placeholder: "https://api.chainalysis.com" },
      { key: "riskThreshold", label: "Max Risk Score (0-100)", secret: false, required: false, placeholder: "50" },
    ],
  },
];

const CONNECTOR_MAP = new Map<string, ConnectorCatalogEntry>(
  CONNECTOR_CATALOG.map((c) => [c.providerId, c])
);

function enforceMutationRbac(ctx: RouteContext): boolean {
  const role = ctx.auth?.role ? ctx.auth.role.toUpperCase() : "";
  if (!role || BLOCKED_ROLES.has(role) || !ALLOWED_MUTATION_ROLES.has(role)) {
    ctx.sendJson(403, {
      success: false,
      error: "FORBIDDEN",
      message: "Read-only or unauthorized role is not permitted to modify integrations.",
    });
    return false;
  }
  return true;
}

function enforceDeleteRbac(ctx: RouteContext): boolean {
  const role = ctx.auth?.role ? ctx.auth.role.toUpperCase() : "";
  if (!role || !ALLOWED_DELETE_ROLES.has(role)) {
    ctx.sendJson(403, {
      success: false,
      error: "FORBIDDEN",
      message: "Only OWNER, ADMIN, or MASTER_ADMIN roles may disconnect integration connectors.",
    });
    return false;
  }
  return true;
}

function maskSecretValue(plaintext: string): string {
  if (!plaintext) return "";
  if (plaintext.length < 10) return "****";
  return `••••${plaintext.slice(-4)}`;
}

function isMaskedPlaceholder(value: string): boolean {
  return value === "****" || value.startsWith("••••") || value === "••••••••";
}

function isSsrfBlockedError(err: unknown): err is SsrfBlockedError {
  return (
    err instanceof SsrfBlockedError ||
    (typeof err === "object" &&
      err !== null &&
      "name" in err &&
      (err as { name?: unknown }).name === "SsrfBlockedError")
  );
}

function sendSsrfBlocked(sendJson: RouteContext["sendJson"], err: unknown): void {
  const message =
    err instanceof Error ? err.message : "Target URL blocked by SSRF security policy.";
  sendJson(400, {
    success: false,
    error: "SSRF_BLOCKED",
    message,
  });
}

function assertNoRedirect(res: { status: number }, contextLabel: string): void {
  if (res.status >= 300 && res.status < 400) {
    throw new SsrfBlockedError(
      `Outbound request blocked: ${contextLabel} returned HTTP ${res.status} redirect, which is disallowed by SSRF security policy.`
    );
  }
}

function safeDecodeUriComponent(
  raw: string,
  sendJson: RouteContext["sendJson"]
): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    sendJson(400, {
      success: false,
      error: "BAD_REQUEST",
      message: "Malformed URI encoding in request path.",
    });
    return null;
  }
}

async function safeParseBody<T>(
  ctx: RouteContext
): Promise<{ ok: true; body: T } | { ok: false }> {
  try {
    const body = await ctx.parseBody<T>();
    return { ok: true, body };
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Malformed JSON in request body.";
    ctx.sendJson(400, {
      success: false,
      error: "BAD_REQUEST",
      message,
    });
    return { ok: false };
  }
}

async function getStoredConnectorToken(
  tenantId: string,
  canonicalProviderId: string
): Promise<TenantOAuthRecord | null> {
  try {
    const direct = await TenantOAuthRepo.getToken(tenantId, canonicalProviderId);
    if (direct) return direct;
  } catch {
    // Fall through to legacy alias check
  }
  const aliases = LEGACY_ALIASES_BY_CANONICAL[canonicalProviderId] ?? [];
  for (const alias of aliases) {
    try {
      const legacy = await TenantOAuthRepo.getToken(tenantId, alias);
      if (legacy) return legacy;
    } catch {
      // Continue
    }
  }
  return null;
}

function extractEffectiveConfig(record?: TenantOAuthRecord | null): Record<string, string> {
  const meta = parseMetadata(record);
  const secrets = decryptStoredSecrets(record);
  return {
    ...(meta.publicConfig ?? {}),
    ...secrets,
  };
}

function parseMetadata(record?: TenantOAuthRecord | null): StoredConnectorMetadata {
  if (!record) return {};
  const raw = record.session_metadata ?? record.sessionMetadata;
  if (!raw || typeof raw !== "object") return {};
  return raw as StoredConnectorMetadata;
}

function decryptStoredSecrets(record?: TenantOAuthRecord | null): Record<string, string> {
  if (!record) return {};
  const encryptedBundle = record.access_token_encrypted ?? record.accessTokenEncrypted;
  if (!encryptedBundle) return {};

  try {
    const outerJson = decryptSecret(encryptedBundle);
    const parsed = JSON.parse(outerJson) as Record<string, unknown>;
    const result: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string" && v.length > 0) {
        result[k] = decryptSecret(v);
      }
    }
    return result;
  } catch {
    return {};
  }
}

function buildConnectorDto(
  spec: ConnectorCatalogEntry,
  stored?: TenantOAuthRecord | null
): ConnectorDto {
  const meta = parseMetadata(stored);
  const publicConfig = meta.publicConfig ?? {};
  const maskedSecrets = meta.maskedSecrets ?? {};
  const maskedConfig: Record<string, string> = {};

  for (const field of spec.fields) {
    if (field.secret) {
      if (typeof maskedSecrets[field.key] === "string" && maskedSecrets[field.key].length > 0) {
        maskedConfig[field.key] = maskedSecrets[field.key];
      }
    } else if (typeof publicConfig[field.key] === "string" && publicConfig[field.key].length > 0) {
      maskedConfig[field.key] = publicConfig[field.key];
    }
  }

  const isConnected = Boolean(stored);
  const status: ConnectorDto["status"] = !isConnected
    ? "DISCONNECTED"
    : meta.lastTestStatus === "FAIL"
      ? "ERROR"
      : "CONNECTED";

  return {
    providerId: spec.providerId,
    name: spec.name,
    description: spec.description,
    category: spec.category,
    fields: spec.fields,
    status,
    maskedConfig,
    connectedAt:
      meta.connectedAt ??
      (stored?.created_at ? new Date(stored.created_at).toISOString() : null),
    lastTestedAt: meta.lastTestedAt ?? null,
    lastTestStatus: meta.lastTestStatus ?? null,
    lastTestLatencyMs: meta.lastTestLatencyMs ?? null,
    lastTestMessage: meta.lastTestMessage ?? null,
  };
}

function isValidHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

interface RawErpSyncRow {
  sync_id: string;
  company_id?: string;
  system_type: string;
  entity_type: string;
  last_sync_timestamp: Date | string;
  last_synced_document_id: string | null;
  sync_checkpoint_data: Record<string, unknown> | null;
  status: string;
  updated_at?: Date | string;
}

function mapErpSyncRow(row: RawErpSyncRow): ErpSyncCheckpointDto {
  const data = row.sync_checkpoint_data ?? {};
  const provider =
    typeof data.provider === "string" && data.provider.length > 0
      ? data.provider
      : row.system_type;
  const recordsCount = Number(data.recordsProcessed ?? data.recordsSynced ?? 0) || 0;
  return {
    syncId: row.sync_id,
    provider,
    systemType: row.system_type,
    entityType: row.entity_type,
    status: row.status,
    lastSyncTimestamp: row.last_sync_timestamp
      ? new Date(row.last_sync_timestamp).toISOString()
      : new Date().toISOString(),
    lastSyncedDocumentId: row.last_synced_document_id ?? null,
    recordsProcessed: recordsCount,
    recordsSynced: recordsCount,
    errorMessage: typeof data.errorMessage === "string" ? data.errorMessage : (typeof data.error === "string" ? data.error : null),
    checkpointData: data,
    txHash: typeof data.txHash === "string" ? data.txHash : null,
    invoiceId: typeof data.invoiceId === "string" ? data.invoiceId : null,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
  };
}

function mapPollingJobRow(row: PollingJobRecord & { status: string }): PollingJobDto {
  const statusUpper = (row.status || "IDLE").toUpperCase();
  const intervalSeconds = Number(row.interval_seconds) || 0;
  const enabled = statusUpper !== "PAUSED" && intervalSeconds > 0;
  return {
    jobId: row.job_id,
    companyId: row.company_id,
    appType: row.app_type,
    pollingFrequencyCron: row.polling_frequency_cron || "0 */6 * * *",
    intervalSeconds,
    status: statusUpper,
    enabled,
    lastPolledAt: row.last_polled_at ? new Date(row.last_polled_at).toISOString() : null,
    nextPollAt: row.next_poll_at ? new Date(row.next_poll_at).toISOString() : null,
    lastDiscoveredCount: Number(row.last_discovered_count) || 0,
    lastError: row.last_error ?? null,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
  };
}

export const integrationsRoutes: DomainRouter = async (ctx: RouteContext): Promise<boolean> => {
  const { pathname, method, tenantId, sendJson } = ctx;

  if (!pathname.startsWith("/api/integrations")) {
    return false;
  }

  // --------------------------------------------------------------------------
  // 1. GET /api/integrations/connectors
  // --------------------------------------------------------------------------
  if (method === "GET" && pathname === "/api/integrations/connectors") {
    let storedTokens: TenantOAuthRecord[] = [];
    try {
      storedTokens = await TenantOAuthRepo.listTokensByCompany(tenantId);
    } catch {
      storedTokens = [];
    }

    const tokenByProvider = new Map<string, TenantOAuthRecord>();
    for (const token of storedTokens) {
      const canonical = resolveProviderId(token.provider);
      // Prefer canonical record over legacy alias if both exist
      if (!tokenByProvider.has(canonical) || token.provider.toUpperCase() === canonical) {
        tokenByProvider.set(canonical, token);
      }
    }

    const connectors = CONNECTOR_CATALOG.map((spec) =>
      buildConnectorDto(spec, tokenByProvider.get(spec.providerId) ?? null)
    );
    const connectedCount = connectors.filter((c) => c.status !== "DISCONNECTED").length;

    sendJson(200, {
      success: true,
      data: {
        connectors,
        connectedCount,
        totalCount: CONNECTOR_CATALOG.length,
      },
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // 2. PUT /api/integrations/connectors/:providerId
  // --------------------------------------------------------------------------
  if (method === "PUT") {
    const putMatch = pathname.match(/^\/api\/integrations\/connectors\/([^/]+)$/);
    if (putMatch) {
      if (!enforceMutationRbac(ctx)) return true;

      const decodedProvider = safeDecodeUriComponent(putMatch[1], sendJson);
      if (decodedProvider === null) return true;

      const providerId = resolveProviderId(decodedProvider);
      const spec = CONNECTOR_MAP.get(providerId);
      if (!spec) {
        sendJson(404, {
          success: false,
          error: "UNKNOWN_PROVIDER",
          message: `Connector provider '${providerId}' is not in the BizArc connector catalog.`,
        });
        return true;
      }

      const parsed = await safeParseBody<{ config?: Record<string, string> }>(ctx);
      if (!parsed.ok) return true;
      const body = parsed.body;
      if (!body || typeof body !== "object" || !body.config || typeof body.config !== "object") {
        sendJson(400, {
          success: false,
          error: "INVALID_BODY",
          message: "Request body must contain a 'config' object.",
        });
        return true;
      }

      const existingRecord = await getStoredConnectorToken(tenantId, providerId);
      const existingMeta = parseMetadata(existingRecord);
      const existingPlainSecrets = decryptStoredSecrets(existingRecord);

      const encryptedSecretFields: Record<string, string> = {};
      const maskedSecrets: Record<string, string> = {};
      const publicConfig: Record<string, string> = { ...(existingMeta.publicConfig ?? {}) };
      const configuredSecretKeys: string[] = [];

      for (const field of spec.fields) {
        const incomingRaw = body.config[field.key];
        const incoming = typeof incomingRaw === "string" ? incomingRaw.trim() : undefined;

        if (field.secret) {
          let effectivePlaintext: string | undefined;
          if (incoming && !isMaskedPlaceholder(incoming)) {
            effectivePlaintext = incoming;
          } else if (existingPlainSecrets[field.key]) {
            effectivePlaintext = existingPlainSecrets[field.key];
          }

          if (effectivePlaintext) {
            encryptedSecretFields[field.key] = encryptSecret(effectivePlaintext);
            maskedSecrets[field.key] = maskSecretValue(effectivePlaintext);
            configuredSecretKeys.push(field.key);
          }
        } else if (incoming !== undefined) {
          if (incoming.length > 0) {
            publicConfig[field.key] = incoming;
          } else {
            delete publicConfig[field.key];
          }
        }
      }

      const nowIso = new Date().toISOString();
      const encryptedBundle = encryptSecret(JSON.stringify(encryptedSecretFields));
      const nextMetadata: StoredConnectorMetadata = {
        publicConfig,
        maskedSecrets,
        configuredSecretKeys,
        connectedAt: existingMeta.connectedAt ?? nowIso,
        lastTestedAt: existingMeta.lastTestedAt ?? null,
        lastTestStatus: existingMeta.lastTestStatus ?? null,
        lastTestLatencyMs: existingMeta.lastTestLatencyMs ?? null,
        lastTestMessage: existingMeta.lastTestMessage ?? null,
      };

      try {
        const saved = await TenantOAuthRepo.storeToken({
          company_id: tenantId,
          provider: providerId,
          access_token_encrypted: encryptedBundle,
          token_scope: spec.category,
          session_metadata: nextMetadata as Record<string, unknown>,
        });

        sendJson(200, {
          success: true,
          data: buildConnectorDto(spec, saved),
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Failed to save connector credentials.";
        sendJson(500, { success: false, error: "CONNECTOR_SAVE_FAILED", message: msg });
      }
      return true;
    }
  }

  // --------------------------------------------------------------------------
  // 3. POST /api/integrations/connectors/:providerId/test
  // --------------------------------------------------------------------------
  if (method === "POST") {
    const testMatch = pathname.match(/^\/api\/integrations\/connectors\/([^/]+)\/test$/);
    if (testMatch) {
      if (!enforceMutationRbac(ctx)) return true;

      const decodedProvider = safeDecodeUriComponent(testMatch[1], sendJson);
      if (decodedProvider === null) return true;

      const providerId = resolveProviderId(decodedProvider);
      const spec = CONNECTOR_MAP.get(providerId);
      if (!spec) {
        sendJson(404, {
          success: false,
          error: "UNKNOWN_PROVIDER",
          message: `Connector provider '${providerId}' is not in the BizArc catalog.`,
        });
        return true;
      }

      const parsed = await safeParseBody<{ config?: Record<string, string> }>(ctx);
      if (!parsed.ok) return true;
      const body = parsed.body;

      const existingRecord = await getStoredConnectorToken(tenantId, providerId);
      const existingMeta = parseMetadata(existingRecord);
      const effectiveConfig = extractEffectiveConfig(existingRecord);

      if (body && typeof body === "object" && body.config && typeof body.config === "object") {
        for (const [k, v] of Object.entries(body.config)) {
          if (typeof v === "string" && v.trim().length > 0 && !isMaskedPlaceholder(v.trim())) {
            effectiveConfig[k] = v.trim();
          }
        }
      }

      const startMs = Date.now();
      const testedAt = new Date().toISOString();
      let ok = true;
      let message = `${spec.name} configuration validated successfully.`;

      const missingRequired = spec.fields
        .filter((f) => f.required && !effectiveConfig[f.key])
        .map((f) => f.key);

      if (missingRequired.length > 0) {
        ok = false;
        message = `Missing required fields: ${missingRequired.join(", ")}.`;
      } else {
        // Format & SSRF guard checks on all URL fields
        const urlFields = [
          "rpcUrl",
          "endpointUrl",
          "webhookUrl",
          "irisApiBaseUrl",
          "baseUrl",
          "serverUrl",
        ];
        for (const key of urlFields) {
          if (effectiveConfig[key]) {
            if (!isValidHttpUrl(effectiveConfig[key])) {
              ok = false;
              message = `Field '${key}' must be a valid http:// or https:// URL.`;
              break;
            }
            try {
              await assertSafeExternalUrl(effectiveConfig[key]);
            } catch (err: unknown) {
              if (isSsrfBlockedError(err)) {
                sendSsrfBlocked(sendJson, err);
                return true;
              }
              ok = false;
              message = `Field '${key}' failed URL safety validation: ${err instanceof Error ? err.message : String(err)}`;
              break;
            }
          }
        }

        if (ok && providerId === "EMAIL_SMTP" && effectiveConfig.port) {
          const portNum = Number(effectiveConfig.port);
          if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
            ok = false;
            message = "SMTP port must be an integer between 1 and 65535.";
          }
        }

        if (ok && providerId === "USYC" && effectiveConfig.vaultAddress) {
          if (!/^0x[0-9a-fA-F]{40}$/.test(effectiveConfig.vaultAddress)) {
            ok = false;
            message = "vaultAddress must be a valid 0x EVM contract address.";
          }
        }

        if (ok && providerId === "ARC_RPC" && effectiveConfig.rpcUrl) {
          try {
            await assertSafeExternalUrl(effectiveConfig.rpcUrl);
            const headers: Record<string, string> = { "Content-Type": "application/json" };
            if (effectiveConfig.apiKey) {
              headers["Authorization"] = `Bearer ${effectiveConfig.apiKey}`;
            }
            const rpcRes = await fetch(effectiveConfig.rpcUrl, {
              method: "POST",
              headers,
              body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
              redirect: "manual",
              signal: AbortSignal.timeout(5_000),
            });
            assertNoRedirect(rpcRes, "Arc RPC connectivity check");
            if (rpcRes.ok) {
              const rpcJson = (await rpcRes.json()) as { result?: string };
              message = `Arc RPC reachable (eth_chainId=${rpcJson.result ?? "ok"}).`;
            } else {
              ok = false;
              message = `Arc RPC responded with HTTP ${rpcRes.status}.`;
            }
          } catch (err: unknown) {
            if (isSsrfBlockedError(err)) {
              sendSsrfBlocked(sendJson, err);
              return true;
            }
            ok = false;
            message = `Arc RPC connectivity check failed: ${err instanceof Error ? err.message : String(err)}`;
          }
        } else if (ok && providerId === "WEBHOOK_SINK" && effectiveConfig.endpointUrl) {
          try {
            await assertSafeExternalUrl(effectiveConfig.endpointUrl);
            const hookRes = await fetch(effectiveConfig.endpointUrl, {
              method: "HEAD",
              redirect: "manual",
              signal: AbortSignal.timeout(5_000),
            });
            assertNoRedirect(hookRes, "Webhook sink connectivity check");
            message = `Webhook sink host reachable (HTTP ${hookRes.status}).`;
          } catch (err: unknown) {
            if (isSsrfBlockedError(err)) {
              sendSsrfBlocked(sendJson, err);
              return true;
            }
            ok = false;
            message = `Webhook endpoint connectivity check failed: ${err instanceof Error ? err.message : String(err)}`;
          }
        } else if (
          ok &&
          (providerId === "ERPNEXT" || providerId === "ODOO" || providerId === "MCP") &&
          (effectiveConfig.baseUrl || effectiveConfig.serverUrl)
        ) {
          const probeUrl = effectiveConfig.baseUrl || effectiveConfig.serverUrl;
          try {
            await assertSafeExternalUrl(probeUrl);
            const probeRes = await fetch(probeUrl, {
              method: "HEAD",
              redirect: "manual",
              signal: AbortSignal.timeout(5_000),
            });
            assertNoRedirect(probeRes, `${spec.name} connectivity check`);
            message = `${spec.name} host reachable (HTTP ${probeRes.status}).`;
          } catch (err: unknown) {
            if (isSsrfBlockedError(err)) {
              sendSsrfBlocked(sendJson, err);
              return true;
            }
            ok = false;
            message = `${spec.name} connectivity check failed: ${err instanceof Error ? err.message : String(err)}`;
          }
        }
      }

      const latencyMs = Date.now() - startMs;

      // Persist test result metadata if connector is already connected
      let updatedRecord = existingRecord;
      if (existingRecord) {
        const nextMeta: StoredConnectorMetadata = {
          ...existingMeta,
          lastTestedAt: testedAt,
          lastTestStatus: ok ? "PASS" : "FAIL",
          lastTestLatencyMs: latencyMs,
          lastTestMessage: message,
        };
        try {
          updatedRecord = await TenantOAuthRepo.storeToken({
            company_id: tenantId,
            provider: providerId,
            access_token_encrypted:
              existingRecord.access_token_encrypted ??
              existingRecord.accessTokenEncrypted ??
              encryptSecret("{}"),
            refresh_token_encrypted: existingRecord.refresh_token_encrypted ?? null,
            token_scope: existingRecord.token_scope ?? spec.category,
            expires_at: existingRecord.expires_at ?? null,
            session_metadata: nextMeta as Record<string, unknown>,
          });
        } catch {
          // Non-fatal
        }
      }

      sendJson(200, {
        success: true,
        data: {
          providerId,
          ok,
          latencyMs,
          message,
          testedAt,
          connector: buildConnectorDto(spec, updatedRecord),
        },
      });
      return true;
    }
  }

  // --------------------------------------------------------------------------
  // 4. DELETE /api/integrations/connectors/:providerId
  // --------------------------------------------------------------------------
  if (method === "DELETE") {
    const delMatch = pathname.match(/^\/api\/integrations\/connectors\/([^/]+)$/);
    if (delMatch) {
      if (!enforceDeleteRbac(ctx)) return true;

      const decodedProvider = safeDecodeUriComponent(delMatch[1], sendJson);
      if (decodedProvider === null) return true;

      const providerId = resolveProviderId(decodedProvider);
      if (!CONNECTOR_MAP.has(providerId)) {
        sendJson(404, {
          success: false,
          error: "UNKNOWN_PROVIDER",
          message: `Connector provider '${providerId}' is not in the BizArc catalog.`,
        });
        return true;
      }

      try {
        await TenantOAuthRepo.deleteToken(tenantId, providerId);
        // Clean up any legacy alias row if present
        for (const alias of LEGACY_ALIASES_BY_CANONICAL[providerId] ?? []) {
          await TenantOAuthRepo.deleteToken(tenantId, alias).catch(() => false);
        }
        sendJson(200, {
          success: true,
          data: {
            providerId,
            disconnected: true,
          },
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Failed to disconnect connector.";
        sendJson(500, { success: false, error: "CONNECTOR_DELETE_FAILED", message: msg });
      }
      return true;
    }
  }

  // --------------------------------------------------------------------------
  // 5. GET /api/integrations/erp/sync
  // --------------------------------------------------------------------------
  if (method === "GET" && pathname === "/api/integrations/erp/sync") {
    let checkpoints: ErpSyncCheckpointDto[] = [];
    try {
      const res = await DbClient.query<RawErpSyncRow>(
        `SELECT *
         FROM erp_sync_state
         WHERE company_id = $1
         ORDER BY updated_at DESC
         LIMIT 50;`,
        [tenantId]
      );
      checkpoints = res.rows.map(mapErpSyncRow);
    } catch {
      checkpoints = [];
    }

    const totalSynced = checkpoints.filter((c) => c.status === "SYNCED").length;
    const failedCount = checkpoints.filter((c) => c.status === "FAILED").length;
    const lastSyncAt = checkpoints[0]?.lastSyncTimestamp ?? null;

    sendJson(200, {
      success: true,
      data: {
        checkpoints,
        summary: {
          totalSynced,
          failedCount,
          lastSyncAt,
        },
      },
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // 6. POST /api/integrations/erp/sync/run
  // --------------------------------------------------------------------------
  if (method === "POST" && pathname === "/api/integrations/erp/sync/run") {
    if (!enforceMutationRbac(ctx)) return true;

    const parsed = await safeParseBody<{
      provider?: string;
      entityType?: string;
    }>(ctx);
    if (!parsed.ok) return true;
    const body = parsed.body;

    if (!body || typeof body !== "object") {
      sendJson(400, {
        success: false,
        error: "INVALID_BODY",
        message: "Request body must be a JSON object.",
      });
      return true;
    }

    const rawProvider =
      typeof body.provider === "string" && body.provider.trim().length > 0
        ? body.provider.trim().toUpperCase()
        : "ERPNEXT";
    if (!VALID_ERP_PROVIDERS.has(rawProvider)) {
      sendJson(400, {
        success: false,
        error: "INVALID_PROVIDER",
        message:
          "provider must be one of QUICKBOOKS, QUICKBOOKS_ONLINE, XERO, NETSUITE, ERPNEXT, or ODOO.",
      });
      return true;
    }

    const canonicalProvider = resolveProviderId(rawProvider);
    const entityType =
      typeof body.entityType === "string" && body.entityType.trim().length > 0
        ? body.entityType.trim().toUpperCase().slice(0, 64)
        : "PAYMENT_ENTRY";

    const startMs = Date.now();
    const connectorRecord = await getStoredConnectorToken(tenantId, canonicalProvider);
    const connectorConfigured = Boolean(connectorRecord);
    const connectorConfig = extractEffectiveConfig(connectorRecord);

    // Check previous checkpoint timestamp for incremental unsynced record discovery
    const syncId = `SYNC_${rawProvider}_${tenantId}`.slice(0, 64);
    let lastSyncTimestamp: Date | null = null;
    try {
      const prevRes = await DbClient.query<{ last_sync_timestamp: Date | string }>(
        `SELECT last_sync_timestamp
         FROM erp_sync_state
         WHERE sync_id = $1 AND company_id = $2
         LIMIT 1;`,
        [syncId, tenantId]
      );
      if (prevRes.rows[0]?.last_sync_timestamp) {
        lastSyncTimestamp = new Date(prevRes.rows[0].last_sync_timestamp);
      }
    } catch {
      lastSyncTimestamp = null;
    }

    // Fetch real unsynced tenant ledger, liability, and audit records
    let journalRows: Record<string, unknown>[] = [];
    let liabilityRows: Record<string, unknown>[] = [];
    let unsyncedJournalCount = 0;
    let unsyncedLiabilityCount = 0;
    let unsyncedAuditCount = 0;

    try {
      if (lastSyncTimestamp) {
        const [jCount, lCount, aCount, jSample, lSample] = await Promise.all([
          DbClient.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM master_system_journal WHERE company_id = $1 AND timestamp > $2;`,
            [tenantId, lastSyncTimestamp]
          ),
          DbClient.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM account_liabilities WHERE company_id = $1 AND updated_at > $2;`,
            [tenantId, lastSyncTimestamp]
          ),
          DbClient.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM account_agent_audit_log WHERE company_id = $1 AND timestamp > $2;`,
            [tenantId, lastSyncTimestamp]
          ),
          DbClient.query<Record<string, unknown>>(
            `SELECT sequence_id, account_id, action_type, debit_account, credit_account, amount_usdc, document_ref, timestamp
             FROM master_system_journal
             WHERE company_id = $1 AND timestamp > $2
             ORDER BY timestamp DESC
             LIMIT 50;`,
            [tenantId, lastSyncTimestamp]
          ),
          DbClient.query<Record<string, unknown>>(
            `SELECT liability_id, account_id, vendor_id, title, category, amount_usdc, due_date, status
             FROM account_liabilities
             WHERE company_id = $1 AND updated_at > $2
             ORDER BY updated_at DESC
             LIMIT 50;`,
            [tenantId, lastSyncTimestamp]
          ),
        ]);
        unsyncedJournalCount = Number.parseInt(jCount.rows[0]?.cnt ?? "0", 10) || 0;
        unsyncedLiabilityCount = Number.parseInt(lCount.rows[0]?.cnt ?? "0", 10) || 0;
        unsyncedAuditCount = Number.parseInt(aCount.rows[0]?.cnt ?? "0", 10) || 0;
        journalRows = jSample.rows;
        liabilityRows = lSample.rows;
      } else {
        const [jCount, lCount, aCount, jSample, lSample] = await Promise.all([
          DbClient.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM master_system_journal WHERE company_id = $1;`,
            [tenantId]
          ),
          DbClient.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM account_liabilities WHERE company_id = $1;`,
            [tenantId]
          ),
          DbClient.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM account_agent_audit_log WHERE company_id = $1;`,
            [tenantId]
          ),
          DbClient.query<Record<string, unknown>>(
            `SELECT sequence_id, account_id, action_type, debit_account, credit_account, amount_usdc, document_ref, timestamp
             FROM master_system_journal
             WHERE company_id = $1
             ORDER BY timestamp DESC
             LIMIT 50;`,
            [tenantId]
          ),
          DbClient.query<Record<string, unknown>>(
            `SELECT liability_id, account_id, vendor_id, title, category, amount_usdc, due_date, status
             FROM account_liabilities
             WHERE company_id = $1
             ORDER BY updated_at DESC
             LIMIT 50;`,
            [tenantId]
          ),
        ]);
        unsyncedJournalCount = Number.parseInt(jCount.rows[0]?.cnt ?? "0", 10) || 0;
        unsyncedLiabilityCount = Number.parseInt(lCount.rows[0]?.cnt ?? "0", 10) || 0;
        unsyncedAuditCount = Number.parseInt(aCount.rows[0]?.cnt ?? "0", 10) || 0;
        journalRows = jSample.rows;
        liabilityRows = lSample.rows;
      }
    } catch {
      unsyncedJournalCount = 0;
      unsyncedLiabilityCount = 0;
      unsyncedAuditCount = 0;
      journalRows = [];
      liabilityRows = [];
    }

    const recordsProcessed = unsyncedJournalCount + unsyncedLiabilityCount + unsyncedAuditCount;
    const pushUrl =
      connectorConfig.webhookUrl || connectorConfig.endpointUrl || connectorConfig.baseUrl || "";

    let syncMode: "LIVE_PUSH" | "STAGED_LOCAL" = "STAGED_LOCAL";
    let syncStatus: "SYNCED" | "FAILED" = "SYNCED";
    let recordsSynced = recordsProcessed;
    let httpStatus: number | null = null;
    let errorMessage: string | null = null;

    if (connectorConfigured && pushUrl) {
      syncMode = "LIVE_PUSH";
      try {
        await assertSafeExternalUrl(pushUrl);
      } catch (err: unknown) {
        if (isSsrfBlockedError(err)) {
          sendSsrfBlocked(sendJson, err);
          return true;
        }
        sendJson(400, {
          success: false,
          error: "INVALID_ERP_URL",
          message: err instanceof Error ? err.message : "Invalid ERP endpoint URL.",
        });
        return true;
      }

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "X-BizArc-Tenant-Id": tenantId,
        "X-BizArc-Provider": canonicalProvider,
      };
      if (connectorConfig.apiKey && connectorConfig.apiSecret) {
        headers["Authorization"] = `token ${connectorConfig.apiKey}:${connectorConfig.apiSecret}`;
      } else if (connectorConfig.apiKey) {
        headers["Authorization"] = `Bearer ${connectorConfig.apiKey}`;
      }

      try {
        const pushRes = await fetch(pushUrl, {
          method: "POST",
          headers,
          body: JSON.stringify({
            syncId,
            companyId: tenantId,
            provider: canonicalProvider,
            entityType,
            syncedAt: new Date().toISOString(),
            counts: {
              journalEntries: unsyncedJournalCount,
              liabilities: unsyncedLiabilityCount,
              auditEvents: unsyncedAuditCount,
              total: recordsProcessed,
            },
            records: {
              journalEntries: journalRows,
              liabilities: liabilityRows,
            },
          }),
          redirect: "manual",
          signal: AbortSignal.timeout(8_000),
        });
        assertNoRedirect(pushRes, "ERP push request");
        httpStatus = pushRes.status;
        if (pushRes.ok) {
          syncStatus = "SYNCED";
          recordsSynced = recordsProcessed;
        } else {
          syncStatus = "FAILED";
          recordsSynced = 0;
          errorMessage = `Remote ERP endpoint responded with HTTP ${pushRes.status}.`;
        }
      } catch (err: unknown) {
        if (isSsrfBlockedError(err)) {
          sendSsrfBlocked(sendJson, err);
          return true;
        }
        syncStatus = "FAILED";
        recordsSynced = 0;
        errorMessage = `ERP push request failed: ${err instanceof Error ? err.message : String(err)}`;
      }
    }

    const lastDocId =
      (journalRows[0]?.document_ref as string | undefined) ||
      (liabilityRows[0]?.liability_id as string | undefined) ||
      `DOC_${Date.now()}`;
    const checkpointData: Record<string, unknown> = {
      companyId: tenantId,
      provider: rawProvider,
      canonicalProvider,
      entityType,
      syncMode,
      recordsProcessed,
      recordsSynced,
      counts: {
        journalEntries: unsyncedJournalCount,
        liabilities: unsyncedLiabilityCount,
        auditEvents: unsyncedAuditCount,
      },
      connectorConfigured,
      httpStatus,
      errorMessage,
      syncedAt: new Date().toISOString(),
    };

    try {
      const res = await DbClient.query<RawErpSyncRow>(
        `INSERT INTO erp_sync_state (
           sync_id, company_id, system_type, entity_type,
           last_sync_timestamp, last_synced_document_id,
           sync_checkpoint_data, status, updated_at
         ) VALUES ($1, $2, $3, $4, NOW(), $5, $6, $7, NOW())
         ON CONFLICT (sync_id) DO UPDATE SET
           company_id = EXCLUDED.company_id,
           system_type = EXCLUDED.system_type,
           entity_type = EXCLUDED.entity_type,
           last_sync_timestamp = NOW(),
           last_synced_document_id = EXCLUDED.last_synced_document_id,
           sync_checkpoint_data = EXCLUDED.sync_checkpoint_data,
           status = EXCLUDED.status,
           updated_at = NOW()
         WHERE erp_sync_state.company_id = EXCLUDED.company_id
         RETURNING *;`,
        [
          syncId,
          tenantId,
          rawProvider,
          entityType,
          lastDocId,
          JSON.stringify(checkpointData),
          syncStatus,
        ]
      );

      if (res.rows.length === 0) {
        sendJson(409, {
          success: false,
          error: "TENANT_CONFLICT",
          message: `ERP sync checkpoint '${syncId}' belongs to another organization.`,
        });
        return true;
      }

      const checkpoint = mapErpSyncRow(res.rows[0]);
      const durationMs = Date.now() - startMs;

      sendJson(200, {
        success: true,
        data: {
          checkpoint,
          recordsProcessed,
          recordsSynced,
          syncMode,
          httpStatus,
          durationMs,
          message:
            syncMode === "LIVE_PUSH"
              ? syncStatus === "SYNCED"
                ? `Pushed ${recordsSynced} ${entityType} records to ${canonicalProvider} (HTTP ${httpStatus}).`
                : `ERP push to ${canonicalProvider} failed: ${errorMessage}`
              : `Staged ${recordsProcessed} local ${entityType} records for ${canonicalProvider} (syncMode=STAGED_LOCAL).`,
        },
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to run ERP sync.";
      sendJson(500, { success: false, error: "ERP_SYNC_FAILED", message: msg });
    }
    return true;
  }

  // --------------------------------------------------------------------------
  // 7. GET /api/integrations/polling
  // --------------------------------------------------------------------------
  if (method === "GET" && pathname === "/api/integrations/polling") {
    let jobs: PollingJobDto[] = [];
    try {
      const rows = await PollingJobsRepo.getJobsByCompany(tenantId);
      jobs = rows.map((r) => mapPollingJobRow(r as PollingJobRecord & { status: string }));
    } catch {
      jobs = [];
    }

    const activeCount = jobs.filter((j) => j.enabled).length;
    const failedCount = jobs.filter((j) => j.status === "FAILED").length;

    sendJson(200, {
      success: true,
      data: {
        jobs,
        activeCount,
        failedCount,
      },
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // 8. POST /api/integrations/polling
  // --------------------------------------------------------------------------
  if (method === "POST" && pathname === "/api/integrations/polling") {
    if (!enforceMutationRbac(ctx)) return true;

    const parsed = await safeParseBody<{
      jobId?: string;
      appType?: string;
      pollingFrequencyCron?: string;
      intervalSeconds?: number | string;
      enabled?: boolean;
    }>(ctx);
    if (!parsed.ok) return true;
    const body = parsed.body;

    if (!body || typeof body !== "object") {
      sendJson(400, {
        success: false,
        error: "INVALID_BODY",
        message: "Request body must be a JSON object.",
      });
      return true;
    }

    if (body.jobId !== undefined && body.jobId !== null && typeof body.jobId !== "string") {
      sendJson(400, {
        success: false,
        error: "INVALID_PARAM",
        message: "jobId must be a string.",
      });
      return true;
    }

    const requestedJobId = typeof body.jobId === "string" ? body.jobId.trim() : "";
    const hasJobId = requestedJobId.length > 0;

    if (hasJobId && !UUID_RE.test(requestedJobId)) {
      sendJson(404, {
        success: false,
        error: "NOT_FOUND",
        message: `Polling job '${requestedJobId}' was not found for this organization.`,
      });
      return true;
    }

    const hasAppTypeInput = body.appType !== undefined && body.appType !== null;
    const appType = typeof body.appType === "string" ? body.appType.trim().toUpperCase() : "";
    if ((!hasJobId && (!appType || appType.length > 64)) || (hasJobId && hasAppTypeInput && (!appType || appType.length > 64))) {
      sendJson(400, {
        success: false,
        error: "INVALID_PARAM",
        message: "appType is required (max 64 characters).",
      });
      return true;
    }

    const hasCronInput =
      typeof body.pollingFrequencyCron === "string" && body.pollingFrequencyCron.trim().length > 0;
    const cron = hasCronInput
      ? body.pollingFrequencyCron!.trim().slice(0, 64)
      : "0 */6 * * *";
    const rawInterval = Number(body.intervalSeconds);
    const hasValidInterval = Number.isFinite(rawInterval) && rawInterval > 0;
    const intervalSeconds = hasValidInterval ? Math.floor(rawInterval) : 21600;
    const enabled = body.enabled !== false;

    try {
      if (hasJobId) {
        const lookup = await DbClient.query<PollingJobRecord & { status: string }>(
          `SELECT * FROM external_app_polling_jobs WHERE job_id = $1 AND company_id = $2 LIMIT 1;`,
          [requestedJobId, tenantId]
        );
        if (lookup.rows.length === 0) {
          sendJson(404, {
            success: false,
            error: "NOT_FOUND",
            message: `Polling job '${requestedJobId}' was not found for this organization.`,
          });
          return true;
        }

        const existing = lookup.rows[0];
        const nextAppType = hasAppTypeInput ? appType : existing.app_type;
        const nextCron = hasCronInput ? cron : existing.polling_frequency_cron;
        const nextIntervalSeconds = hasValidInterval
          ? intervalSeconds
          : Number(existing.interval_seconds) || 21600;
        const nextPollAt = hasValidInterval
          ? new Date(Date.now() + nextIntervalSeconds * 1000)
          : existing.next_poll_at;
        const nextStatus =
          body.enabled === false
            ? "PAUSED"
            : body.enabled === true
              ? (existing.status || "").toUpperCase() === "PAUSED"
                ? "IDLE"
                : existing.status
              : existing.status;

        const updated = await DbClient.query<PollingJobRecord & { status: string }>(
          `UPDATE external_app_polling_jobs
           SET app_type = $3,
               polling_frequency_cron = $4,
               interval_seconds = $5,
               next_poll_at = $6,
               status = $7,
               updated_at = NOW()
           WHERE job_id = $1 AND company_id = $2
           RETURNING *;`,
          [
            requestedJobId,
            tenantId,
            nextAppType,
            nextCron,
            nextIntervalSeconds,
            nextPollAt,
            nextStatus,
          ]
        );

        if (updated.rows.length === 0) {
          sendJson(404, {
            success: false,
            error: "NOT_FOUND",
            message: `Polling job '${requestedJobId}' was not found for this organization.`,
          });
          return true;
        }

        sendJson(200, {
          success: true,
          data: mapPollingJobRow(updated.rows[0]),
        });
        return true;
      }

      const upserted = await PollingJobsRepo.upsertJob({
        company_id: tenantId,
        app_type: appType,
        polling_frequency_cron: cron,
        interval_seconds: intervalSeconds,
        next_poll_at: new Date(Date.now() + intervalSeconds * 1000),
      });

      let finalRow: PollingJobRecord & { status: string } = upserted as PollingJobRecord & {
        status: string;
      };
      if (!enabled) {
        const paused = await DbClient.query<PollingJobRecord & { status: string }>(
          `UPDATE external_app_polling_jobs
           SET status = 'PAUSED', updated_at = NOW()
           WHERE job_id = $1 AND company_id = $2
           RETURNING *;`,
          [upserted.job_id, tenantId]
        );
        if (paused.rows[0]) {
          finalRow = paused.rows[0];
        }
      }

      sendJson(201, {
        success: true,
        data: mapPollingJobRow(finalRow),
      });
    } catch (err: unknown) {
      const pgCode = (err as { code?: string })?.code;
      if (pgCode === "23505") {
        sendJson(409, {
          success: false,
          error: "CONFLICT",
          message: `A polling job for appType '${appType}' already exists for this organization.`,
        });
        return true;
      }
      const msg = err instanceof Error ? err.message : "Failed to save polling job.";
      sendJson(500, { success: false, error: "POLLING_JOB_UPSERT_FAILED", message: msg });
    }
    return true;
  }

  // --------------------------------------------------------------------------
  // 9. POST /api/integrations/polling/:jobId/toggle
  // --------------------------------------------------------------------------
  if (method === "POST") {
    const toggleMatch = pathname.match(/^\/api\/integrations\/polling\/([^/]+)\/toggle$/);
    if (toggleMatch) {
      if (!enforceMutationRbac(ctx)) return true;

      const jobId = safeDecodeUriComponent(toggleMatch[1], sendJson);
      if (jobId === null) return true;

      if (!UUID_RE.test(jobId)) {
        sendJson(404, {
          success: false,
          error: "NOT_FOUND",
          message: `Polling job '${jobId}' was not found.`,
        });
        return true;
      }

      const parsed = await safeParseBody<{ enabled?: boolean }>(ctx);
      if (!parsed.ok) return true;
      const body = parsed.body;

      try {
        const lookup = await DbClient.query<PollingJobRecord & { status: string }>(
          `SELECT * FROM external_app_polling_jobs WHERE job_id = $1 AND company_id = $2 LIMIT 1;`,
          [jobId, tenantId]
        );

        if (lookup.rows.length === 0) {
          sendJson(404, {
            success: false,
            error: "NOT_FOUND",
            message: `Polling job '${jobId}' was not found for this organization.`,
          });
          return true;
        }

        const current = lookup.rows[0];
        const nextStatus =
          body && typeof body === "object" && typeof body.enabled === "boolean"
            ? body.enabled
              ? "IDLE"
              : "PAUSED"
            : (current.status || "").toUpperCase() === "PAUSED"
              ? "IDLE"
              : "PAUSED";
        const updated = await DbClient.query<PollingJobRecord & { status: string }>(
          `UPDATE external_app_polling_jobs
           SET status = $3, updated_at = NOW()
           WHERE job_id = $1 AND company_id = $2
           RETURNING *;`,
          [jobId, tenantId, nextStatus]
        );

        sendJson(200, {
          success: true,
          data: mapPollingJobRow(updated.rows[0]),
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Failed to toggle polling job.";
        sendJson(500, { success: false, error: "POLLING_TOGGLE_FAILED", message: msg });
      }
      return true;
    }
  }

  // --------------------------------------------------------------------------
  // 10. POST /api/integrations/polling/:jobId/run
  // --------------------------------------------------------------------------
  if (method === "POST") {
    const runMatch = pathname.match(/^\/api\/integrations\/polling\/([^/]+)\/run$/);
    if (runMatch) {
      if (!enforceMutationRbac(ctx)) return true;

      const jobId = safeDecodeUriComponent(runMatch[1], sendJson);
      if (jobId === null) return true;

      if (!UUID_RE.test(jobId)) {
        sendJson(404, {
          success: false,
          error: "NOT_FOUND",
          message: `Polling job '${jobId}' was not found.`,
        });
        return true;
      }

      const startMs = Date.now();
      let job: (PollingJobRecord & { status: string }) | null = null;
      let nextPollAt = new Date(Date.now() + 21600 * 1000);

      try {
        const lookup = await DbClient.query<PollingJobRecord & { status: string }>(
          `SELECT * FROM external_app_polling_jobs WHERE job_id = $1 AND company_id = $2 LIMIT 1;`,
          [jobId, tenantId]
        );

        if (lookup.rows.length === 0) {
          sendJson(404, {
            success: false,
            error: "NOT_FOUND",
            message: `Polling job '${jobId}' was not found for this organization.`,
          });
          return true;
        }

        job = lookup.rows[0];
        const intervalSec = Number(job.interval_seconds) > 0 ? Number(job.interval_seconds) : 21600;
        nextPollAt = new Date(Date.now() + intervalSec * 1000);

        await PollingJobsRepo.markJobRunning(jobId, tenantId);

        const appTypeUpper = (job.app_type || "").trim().toUpperCase();
        const canonicalApp = resolveProviderId(appTypeUpper);
        let discoveredCount = 0;
        const metrics: Record<string, unknown> = { appType: appTypeUpper };
        let summaryMessage = "";

        if (
          canonicalApp === "ARC_RPC" ||
          canonicalApp === "USYC" ||
          canonicalApp === "CIRCLE_CCTP" ||
          appTypeUpper.includes("BLOCKCHAIN") ||
          appTypeUpper.includes("ONCHAIN")
        ) {
          // Blockchain / Arc RPC job handler
          const rpcRecord = await getStoredConnectorToken(tenantId, "ARC_RPC");
          const rpcConfig = extractEffectiveConfig(rpcRecord);
          const rpcUrl = rpcConfig.rpcUrl || process.env.ARC_RPC_URL || "";

          if (rpcUrl) {
            await assertSafeExternalUrl(rpcUrl);
            const headers: Record<string, string> = { "Content-Type": "application/json" };
            if (rpcConfig.apiKey) {
              headers["Authorization"] = `Bearer ${rpcConfig.apiKey}`;
            }
            const rpcRes = await fetch(rpcUrl, {
              method: "POST",
              headers,
              body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }),
              redirect: "manual",
              signal: AbortSignal.timeout(5_000),
            });
            assertNoRedirect(rpcRes, "Arc RPC polling check");
            if (!rpcRes.ok) {
              throw new Error(`Arc RPC eth_blockNumber returned HTTP ${rpcRes.status}.`);
            }
            const rpcJson = (await rpcRes.json()) as { result?: string };
            const blockNumber = rpcJson.result ? Number.parseInt(rpcJson.result, 16) : null;
            metrics.rpcReachable = true;
            metrics.blockNumber = Number.isFinite(blockNumber) ? blockNumber : null;
          } else {
            metrics.rpcReachable = false;
          }

          const accRes = await DbClient.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM treasury_accounts WHERE company_id = $1 AND is_active = TRUE;`,
            [tenantId]
          );
          discoveredCount = Number.parseInt(accRes.rows[0]?.cnt ?? "0", 10) || 0;
          metrics.activeTreasuryAccounts = discoveredCount;
          summaryMessage =
            metrics.blockNumber !== undefined && metrics.blockNumber !== null
              ? `Polled ${appTypeUpper} at block #${metrics.blockNumber}; verified ${discoveredCount} active treasury accounts.`
              : `Polled ${appTypeUpper}; verified ${discoveredCount} active treasury accounts.`;
        } else if (CONNECTOR_MAP.has(canonicalApp)) {
          // Connector health & domain-scoped tenant discovery handler
          const spec = CONNECTOR_MAP.get(canonicalApp)!;
          const connRecord = await getStoredConnectorToken(tenantId, canonicalApp);
          const connConfig = extractEffectiveConfig(connRecord);
          metrics.connectorConfigured = Boolean(connRecord);

          const healthUrl =
            connConfig.baseUrl ||
            connConfig.endpointUrl ||
            connConfig.webhookUrl ||
            connConfig.serverUrl ||
            connConfig.irisApiBaseUrl ||
            "";
          if (connRecord && healthUrl) {
            await assertSafeExternalUrl(healthUrl);
            const healthRes = await fetch(healthUrl, {
              method: "HEAD",
              redirect: "manual",
              signal: AbortSignal.timeout(5_000),
            });
            assertNoRedirect(healthRes, `${canonicalApp} connector health check`);
            metrics.healthHttpStatus = healthRes.status;
            metrics.connectorReachable = healthRes.status < 500;
          }

          if (spec.category === "ERP") {
            const liabRes = await DbClient.query<{ cnt: string }>(
              `SELECT COUNT(*)::text AS cnt
               FROM account_liabilities
               WHERE company_id = $1 AND status IN ('SCHEDULED', 'AWAITING_APPROVAL');`,
              [tenantId]
            );
            discoveredCount = Number.parseInt(liabRes.rows[0]?.cnt ?? "0", 10) || 0;
            metrics.activeLiabilities = discoveredCount;
          } else if (spec.category === "BANKING_FIAT" || spec.category === "PAYMENT_INFRA") {
            const [accRes, liabRes] = await Promise.all([
              DbClient.query<{ cnt: string }>(
                `SELECT COUNT(*)::text AS cnt FROM treasury_accounts WHERE company_id = $1 AND is_active = TRUE;`,
                [tenantId]
              ),
              DbClient.query<{ cnt: string }>(
                `SELECT COUNT(*)::text AS cnt FROM account_liabilities WHERE company_id = $1 AND status IN ('SCHEDULED', 'AWAITING_APPROVAL');`,
                [tenantId]
              ),
            ]);
            const accountsCount = Number.parseInt(accRes.rows[0]?.cnt ?? "0", 10) || 0;
            const liabilitiesCount = Number.parseInt(liabRes.rows[0]?.cnt ?? "0", 10) || 0;
            discoveredCount = accountsCount + liabilitiesCount;
            metrics.activeTreasuryAccounts = accountsCount;
            metrics.activeLiabilities = liabilitiesCount;
          } else {
            const auditRes = await DbClient.query<{ cnt: string }>(
              `SELECT COUNT(*)::text AS cnt FROM account_agent_audit_log WHERE company_id = $1;`,
              [tenantId]
            );
            discoveredCount = Number.parseInt(auditRes.rows[0]?.cnt ?? "0", 10) || 0;
            metrics.auditEventsCount = discoveredCount;
          }

          summaryMessage = `Connector poll for ${canonicalApp} completed; discovered ${discoveredCount} tenant items.`;
        } else {
          // Default tenant liabilities & accounts refresh
          const [liabRes, accRes] = await Promise.all([
            DbClient.query<{ cnt: string }>(
              `SELECT COUNT(*)::text AS cnt
               FROM account_liabilities
               WHERE company_id = $1 AND status IN ('SCHEDULED', 'AWAITING_APPROVAL');`,
              [tenantId]
            ),
            DbClient.query<{ cnt: string }>(
              `SELECT COUNT(*)::text AS cnt
               FROM treasury_accounts
               WHERE company_id = $1 AND is_active = TRUE;`,
              [tenantId]
            ),
          ]);
          const liabilitiesCount = Number.parseInt(liabRes.rows[0]?.cnt ?? "0", 10) || 0;
          const accountsCount = Number.parseInt(accRes.rows[0]?.cnt ?? "0", 10) || 0;
          discoveredCount = liabilitiesCount;
          metrics.activeLiabilities = liabilitiesCount;
          metrics.activeTreasuryAccounts = accountsCount;
          summaryMessage = `Polling job for ${job.app_type} completed; discovered ${discoveredCount} active liabilities across ${accountsCount} accounts.`;
        }

        await PollingJobsRepo.completeJob(jobId, discoveredCount, nextPollAt, tenantId);

        const refreshed = await DbClient.query<PollingJobRecord & { status: string }>(
          `SELECT * FROM external_app_polling_jobs WHERE job_id = $1 AND company_id = $2 LIMIT 1;`,
          [jobId, tenantId]
        );
        const durationMs = Date.now() - startMs;

        sendJson(200, {
          success: true,
          data: {
            job: mapPollingJobRow(refreshed.rows[0]),
            discoveredCount,
            metrics,
            durationMs,
            message: summaryMessage,
          },
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Failed to run polling job.";
        if (job) {
          await PollingJobsRepo.failJob(jobId, msg, nextPollAt, tenantId).catch(() => undefined);
        }
        if (isSsrfBlockedError(err)) {
          sendSsrfBlocked(sendJson, err);
          return true;
        }
        sendJson(500, { success: false, error: "POLLING_RUN_FAILED", message: msg });
      }
      return true;
    }
  }

  return false;
};
