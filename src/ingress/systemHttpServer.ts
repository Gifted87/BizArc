/**
 * Physical Ingress HTTP REST & Webhook Server.
 * ============================================
 * Provides secure HTTP endpoints listening on TCP ports to wire physical triggers
 * (webhooks from ERPs/Gmail/Stripe, frontend onboarding wizard, admin ad-hoc payments,
 * SPRS decisions, ledger verification, and account management) directly into the
 * 5 Reactive State Machines and autonomous treasury engines.
 * 
 * Exposes all 12 Architectural Categories:
 *  1. Account Lifecycle & Management APIs
 *  2. SPRS, Governance & EIP-712 Signing APIs
 *  3. Operational State, Ledger & Hash-Chain Verification APIs
 *  4. Liabilities & Invoice Settlement APIs
 *  5. Vendor Master & Banking Profiles APIs
 *  6. Yield, Sweeps & Liquidity Management APIs
 *  7. Currency Swaps & Fiat Off-Ramping APIs
 *  8. Onboarding Wizard & Math Rules QA APIs
 *  9. ERP Synchronization & Model Context Protocol (MCP) APIs
 * 10. System Governance, Circuit Breakers & Policies APIs
 * 11. Authentication, Sessions & Roles APIs
 * 12. Webhooks & External Event Ingress APIs
 * 
 * Security Guardrails Enforced:
 * - CORS origin filtering restricted to configured enterprise frontend origins (no wildcard '*').
 * - API Key / Bearer token authentication required on all operational state mutation endpoints.
 * - EIP-712 cryptographic signature verification enforced on SPRS human approval decisions.
 * - Operators never need CLI commands; every single action and signing flow is API-accessible.
 */

import http, { IncomingMessage, ServerResponse } from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { keccak256, stringToHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ArcTransactionExecutor } from "../foundation/wallets/arcTransactionExecutor.js";
import { ARC_CONSTANTS } from "../foundation/arc/constants.js";
import { USDC_ABI } from "../foundation/usdc/usdcAbi.js";
import { encryptSecret, decryptSecret } from "../security/secretCipher.js";
import { verifyTotpCode } from "../security/totp.js";
import { TreasuryStateMachineOrchestrator } from "../orchestration/treasuryStateMachineOrchestrator.js";
import type { TreasuryDaemon } from "../daemon/treasuryDaemon.js";
import type { SwarmCoordinator } from "../agents/swarmCoordinator.js";
import { WebhookHandler } from "../foundation/events/webhookHandler.js";
import { dispatchDomainRoutes, type RouteContext } from "./routes/index.js";
import { TokenSwapService } from "../services/tokenSwapService.js";
import { FiatFundingService } from "../services/fiatFundingService.js";
import { LiabilitySettingsService } from "../services/liabilitySettingsService.js";
import { LiabilityManagementService } from "../services/liabilityManagementService.js";
import { ManualDisbursalService } from "../services/manualDisbursalService.js";
import { AccountFundingService } from "../services/accountFundingService.js";
import { UniversalPaymentRouter } from "../payments/universalPaymentRouter.js";
import { FiatPayoutRepo } from "../database/repos/fiatPayoutRepo.js";
import { AccountManagementService } from "../services/accountManagementService.js";
import { AccountIntelligenceService } from "../services/accountIntelligenceService.js";
import { UnifiedOperationalStateService } from "../services/unifiedOperationalStateService.js";
import { MathRulesQAEngine } from "../services/mathRulesQAEngine.js";
import { ProductionReadinessService } from "../services/productionReadinessService.js";
import { TenantPolicyManager } from "../config/tenantPolicyManager.js";
import { VendorMasterRepo } from "../database/repos/vendorMasterRepo.js";
import { VendorBankRepo } from "../database/repos/vendorBankRepo.js";
import { VendorLifecycleService } from "../services/vendorLifecycleService.js";
import { RecurringLiabilityService } from "../services/recurringLiabilityService.js";
import { PermissionRequestRepo, type PermissionRequestRecord } from "../database/repos/permissionRequestRepo.js";
import { MasterJournalRepo } from "../database/repos/masterJournalRepo.js";
import { AuditLogRepo } from "../database/repos/auditLogRepo.js";
import { WizardSessionRepo } from "../database/repos/wizardSessionRepo.js";
import { AuthorizationGate, DEFAULT_ADMIN_PRIVATE_KEY } from "../security/authorizationGate.js";
import { ErpSyncRepo } from "../database/repos/erpSyncRepo.js";
import { TenantOAuthRepo } from "../database/repos/tenantOAuthRepo.js";
import { McpAppConnector } from "../connectors/mcpAppConnector.js";
import { TreasuryAccountsRepo } from "../database/repos/treasuryAccountsRepo.js";
import { LiabilityRepo } from "../database/repos/liabilityRepo.js";
import { DynamicRecordsService } from "../records/dynamicRecordsService.js";
import { SiweNonceRepo } from "../database/repos/siweNonceRepo.js";
import { DiscoveryJobRepo } from "../database/repos/discoveryJobRepo.js";
import { AuthService } from "../services/authService.js";
import { TeamService } from "../services/teamService.js";
import { TenantApiKeyService } from "../services/tenantApiKeyService.js";
import { TenantRepo, TenantRecord } from "../database/repos/tenantRepo.js";
import { UserRepo, SafeUserRecord } from "../database/repos/userRepo.js";
import { TenantMembershipRepo, TenantRole } from "../database/repos/tenantMembershipRepo.js";
import { UserSessionRepo } from "../database/repos/userSessionRepo.js";
import { PasswordHasher } from "../security/passwordHasher.js";
import { LiabilityRadarService } from "../services/liabilityRadarService.js";
import { DisbursalRouterService } from "../services/disbursalRouterService.js";
import { UnifiedAssetAggregatorService, DataFeedError } from "../services/unifiedAssetAggregatorService.js";
import { PredictiveRefunderService } from "../services/predictiveRefunderService.js";
import { RecurringProposalRepo } from "../database/repos/recurringProposalRepo.js";
import { IntakeDiscoveryAgent } from "../services/intakeDiscoveryAgent.js";

export const DEFAULT_API_KEY = "bizarc_auth_token_live_2026";

const READ_ONLY_ROLES = new Set(["AUDITOR_VIEWER", "AUDITOR", "VIEWER"]);
const MUTATION_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const ALLOWED_MUTATION_ROLES = new Set([
  "OWNER",
  "CFO",
  "ADMIN",
  "TREASURY_OFFICER",
  "AP_SPECIALIST",
  "MASTER_ADMIN",
  "OPERATOR",
  "APPROVER",
  "API_SERVICE",
]);
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes

export interface SessionInfo {
  token: string;
  companyId: string;
  operatorId: string;
  role: string;
  permissions: string[];
  expiresAt: number;
}

export interface AuthContext {
  authenticated: boolean;
  error?: string;
  session?: SessionInfo;
  user?: SafeUserRecord;
  tenant?: TenantRecord;
  role?: string;
  permissions?: string[];
  isApiKey?: boolean;
}

export class SystemHttpServer {
  private server: http.Server | null = null;
  private orchestrator: TreasuryStateMachineOrchestrator;
  private swapService: TokenSwapService;
  private fiatFundingService: FiatFundingService;
  private liabilitySettingsService: LiabilitySettingsService;
  private liabilityManagementService: LiabilityManagementService;
  private manualDisbursalService: ManualDisbursalService;
  private accountFundingService: AccountFundingService;
  private accountManagementService: AccountManagementService;
  private accountIntelligenceService: AccountIntelligenceService;
  private unifiedOperationalStateService: UnifiedOperationalStateService;
  private productionReadinessService: ProductionReadinessService;
  private dynamicRecords: DynamicRecordsService;
  private mathEngine: MathRulesQAEngine;
  private liabilityRadarService: LiabilityRadarService;
  private disbursalRouterService: DisbursalRouterService;
  private unifiedAssetAggregatorService: UnifiedAssetAggregatorService;
  private predictiveRefunderService: PredictiveRefunderService;
  private daemon?: TreasuryDaemon;
  private swarm?: SwarmCoordinator;
  private sseClients: Set<{ res: ServerResponse; companyId?: string }> = new Set();
  private siweNonces: Map<string, { nonce: string; issuedAt: number; message: string }> = new Map();
  private oauthStates: Map<string, { companyId: string; provider: string; expiresAt: number }> = new Map();
  private readonly oauthStateSecret: string =
    process.env.OAUTH_STATE_SECRET ||
    process.env.BIZARC_API_KEY ||
    process.env.ADMIN_API_KEY ||
    crypto.randomBytes(32).toString("hex");
  private sessions: Map<string, SessionInfo> = new Map();
  private discoveryJobs: Map<string, {
    jobId: string;
    companyId: string;
    status: "PENDING" | "RUNNING" | "COMPLETED" | "FAILED";
    progress: number;
    result?: any;
    error?: string;
    createdAt: number;
    completedAt?: number;
  }> = new Map();
  private port: number;
  private isListening = false;

  constructor(
    orchestrator?: TreasuryStateMachineOrchestrator,
    port = 3000,
    options?: { daemon?: TreasuryDaemon; swarm?: SwarmCoordinator }
  ) {
    this.orchestrator = orchestrator ?? new TreasuryStateMachineOrchestrator();
    this.daemon = options?.daemon;
    this.swarm = options?.swarm;
    this.swapService = new TokenSwapService();
    this.fiatFundingService = new FiatFundingService();
    this.liabilitySettingsService = new LiabilitySettingsService();
    this.liabilityManagementService = new LiabilityManagementService();
    this.manualDisbursalService = new ManualDisbursalService();
    this.accountFundingService = new AccountFundingService();
    this.accountManagementService = new AccountManagementService();
    this.accountIntelligenceService = new AccountIntelligenceService();
    this.unifiedOperationalStateService = new UnifiedOperationalStateService();
    this.productionReadinessService = new ProductionReadinessService();
    this.dynamicRecords = new DynamicRecordsService();
    this.mathEngine = MathRulesQAEngine.getInstance();
    this.liabilityRadarService = new LiabilityRadarService(this.accountIntelligenceService);
    this.disbursalRouterService = new DisbursalRouterService();
    this.unifiedAssetAggregatorService = new UnifiedAssetAggregatorService();
    this.predictiveRefunderService = new PredictiveRefunderService();
    this.port = port;
  }

  public setDaemon(daemon: TreasuryDaemon): void {
    this.daemon = daemon;
  }

  public getDaemon(): TreasuryDaemon | undefined {
    return this.daemon;
  }

  public setSwarm(swarm: SwarmCoordinator): void {
    this.swarm = swarm;
  }

  public getSwarm(): SwarmCoordinator | undefined {
    return this.swarm;
  }

  public broadcastSse(event: string, data: any, companyId?: string): void {
    this.broadcastSseEvent(event, data, companyId);
  }

  public broadcastSseEvent(eventType: string, data: any, companyId?: string): void {
    const targetCompanyId = companyId ?? data?.companyId ?? data?.company_id;
    const SYSTEM_LEVEL_EVENTS = new Set([
      "SYSTEM_HEARTBEAT",
      "CIRCUIT_BREAKER",
      "CIRCUIT_BREAKER_TRIPPED",
      "CIRCUIT_BREAKER_DISARMED",
      "circuit_breaker:tripped",
      "circuit_breaker:disarmed",
    ]);

    if (!targetCompanyId && !SYSTEM_LEVEL_EVENTS.has(eventType)) {
      console.warn(
        `[SystemHttpServer] Dropping unscoped non-system SSE broadcast for event '${eventType}' to prevent cross-tenant leakage.`
      );
      return;
    }

    const serializedData = JSON.stringify(data, (_key, value) => (typeof value === "bigint" ? value.toString() : value));
    const payload = `event: ${eventType}\ndata: ${serializedData}\n\n`;

    const deliver = (msg: string) => {
      for (const client of this.sseClients) {
        if (targetCompanyId && (!client.companyId || client.companyId !== targetCompanyId)) {
          continue;
        }
        try {
          client.res.write(msg);
        } catch {
          this.sseClients.delete(client);
        }
      }
    };

    deliver(payload);

    // Mirror uppercase/lowercase and semantic event aliases
    const aliasMap: Record<string, string> = {
      "BALANCE_MUTATED": "balance:mutated",
      "LIABILITY_MUTATED": "liability:mutated",
      "proposal:created": "sprs:created",
      "proposal:approved": "sprs:approved",
      "proposal:rejected": "sprs:rejected",
      "CIRCUIT_BREAKER_TRIPPED": "circuit_breaker:tripped",
      "CIRCUIT_BREAKER_DISARMED": "circuit_breaker:disarmed",
    };
    const mapped = aliasMap[eventType];
    if (mapped) {
      deliver(`event: ${mapped}\ndata: ${serializedData}\n\n`);
    }
  }

  public parseUsdcString(val: any, fieldName = "amountUsdc"): string {
    if (val === undefined || val === null || val === "") {
      throw new Error(`MISSING_PARAM: ${fieldName} is required.`);
    }
    const str = String(val).trim();
    if (!/^\d+(\.\d{1,6})?$/.test(str)) {
      throw new Error(`INVALID_DECIMAL: ${fieldName} must be a valid non-negative decimal string with up to 6 decimal places.`);
    }
    return str;
  }

  /**
   * Deterministically builds the EIP-712 signing typedData for an SPRS request
   * so GET /api/sprs/:id/signing-payload and POST /api/sprs/:id/decision always
   * produce the exact same EIP-712 digest (both DisbursalApproval and ActionAuthorization).
   */
  public async buildSprsSigningTypedData(
    sprs: PermissionRequestRecord,
    companyId?: string
  ): Promise<any> {
    const actionType = String(sprs.action_type || sprs.payload?.actionType || "DISBURSAL");
    const upperAction = actionType.toUpperCase();
    const isDisbursalVaultAction =
      upperAction.includes("DISBURS") ||
      upperAction.includes("PAYMENT") ||
      sprs.payload?.rail === "DISBURSAL_VAULT";

    let vendorAddress: string | undefined =
      sprs.payload?.vendorAddress ||
      sprs.payload?.vendor ||
      sprs.payload?.payoutAddress ||
      sprs.payload?.recipientAddress ||
      sprs.payload?.recipient ||
      sprs.payload?.intent?.payoutAddress ||
      sprs.payload?.intent?.recipientAddress ||
      sprs.payload?.counterparty_address;

    if (isDisbursalVaultAction && (!vendorAddress || !/^0x[0-9a-fA-F]{40}$/.test(vendorAddress))) {
      const vendorId = sprs.payload?.vendorId || sprs.payload?.intent?.vendorId;
      if (vendorId) {
        const vendorRecord = await VendorMasterRepo.getVendorById(
          vendorId,
          companyId || sprs.company_id
        ).catch(() => null);
        if (vendorRecord?.verified_payout_address) {
          vendorAddress = vendorRecord.verified_payout_address;
        }
      }
    }

    const nonce = BigInt(sprs.payload?.nonce ?? 0);
    const deadline = BigInt(
      sprs.payload?.deadline ??
        Math.floor(new Date(sprs.created_at || Date.now()).getTime() / 1000) + 86400
    );
    const amountUsdcFixed = Number(sprs.amount_usdc || 0).toFixed(6);

    if (isDisbursalVaultAction && vendorAddress && /^0x[0-9a-fA-F]{40}$/.test(vendorAddress)) {
      const rawIdem = sprs.payload?.idempotencyKey;
      const idempotencyKey: `0x${string}` =
        typeof rawIdem === "string" && /^0x[0-9a-fA-F]{64}$/.test(rawIdem)
          ? (rawIdem as `0x${string}`)
          : keccak256(
              stringToHex(
                String(
                  rawIdem ||
                    sprs.payload?.invoiceId ||
                    sprs.payload?.liabilityId ||
                    sprs.request_id
                )
              )
            );

      return AuthorizationGate.getDisbursalApprovalTypedData(
        {
          permissionRequestId: sprs.request_id,
          vendor: vendorAddress as `0x${string}`,
          amount: this.dynamicRecords.parseUsdcToRaw(amountUsdcFixed),
          idempotencyKey,
          nonce,
          deadline,
        },
        5042002,
        (process.env.DISBURSAL_VAULT_ADDRESS ||
          process.env.BIZARC_DISBURSAL_VAULT_ADDRESS) as `0x${string}` | undefined,
        { jsonSafe: true }
      );
    }

    return AuthorizationGate.getIntentAuthorizationTypedData(
      {
        permissionRequestId: sprs.request_id,
        actionType,
        accountId: sprs.payload?.accountId || sprs.payload?.intent?.primaryAccountId || "acc_primary",
        amountUsdc: amountUsdcFixed,
        nonce,
        deadline,
      },
      5042002,
      undefined,
      { jsonSafe: true }
    );
  }

  public getOrchestrator(): TreasuryStateMachineOrchestrator {
    return this.orchestrator;
  }

  public async start(): Promise<number> {
    if (this.isListening) return this.port;

    return new Promise((resolve, reject) => {
      this.server = http.createServer(async (req, res) => {
        try {
          await this.handleRequest(req, res);
        } catch (err: any) {
          this.sendJson(req, res, 500, { error: "INTERNAL_SERVER_ERROR", message: err.message });
        }
      });

      this.server.on("error", (err) => reject(err));

      this.server.listen(this.port, () => {
        this.isListening = true;
        const addr = this.server?.address();
        const actualPort = typeof addr === "object" && addr ? addr.port : this.port;
        this.port = actualPort;
        console.log(`[SystemHttpServer] Physical Ingress Server listening on http://localhost:${actualPort}`);
        resolve(actualPort);
      });
    });
  }

  public async stop(): Promise<void> {
    if (!this.server || !this.isListening) return;
    return new Promise((resolve) => {
      this.server?.close(() => {
        this.isListening = false;
        resolve();
      });
    });
  }

  private async parseRawAndJsonBody(req: IncomingMessage): Promise<{ rawBody: string; body: any }> {
    return new Promise((resolve, reject) => {
      let data = "";
      req.on("data", (chunk) => {
        data += chunk;
      });
      req.on("end", () => {
        if (!data) return resolve({ rawBody: "", body: {} });
        try {
          resolve({ rawBody: data, body: JSON.parse(data) });
        } catch {
          reject(new Error("INVALID_JSON_BODY"));
        }
      });
      req.on("error", (err) => reject(err));
    });
  }

  private async parseBody(req: IncomingMessage): Promise<any> {
    const { body } = await this.parseRawAndJsonBody(req);
    return body;
  }

  /**
   * Verifies incoming external webhook requests via:
   * 1. Valid Bearer / API key auth (for internal testing / simulation), OR
   * 2. Circle RSA/SHA256 signature via WebhookHandler.verifyCircleSignature, OR
   * 3. HMAC-SHA256 signature (x-webhook-signature / x-hub-signature-256 / x-bizarc-signature).
   */
  private async verifyWebhookRequest(
    req: IncomingMessage,
    rawBody: string,
    kind: "circle" | "bank" | "ingest"
  ): Promise<{ verified: boolean; auth?: AuthContext; method?: string; error?: string }> {
    // 1. Allow internal testing / simulation via standard Bearer / x-api-key auth
    const auth = await this.authenticate(req);
    if (auth.authenticated) {
      return { verified: true, auth, method: "BEARER" };
    }

    // 2. Circle RSA/SHA256 signature verification
    const circleSig = (req.headers["x-circle-signature"] || req.headers["circle-signature"]) as string | undefined;
    const circleKeyId = (req.headers["x-circle-key-id"] || req.headers["circle-key-id"]) as string | undefined;
    if (circleSig) {
      const publicKeyPem = process.env.CIRCLE_WEBHOOK_PUBLIC_KEY;
      if (
        publicKeyPem &&
        WebhookHandler.verifyCircleSignature({
          rawBody,
          signatureHeader: circleSig,
          keyIdHeader: circleKeyId,
          publicKeyPem,
        })
      ) {
        return { verified: true, method: "CIRCLE_RSA_SIGNATURE" };
      }

      // Also allow HMAC-SHA256 using CIRCLE_WEBHOOK_SECRET if configured
      const circleSecret = process.env.CIRCLE_WEBHOOK_SECRET || process.env.WEBHOOK_SECRET;
      if (circleSecret && this.verifyHmacSignature(rawBody, circleSig, circleSecret)) {
        return { verified: true, method: "CIRCLE_HMAC_SIGNATURE" };
      }

      return {
        verified: false,
        error: "Invalid Circle webhook cryptographic signature.",
      };
    }

    // 3. Generic HMAC-SHA256 signature verification (bank / ERP / inbound invoice webhooks)
    const hmacHeader = (
      req.headers["x-webhook-signature"] ||
      req.headers["x-hub-signature-256"] ||
      req.headers["x-bizarc-signature"]
    ) as string | undefined;

    if (hmacHeader) {
      const secret =
        (kind === "bank" ? process.env.BANK_WEBHOOK_SECRET : undefined) ||
        (kind === "ingest" ? process.env.INGEST_WEBHOOK_SECRET : undefined) ||
        (kind === "circle" ? process.env.CIRCLE_WEBHOOK_SECRET : undefined) ||
        process.env.WEBHOOK_SECRET;

      if (!secret) {
        return {
          verified: false,
          error: `Webhook HMAC secret is not configured for '${kind}' webhooks.`,
        };
      }

      if (this.verifyHmacSignature(rawBody, hmacHeader, secret)) {
        return { verified: true, method: "HMAC_SHA256" };
      }

      return {
        verified: false,
        error: "Invalid webhook HMAC-SHA256 signature.",
      };
    }

    return {
      verified: false,
      error: "Webhook authentication required. Provide a valid cryptographic signature header (x-circle-signature or x-webhook-signature) or Bearer token.",
    };
  }

  private verifyHmacSignature(rawBody: string, signatureHeader: string, secret: string): boolean {
    if (!secret) return false;
    try {
      const provided = signatureHeader.trim().replace(/^sha256=/i, "");
      const expectedHex = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
      const providedBuf = Buffer.from(provided, "utf8");
      const expectedBuf = Buffer.from(expectedHex, "utf8");
      if (providedBuf.length === expectedBuf.length && crypto.timingSafeEqual(providedBuf, expectedBuf)) {
        return true;
      }
      const expectedB64 = crypto.createHmac("sha256", secret).update(rawBody).digest("base64");
      const expectedB64Buf = Buffer.from(expectedB64, "utf8");
      return providedBuf.length === expectedB64Buf.length && crypto.timingSafeEqual(providedBuf, expectedB64Buf);
    } catch {
      return false;
    }
  }

  /**
   * Resolves and verifies tenant and treasury account ownership for external webhook ingress.
   * - Authenticated callers cannot spoof an arbitrary companyId unless MASTER_ADMIN / system admin,
   *   and any supplied accountId must exist and belong to the resolved tenant.
   * - Signed (Circle RSA / HMAC-SHA256) webhooks must supply a valid accountId before mutating
   *   balances or payouts; the account's canonical company_id becomes the authoritative tenant,
   *   and any mismatched companyId in the payload/query is rejected.
   */
  private async resolveWebhookTenantAndAccount(
    url: URL,
    body: any,
    verification: { verified: boolean; auth?: AuthContext; method?: string; error?: string },
    options: { requireAccountId: boolean }
  ): Promise<
    | { ok: true; companyId: string | undefined; accountId?: string }
    | { ok: false; status: number; error: string }
  > {
    const bodyCompanyId =
      typeof body?.companyId === "string" && body.companyId.trim() ? body.companyId.trim() : undefined;
    const dataCompanyId =
      typeof body?.data?.companyId === "string" && body.data.companyId.trim() ? body.data.companyId.trim() : undefined;
    const queryCompanyId = url.searchParams.get("companyId")?.trim() || undefined;

    const providedCompanyIds = [bodyCompanyId, dataCompanyId, queryCompanyId].filter((v): v is string => Boolean(v));
    if (new Set(providedCompanyIds).size > 1) {
      return {
        ok: false,
        status: 400,
        error: "VALIDATION_ERROR: Conflicting 'companyId' values supplied in webhook request.",
      };
    }
    const requestedCompanyId = providedCompanyIds[0];

    const rawBodyAccountId =
      typeof body?.accountId === "string" && body.accountId.trim() ? body.accountId.trim() : undefined;
    const rawDataAccountId =
      typeof body?.data?.accountId === "string" && body.data.accountId.trim() ? body.data.accountId.trim() : undefined;
    if (rawBodyAccountId && rawDataAccountId && rawBodyAccountId !== rawDataAccountId) {
      return {
        ok: false,
        status: 400,
        error: "VALIDATION_ERROR: Conflicting 'accountId' and 'data.accountId' values supplied in webhook request.",
      };
    }
    const accountId = rawBodyAccountId || rawDataAccountId;

    if (verification.auth?.authenticated) {
      const activeId = verification.auth.tenant?.tenant_id || verification.auth.session?.companyId || "default_org";
      const isSystemAdmin = verification.auth.role === "MASTER_ADMIN" || Boolean(verification.auth.user?.is_system_admin);

      if (requestedCompanyId && requestedCompanyId !== activeId && !isSystemAdmin) {
        return {
          ok: false,
          status: 403,
          error: `FORBIDDEN_TENANT_ACCESS: Cross-tenant access to '${requestedCompanyId}' is forbidden.`,
        };
      }

      const companyId = requestedCompanyId || activeId;

      if (options.requireAccountId && !accountId) {
        return {
          ok: false,
          status: 400,
          error: "VALIDATION_ERROR: 'accountId' is required.",
        };
      }

      if (accountId) {
        const acc = await TreasuryAccountsRepo.getAccountById(accountId);
        if (!acc) {
          return {
            ok: false,
            status: 404,
            error: `ACCOUNT_NOT_FOUND: Treasury account '${accountId}' does not exist.`,
          };
        }
        const accountCompanyId = acc.company_id || "default_org";
        if (accountCompanyId !== companyId) {
          return {
            ok: false,
            status: 403,
            error: `FORBIDDEN_ACCOUNT_ACCESS: Account '${accountId}' does not belong to tenant '${companyId}'.`,
          };
        }
      }

      return { ok: true, companyId, accountId };
    }

    if (options.requireAccountId && !accountId) {
      return {
        ok: false,
        status: 400,
        error: "VALIDATION_ERROR: 'accountId' is required for signed webhook reconciliation.",
      };
    }

    if (accountId) {
      const acc = await TreasuryAccountsRepo.getAccountById(accountId);
      if (!acc) {
        return {
          ok: false,
          status: 404,
          error: `ACCOUNT_NOT_FOUND: Treasury account '${accountId}' does not exist.`,
        };
      }
      const accountCompanyId = acc.company_id || "default_org";
      if (requestedCompanyId && requestedCompanyId !== accountCompanyId) {
        return {
          ok: false,
          status: 403,
          error: `FORBIDDEN_TENANT_ACCESS: Webhook companyId '${requestedCompanyId}' does not match account '${accountId}' tenant.`,
        };
      }
      return { ok: true, companyId: accountCompanyId, accountId };
    }

    return { ok: true, companyId: undefined, accountId: undefined };
  }

  /**
   * Enforces API key scope restrictions when a request is authenticated via a scoped tenant API key.
   */
  private isApiKeyAuthorized(scopes: string[] | undefined, method: string, pathname: string): boolean {
    if (!scopes || scopes.length === 0) return false;
    const normalized = scopes.map((s) => s.trim().toLowerCase());

    if (
      normalized.includes("*") ||
      normalized.includes("all") ||
      normalized.includes("admin") ||
      normalized.includes("admin:*")
    ) {
      return true;
    }

    // Allow self-introspection for any valid API key
    if ((pathname === "/api/auth/me" || pathname === "/api/v1/auth/me" || pathname === "/api/auth/session") && method === "GET") {
      return true;
    }

    const isRead = method === "GET" || method === "HEAD";
    const action = isRead ? "read" : "write";

    if (normalized.includes(`${action}:*`) || normalized.includes(action)) {
      return true;
    }

    const domains = new Set<string>();
    if (
      pathname.startsWith("/api/treasury") ||
      pathname.startsWith("/api/operational-state") ||
      pathname.startsWith("/api/accounts") ||
      pathname.startsWith("/api/yield") ||
      pathname.startsWith("/api/swaps") ||
      pathname.startsWith("/api/funding") ||
      pathname.startsWith("/api/payments") ||
      pathname.startsWith("/api/disbursal") ||
      pathname.startsWith("/api/events")
    ) {
      domains.add("treasury");
      if (pathname.startsWith("/api/accounts")) domains.add("accounts");
      if (pathname.startsWith("/api/yield")) domains.add("yield");
      if (pathname.startsWith("/api/swaps")) domains.add("swaps");
      if (pathname.startsWith("/api/payments") || pathname.startsWith("/api/disbursal")) domains.add("payments");
    } else if (
      pathname.startsWith("/api/liabilities") ||
      pathname.startsWith("/api/liability-proposals") ||
      pathname.startsWith("/api/invoices")
    ) {
      domains.add("liabilities");
    } else if (pathname.startsWith("/api/vendors")) {
      domains.add("vendors");
    } else if (pathname.startsWith("/api/rails")) {
      domains.add("payments");
      domains.add("rails");
      domains.add("treasury");
    } else if (
      pathname.startsWith("/api/journal") ||
      pathname.startsWith("/api/ledger") ||
      pathname.startsWith("/api/audit") ||
      pathname.startsWith("/api/notifications") ||
      pathname.startsWith("/api/v1/notifications")
    ) {
      domains.add("journal");
      domains.add("audit");
      domains.add("ledger");
      if (pathname.startsWith("/api/notifications") || pathname.startsWith("/api/v1/notifications")) {
        domains.add("notifications");
      }
    } else if (pathname.startsWith("/api/sprs")) {
      domains.add("sprs");
    } else if (
      pathname.startsWith("/api/governance") ||
      pathname.startsWith("/api/policies") ||
      pathname.startsWith("/api/contracts")
    ) {
      domains.add("governance");
      domains.add("policies");
      domains.add("contracts");
    } else if (
      pathname.startsWith("/api/swarm") ||
      pathname.startsWith("/api/agents") ||
      pathname.startsWith("/api/context") ||
      pathname.startsWith("/api/memory") ||
      pathname.startsWith("/api/orchestration") ||
      pathname.startsWith("/api/llm")
    ) {
      domains.add("swarm");
      domains.add("agents");
      const seg = pathname.split("/")[2];
      if (seg) domains.add(seg.toLowerCase());
    } else if (
      pathname.startsWith("/api/daemon") ||
      pathname.startsWith("/api/wallets") ||
      pathname.startsWith("/api/ops") ||
      pathname.startsWith("/api/system")
    ) {
      domains.add("operations");
      domains.add("ops");
      const seg = pathname.split("/")[2];
      if (seg) domains.add(seg.toLowerCase());
    } else if (pathname.startsWith("/api/integrations")) {
      domains.add("integrations");
    } else if (pathname.startsWith("/api/onboarding")) {
      domains.add("onboarding");
    } else if (
      pathname.startsWith("/api/team") ||
      pathname.startsWith("/api/teams") ||
      pathname.startsWith("/api/v1/team") ||
      pathname.startsWith("/api/v1/teams") ||
      pathname.startsWith("/api/tenants") ||
      pathname.startsWith("/api/v1/tenants") ||
      pathname.startsWith("/api/company") ||
      pathname.startsWith("/api/api-keys") ||
      pathname.startsWith("/api/v1/settings")
    ) {
      domains.add("team");
      domains.add("settings");
    } else {
      // Modular domain routes (e.g. /api/agents, /api/daemon, etc.)
      const seg = pathname.split("/")[2];
      if (seg) domains.add(seg.toLowerCase());
    }

    for (const domain of domains) {
      if (
        normalized.includes(`${action}:${domain}`) ||
        normalized.includes(`${domain}:${action}`) ||
        normalized.includes(`${domain}:*`) ||
        normalized.includes(domain)
      ) {
        return true;
      }
    }

    return false;
  }

  /**
   * Evaluates incoming request origin against configured allowed CORS origins.
   * Eliminates wildcard '*' vulnerability.
   */
  private getAllowedOrigin(req: IncomingMessage): string | null {
    const origin = req.headers.origin;
    const allowedEnv = process.env.ALLOWED_ORIGINS || "http://localhost:5173,http://localhost:3000,https://bizarc.io";
    const allowedList = allowedEnv.split(",").map((s) => s.trim().toLowerCase());

    if (!origin) {
      return allowedList[0] || "http://localhost:5173";
    }

    if (allowedList.includes(origin.toLowerCase())) {
      return origin;
    }

    return null;
  }

  private sendJson(req: IncomingMessage, res: ServerResponse, status: number, body: any) {
    const allowedOrigin = this.getAllowedOrigin(req);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, x-api-key",
      "Vary": "Origin",
    };

    if (allowedOrigin) {
      headers["Access-Control-Allow-Origin"] = allowedOrigin;
      headers["Access-Control-Allow-Credentials"] = "true";
    }

    res.writeHead(status, headers);
    const serialized = JSON.stringify(
      body,
      (_key, value) => (typeof value === "bigint" ? value.toString() : value),
      2
    );
    res.end(serialized);
  }

  private generateOAuthState(companyId: string, provider: string): string {
    const now = Date.now();
    // Prune expired state nonces opportunistically
    for (const [key, entry] of this.oauthStates.entries()) {
      if (entry.expiresAt <= now) {
        this.oauthStates.delete(key);
      }
    }
    const nonce = crypto.randomBytes(16).toString("hex");
    const expiresAt = now + OAUTH_STATE_TTL_MS;
    const normalizedProvider = String(provider || "GOOGLE_WORKSPACE").trim().toUpperCase();
    this.oauthStates.set(nonce, { companyId, provider: normalizedProvider, expiresAt });

    const payloadB64 = Buffer.from(
      JSON.stringify({ companyId, provider: normalizedProvider, nonce, exp: expiresAt }),
      "utf8"
    ).toString("base64url");
    const sig = crypto
      .createHmac("sha256", this.oauthStateSecret)
      .update(payloadB64)
      .digest("base64url");
    return `${payloadB64}.${sig}`;
  }

  private verifyOAuthState(state: string): {
    valid: boolean;
    companyId?: string;
    provider?: string;
    error?: string;
  } {
    if (!state || typeof state !== "string") {
      return { valid: false, error: "Missing OAuth state parameter." };
    }
    const dotIdx = state.indexOf(".");
    if (dotIdx <= 0 || dotIdx === state.length - 1) {
      return { valid: false, error: "Malformed OAuth state token." };
    }
    const payloadB64 = state.slice(0, dotIdx);
    const providedSig = state.slice(dotIdx + 1);
    const expectedSig = crypto
      .createHmac("sha256", this.oauthStateSecret)
      .update(payloadB64)
      .digest("base64url");

    const providedBuf = Buffer.from(providedSig, "utf8");
    const expectedBuf = Buffer.from(expectedSig, "utf8");
    if (
      providedBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(providedBuf, expectedBuf)
    ) {
      return { valid: false, error: "Invalid OAuth state signature." };
    }

    let parsed: { companyId?: string; provider?: string; nonce?: string; exp?: number };
    try {
      parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    } catch {
      return { valid: false, error: "Corrupted OAuth state payload." };
    }

    if (!parsed.companyId || !parsed.nonce || typeof parsed.exp !== "number") {
      return { valid: false, error: "Incomplete OAuth state payload." };
    }
    if (parsed.exp <= Date.now()) {
      this.oauthStates.delete(parsed.nonce);
      return { valid: false, error: "OAuth state token has expired." };
    }

    const stored = this.oauthStates.get(parsed.nonce);
    if (!stored || stored.expiresAt <= Date.now() || stored.companyId !== parsed.companyId) {
      this.oauthStates.delete(parsed.nonce);
      return { valid: false, error: "OAuth state nonce is invalid, expired, or already consumed." };
    }

    // Consume nonce (single-use)
    this.oauthStates.delete(parsed.nonce);
    return {
      valid: true,
      companyId: stored.companyId,
      provider: stored.provider,
    };
  }

  /**
   * Ingress Authentication Gatekeeper:
   * Validates Scoped Tenant API Keys, Persistent Database User Sessions, Master API Key,
   * or legacy in-memory sessions against configured credentials.
   */
  private async authenticate(req: IncomingMessage, overrideToken?: string): Promise<AuthContext> {
    const isProduction = process.env.NODE_ENV === "production";
    const configuredKey =
      process.env.BIZARC_API_KEY ||
      process.env.ADMIN_API_KEY ||
      (isProduction ? undefined : DEFAULT_API_KEY);

    const authHeader = req.headers.authorization;
    const apiKeyHeader = req.headers["x-api-key"] as string | undefined;

    let token: string | undefined = overrideToken?.trim() || undefined;
    if (!token && authHeader && authHeader.startsWith("Bearer ")) {
      token = authHeader.slice(7).trim();
    } else if (!token && apiKeyHeader) {
      token = apiKeyHeader.trim();
    }

    if (!token) {
      return {
        authenticated: false,
        error: "Missing API key or session token. Provide 'Authorization: Bearer <token>' or 'x-api-key: <key>'.",
      };
    }

    // 1. Scoped Tenant API Key verification (e.g. biz_live_...)
    if (token.startsWith("biz_")) {
      const apiKeyResult = await TenantApiKeyService.verifyApiKey(token);
      if (apiKeyResult) {
        const { apiKey, tenant } = apiKeyResult;
        return {
          authenticated: true,
          tenant,
          role: "API_SERVICE",
          permissions: apiKey.scopes,
          isApiKey: true,
          session: {
            token,
            companyId: tenant.tenant_id,
            operatorId: apiKey.name,
            role: "API_SERVICE",
            permissions: apiKey.scopes,
            expiresAt: apiKey.expires_at ? new Date(apiKey.expires_at).getTime() : Date.now() + 86400000,
          },
        };
      }
    }

    // 2. Persistent Database-Backed Session verification (e.g. session_user_... or raw 32+ char token)
    if (token.startsWith("session_user_") || token.startsWith("tok_") || token.length >= 32) {
      const populated = await AuthService.validateSession(token);
      if (populated) {
        return {
          authenticated: true,
          user: populated.user,
          tenant: populated.tenant,
          role: populated.role,
          permissions: populated.permissions,
          session: {
            token,
            companyId: populated.tenant.tenant_id,
            operatorId: populated.user.user_id,
            role: populated.role,
            permissions: populated.permissions,
            expiresAt: new Date(populated.session.expires_at).getTime(),
          },
        };
      }
    }

    // 3. Legacy master API key verification (DEFAULT_API_KEY strictly rejected in production)
    if (configuredKey && !(isProduction && token === DEFAULT_API_KEY) && token === configuredKey) {
      return {
        authenticated: true,
        role: "MASTER_ADMIN",
        permissions: ["ALL"],
        session: {
          token,
          companyId: "default_org",
          operatorId: "master_admin",
          role: "MASTER_ADMIN",
          permissions: ["ALL"],
          expiresAt: Date.now() + 86400000,
        },
      };
    }

    // 4. Legacy in-memory session verification
    if (this.sessions.has(token)) {
      const sess = this.sessions.get(token)!;
      if (sess.expiresAt > Date.now()) {
        return {
          authenticated: true,
          session: sess,
          role: sess.role,
          permissions: sess.permissions,
        };
      }
      this.sessions.delete(token);
    }

    return {
      authenticated: false,
      error: "Invalid or expired API key / session token.",
    };
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = url.pathname;
    const method = req.method?.toUpperCase();

    if (method === "OPTIONS") {
      const allowedOrigin = this.getAllowedOrigin(req);
      const headers: Record<string, string> = {
        "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization, x-api-key",
        "Vary": "Origin",
      };
      if (allowedOrigin) {
        headers["Access-Control-Allow-Origin"] = allowedOrigin;
        headers["Access-Control-Allow-Credentials"] = "true";
      }
      res.writeHead(204, headers);
      res.end();
      return;
    }

    // Public Endpoint: Health Check Probe with Operational Health State
    if (pathname === "/api/health" && method === "GET") {
      const isTripped = ProductionReadinessService.isCircuitBreakerActive();
      return this.sendJson(req, res, 200, {
        status: isTripped ? "DEGRADED" : "HEALTHY",
        uptime: process.uptime(),
        circuitBreaker: {
          tripped: isTripped,
          status: isTripped ? "HALTED" : "ARMED",
        },
        dependencies: {
          database: "CONNECTED",
          blockchainRpc: "CONNECTED",
          circleGateway: "READY",
        },
        timestamp: new Date().toISOString(),
      });
    }

    // Real-Time Push Stream: Server-Sent Events (SSE) — Authenticated & Tenant-Scoped
    if ((pathname === "/api/events" || pathname === "/api/v1/events") && method === "GET") {
      const queryToken = url.searchParams.get("token") || undefined;
      const sseAuth = await this.authenticate(req, queryToken);

      if (!sseAuth.authenticated && process.env.ALLOW_PUBLIC_SSE !== "true") {
        return this.sendJson(req, res, 401, {
          error: "UNAUTHORIZED",
          message: sseAuth.error || "Authentication required for SSE stream. Provide ?token=<token> or Authorization header.",
        });
      }

      let clientCompanyId: string | undefined;
      if (sseAuth.authenticated) {
        if (sseAuth.role === "MASTER_ADMIN" || sseAuth.user?.is_system_admin) {
          clientCompanyId = url.searchParams.get("companyId") || undefined;
        } else {
          clientCompanyId = sseAuth.tenant?.tenant_id || sseAuth.session?.companyId || "default_org";
        }
      } else {
        clientCompanyId = url.searchParams.get("companyId") || undefined;
      }

      const allowedOrigin = this.getAllowedOrigin(req);
      const headers: Record<string, string> = {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        "Connection": "keep-alive",
        "Vary": "Origin",
      };
      if (allowedOrigin) {
        headers["Access-Control-Allow-Origin"] = allowedOrigin;
        headers["Access-Control-Allow-Credentials"] = "true";
      }
      res.writeHead(200, headers);
      res.write(
        `event: connected\ndata: ${JSON.stringify({
          message: "Connected to BizArc Realtime Stream",
          companyId: clientCompanyId ?? "*",
          timestamp: Date.now(),
        })}\n\n`
      );
      const client = { res, companyId: clientCompanyId };
      this.sseClients.add(client);

      req.on("close", () => {
        this.sseClients.delete(client);
      });
      return;
    }

    // Legacy /api/system/network handler removed so opsRoutes.ts serves live latency diagnostics

    // Authorized Approver Addresses
    if ((pathname === "/api/approvers" || pathname === "/api/v1/approvers") && method === "GET") {
      const defaultDevAddress = privateKeyToAccount(DEFAULT_ADMIN_PRIVATE_KEY).address.toLowerCase();
      const rawAddresses = AuthorizationGate.getAuthorizedAdminAddresses();
      const normalizedAddresses = Array.from(
        new Set(
          rawAddresses.map((entry) => {
            const trimmed = entry.trim();
            if (trimmed.startsWith("0x") && trimmed.length === 66) {
              try {
                return privateKeyToAccount(trimmed as `0x${string}`).address.toLowerCase();
              } catch {
                return trimmed.toLowerCase();
              }
            }
            return trimmed.toLowerCase();
          })
        )
      );
      return this.sendJson(
        req,
        res,
        200,
        normalizedAddresses.map((addr) => ({
          address: addr,
          label: addr === defaultDevAddress ? "Default Approver (Development)" : "Enterprise Signer",
          isCurrentSigner: true,
        }))
      );
    }

    // Role-Permission Matrix (aligned with real DB roles)
    if ((pathname === "/api/team/roles" || pathname === "/api/v1/teams/roles") && method === "GET") {
      return this.sendJson(req, res, 200, [
        { role: "OWNER", description: "Full organization ownership, signer, team management, and governance.", permissions: TenantMembershipRepo.ROLE_PERMISSIONS.OWNER },
        { role: "CFO", description: "Financial executive, authorized EIP-712 signer on SPRS and policy governance.", permissions: TenantMembershipRepo.ROLE_PERMISSIONS.CFO },
        { role: "TREASURY_OFFICER", description: "Treasury operations, account management, yield sweeps, and liabilities.", permissions: TenantMembershipRepo.ROLE_PERMISSIONS.TREASURY_OFFICER },
        { role: "AP_SPECIALIST", description: "Accounts payable specialist for liabilities, invoices, and vendor management.", permissions: TenantMembershipRepo.ROLE_PERMISSIONS.AP_SPECIALIST },
        { role: "AUDITOR_VIEWER", description: "Read-only access to treasury balances, master journal, and audit logs.", permissions: TenantMembershipRepo.ROLE_PERMISSIONS.AUDITOR_VIEWER },
        { role: "API_SERVICE", description: "Scoped machine-to-machine API key identity for programmatic integrations.", permissions: ["read:treasury", "write:liabilities", "read:journal"] },
      ]);
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // NEW ENTERPRISE MULTI-TENANT AUTHENTICATION (PUBLIC ENDPOINTS)
    // ─────────────────────────────────────────────────────────────────────────────
    if ((pathname === "/api/auth/signup" || pathname === "/api/v1/auth/signup") && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const result = await AuthService.signUp({
          email: body.email,
          password: body.password,
          fullName: body.fullName || body.name,
          companyName: body.companyName || body.company,
          slug: body.slug,
          country: body.country,
        });
        return this.sendJson(req, res, 201, {
          success: true,
          ...result,
          message: result.verificationEmailSent
            ? "Account created. Check your email for a verification link before signing in."
            : "Account created, but the verification email could not be delivered. Request a new link from the verification page.",
        });
      } catch (err: any) {
        const status = String(err?.message || "").startsWith("EMAIL_DELIVERY_NOT_CONFIGURED") ? 503 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if ((pathname === "/api/auth/verify-email" || pathname === "/api/v1/auth/verify-email") && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const verified = await AuthService.verifyEmail(body.token);
        if (!verified) {
          return this.sendJson(req, res, 400, {
            success: false,
            error: "INVALID_OR_EXPIRED_TOKEN",
            message: "This verification link is invalid, expired, or has already been used.",
          });
        }
        return this.sendJson(req, res, 200, { success: true, message: "Email verified. You can now sign in." });
      } catch (err: any) {
        return this.sendJson(req, res, 400, { success: false, error: err.message || "Email verification failed." });
      }
    }

    if ((pathname === "/api/auth/resend-verification" || pathname === "/api/v1/auth/resend-verification") && method === "POST") {
      const body = await this.parseBody(req);
      await AuthService.resendVerification(body.email || "");
      return this.sendJson(req, res, 200, {
        success: true,
        message: "If the address belongs to an unverified account, a verification link will be sent.",
      });
    }

    if ((pathname === "/api/auth/forgot-password" || pathname === "/api/v1/auth/forgot-password") && method === "POST") {
      const body = await this.parseBody(req);
      await AuthService.requestPasswordReset(body.email || "");
      return this.sendJson(req, res, 200, {
        success: true,
        message: "If an account exists for that address, password reset instructions will be sent.",
      });
    }

    if ((pathname === "/api/auth/reset-password" || pathname === "/api/v1/auth/reset-password") && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const reset = await AuthService.resetPassword(body.token, body.password || body.newPassword);
        if (!reset) {
          return this.sendJson(req, res, 400, {
            success: false,
            error: "INVALID_OR_EXPIRED_TOKEN",
            message: "This password reset link is invalid, expired, or has already been used.",
          });
        }
        return this.sendJson(req, res, 200, {
          success: true,
          message: "Password updated. Sign in again with your new password.",
        });
      } catch (err: any) {
        const message = err?.message || "Password reset failed.";
        return this.sendJson(req, res, 400, { success: false, error: message });
      }
    }

    if ((pathname === "/api/auth/signin" || pathname === "/api/auth/login" || pathname === "/api/v1/auth/login") && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const result = await AuthService.login({
          email: body.email,
          password: body.password,
          mfaCode: body.mfaCode || body.totpCode || body.code,
          userAgent: req.headers["user-agent"],
          ipAddress: req.socket.remoteAddress,
        });
        return this.sendJson(req, res, 200, {
          success: true,
          token: result.sessionToken,
          session: result.sessionToken,
          ...result,
        });
      } catch (err: any) {
        const msg = err?.message || "";
        if (typeof msg === "string" && msg.startsWith("MFA_REQUIRED")) {
          return this.sendJson(req, res, 401, {
            success: false,
            mfaRequired: true,
            error: "MFA_REQUIRED",
            message: msg,
          });
        }
        if (typeof msg === "string" && msg.startsWith("EMAIL_NOT_VERIFIED")) {
          return this.sendJson(req, res, 403, {
            success: false,
            error: "EMAIL_NOT_VERIFIED",
            message: msg,
          });
        }
        if (typeof msg === "string" && msg.startsWith("INVALID_MFA_CODE")) {
          return this.sendJson(req, res, 401, {
            success: false,
            mfaRequired: true,
            error: "INVALID_MFA_CODE",
            message: msg,
          });
        }
        return this.sendJson(req, res, 401, { success: false, error: err.message });
      }
    }

    // SIWE (Sign-In with Ethereum): Issue Nonce
    if (pathname === "/api/auth/wallet/nonce" && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const address = body.address?.toLowerCase();
        if (!address || !address.startsWith("0x") || address.length !== 42) {
          return this.sendJson(req, res, 400, { error: "INVALID_PARAM", message: "A valid 'address' (0x...) is required." });
        }
        const issuedAt = Date.now();
        const nonce = crypto.randomBytes(16).toString("hex");
        const message = `${address} wants you to sign in with your Ethereum account to BizArc Autonomous Treasury.\n\nNonce: ${nonce}\nIssued At: ${new Date(issuedAt).toISOString()}`;
        this.siweNonces.set(address, { nonce, issuedAt, message });
        await SiweNonceRepo.saveNonce(address, nonce, message).catch(() => {});
        return this.sendJson(req, res, 200, { nonce, message });
      } catch (err: any) {
        return this.sendJson(req, res, 400, { error: "NONCE_GENERATION_FAILED", message: err.message });
      }
    }

    // SIWE (Sign-In with Ethereum): Verify Signature & Issue Session
    if (pathname === "/api/auth/wallet/verify" && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const address = body.address?.toLowerCase();
        const signature = body.signature;
        if (!address || !signature) {
          return this.sendJson(req, res, 400, { error: "INVALID_PARAM", message: "'address' and 'signature' are required." });
        }
        let entry = this.siweNonces.get(address);
        if (!entry) {
          const dbEntry = await SiweNonceRepo.getNonce(address).catch(() => null);
          if (dbEntry) {
            entry = { nonce: dbEntry.nonce, issuedAt: dbEntry.issued_at.getTime(), message: dbEntry.message };
          }
        }
        if (!entry || Date.now() - entry.issuedAt > 5 * 60 * 1000) {
          return this.sendJson(req, res, 401, { error: "NONCE_EXPIRED", message: "SIWE nonce has expired or is invalid. Please request a new nonce." });
        }
        const message = (body.message && body.message.includes(entry.nonce)) ? body.message : entry.message;

        const isValid = await AuthorizationGate.verifyMessageSignature({
          message,
          signature,
          expectedAddress: address,
        });

        if (!isValid) {
          return this.sendJson(req, res, 401, { error: "INVALID_SIGNATURE", message: "Cryptographic signature verification failed." });
        }

        const authorizedApprovers = AuthorizationGate.getAuthorizedAdminAddresses().map((a) => a.toLowerCase());
        const isApprover = authorizedApprovers.includes(address.toLowerCase());
        const role: TenantRole = isApprover ? "CFO" : "TREASURY_OFFICER";

        const email = `${address.slice(0, 10)}@wallet.bizarc.local`;
        let user = await UserRepo.getUserByEmail(email);

        if (user && !user.email_verified) {
          return this.sendJson(req, res, 403, {
            success: false,
            error: "EMAIL_NOT_VERIFIED",
            message: "Verify the email address on this account before signing in with a wallet.",
          });
        }

        if (user && user.mfa_enabled && user.mfa_secret) {
          const rawCode = body.mfaCode || body.totpCode || body.code;
          const mfaCode =
            typeof rawCode === "string" || typeof rawCode === "number"
              ? String(rawCode).trim()
              : "";
          if (!mfaCode) {
            return this.sendJson(req, res, 401, {
              success: false,
              error: "MFA_REQUIRED",
              mfaRequired: true,
              message: "Two-factor authenticator code required to complete wallet sign-in.",
            });
          }

          let mfaValid = false;
          try {
            mfaValid = verifyTotpCode(decryptSecret(user.mfa_secret), mfaCode, 1);
          } catch {
            mfaValid = false;
          }
          if (!mfaValid) {
            return this.sendJson(req, res, 401, {
              success: false,
              error: "INVALID_MFA_CODE",
              mfaRequired: true,
              message: "Invalid or expired two-factor authenticator code.",
            });
          }
        }

        this.siweNonces.delete(address);
        await SiweNonceRepo.consumeNonce(address).catch(() => {});

        let tenant = (await TenantRepo.getTenantById("default_org")) || (await TenantRepo.getTenantBySlug("corp"));
        if (!tenant) {
          tenant = await TenantRepo.createTenant({ name: "Primary Treasury", slug: "primary-treasury" });
        }

        if (!user) {
          user = await UserRepo.createUser({
            email,
            full_name: `Wallet Signer (${address.slice(0, 6)}...${address.slice(-4)})`,
            password_hash: "WALLET_AUTH_NO_PASSWORD",
          });
          await TenantMembershipRepo.addMember({
            user_id: user.user_id,
            tenant_id: tenant.tenant_id,
            role,
          });
        }

        const sessionToken = PasswordHasher.generateSecureToken("session_user", 32);
        const tokenHash = PasswordHasher.hashToken(sessionToken);
        const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
        await UserSessionRepo.createSession({
          user_id: user.user_id,
          active_tenant_id: tenant.tenant_id,
          token_hash: tokenHash,
          expires_at: expiresAt,
        });

        return this.sendJson(req, res, 200, {
          success: true,
          session: sessionToken,
          token: sessionToken,
          role,
          user: UserRepo.toSafeUser(user),
          company: tenant,
          tenant,
        });
      } catch (err: any) {
        return this.sendJson(req, res, 400, { error: "WALLET_VERIFICATION_FAILED", message: err.message });
      }
    }

    if ((pathname === "/api/auth/invites/accept" || pathname === "/api/team/invites/accept" || pathname === "/api/v1/teams/invitations/accept") && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const result = await TeamService.acceptInvitation({
          rawToken: body.token,
          password: body.password,
          fullName: body.fullName,
        });
        return this.sendJson(req, res, 200, { success: true, ...result });
      } catch (err: any) {
        return this.sendJson(req, res, 400, { success: false, error: err.message });
      }
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // CATEGORY 11: AUTHENTICATION, SESSIONS & ROLES (PUBLIC LOGIN / EXCHANGE)
    // ─────────────────────────────────────────────────────────────────────────────
    if (pathname === "/api/auth/session" && method === "POST") {
      if (process.env.NODE_ENV === "production") {
        return this.sendJson(req, res, 403, {
          success: false,
          error: "FORBIDDEN_IN_PRODUCTION",
          message: "Development session minting via POST /api/auth/session is disabled in production.",
        });
      }
      const body = await this.parseBody(req);
      const configuredKey =
        process.env.BIZARC_API_KEY ||
        process.env.ADMIN_API_KEY ||
        DEFAULT_API_KEY;

      const apiKey = body.apiKey || req.headers["x-api-key"];
      if (!apiKey || apiKey !== configuredKey) {
        return this.sendJson(req, res, 401, {
          success: false,
          error: "INVALID_CREDENTIALS",
          message: "A valid corporate master API key is required to establish a session.",
        });
      }

      const sessionToken = `session_sec_${crypto.randomBytes(24).toString("hex")}`;
      const expiresAt = Date.now() + 24 * 3600 * 1000; // 24 hours
      const sessionInfo: SessionInfo = {
        token: sessionToken,
        companyId: body.companyId || "default_org",
        operatorId: body.operatorId || "cfo_operator",
        role: body.role || "TREASURY_OFFICER",
        permissions: [
          "SPRS_DECIDE",
          "SWEEP_EXECUTE",
          "DISBURSAL_MANUAL",
          "ACCOUNTS_MANAGE",
          "LIABILITIES_MANAGE",
          "GOVERNANCE_CONTROL",
          "LEDGER_VERIFY",
        ],
        expiresAt,
      };

      this.sessions.set(sessionToken, sessionInfo);

      return this.sendJson(req, res, 200, {
        success: true,
        session: {
          token: sessionToken,
          expiresAt: new Date(expiresAt).toISOString(),
          user: {
            companyId: sessionInfo.companyId,
            operatorId: sessionInfo.operatorId,
            role: sessionInfo.role,
            permissions: sessionInfo.permissions,
          },
        },
      });
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // PRE-BEARER EXTERNAL INGRESS: OAUTH CALLBACK & SIGNED WEBHOOKS
    // ─────────────────────────────────────────────────────────────────────────────
    if (pathname === "/api/integrations/oauth/callback" && (method === "GET" || method === "POST")) {
      try {
        const body = method === "POST" ? await this.parseBody(req).catch(() => ({})) : {};
        const code = url.searchParams.get("code") || body.code;
        const rawState = url.searchParams.get("state") || body.state;

        if (!rawState) {
          return this.sendJson(req, res, 400, {
            success: false,
            error: "MISSING_OAUTH_STATE",
            message: "Missing required signed OAuth 'state' nonce.",
          });
        }

        const stateVerification = this.verifyOAuthState(String(rawState));
        if (!stateVerification.valid || !stateVerification.companyId) {
          return this.sendJson(req, res, 403, {
            success: false,
            error: "INVALID_OAUTH_STATE",
            message: stateVerification.error || "Invalid or expired OAuth state nonce.",
          });
        }

        const companyId = stateVerification.companyId;
        const optionalAuth = await this.authenticate(req);
        if (optionalAuth.authenticated && optionalAuth.role !== "MASTER_ADMIN" && !optionalAuth.user?.is_system_admin) {
          const authCompanyId = optionalAuth.tenant?.tenant_id || optionalAuth.session?.companyId;
          if (authCompanyId && authCompanyId !== companyId) {
            return this.sendJson(req, res, 403, {
              success: false,
              error: "FORBIDDEN_TENANT_MISMATCH",
              message: "Authenticated tenant does not match signed OAuth state.",
            });
          }
        }

        const requestedProvider = url.searchParams.get("provider") || body.provider;
        const provider = requestedProvider || stateVerification.provider || "GOOGLE_WORKSPACE";
        if (
          requestedProvider &&
          stateVerification.provider &&
          String(requestedProvider).trim().toUpperCase() !== stateVerification.provider
        ) {
          return this.sendJson(req, res, 403, {
            success: false,
            error: "OAUTH_PROVIDER_MISMATCH",
            message: "Requested OAuth provider does not match signed OAuth state.",
          });
        }

        if (!code) {
          return this.sendJson(req, res, 400, { success: false, error: "Missing authorization 'code'." });
        }

        const providerKey = String(provider).trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_");
        const providerOAuthMap: Record<string, { tokenUrl?: string; clientId?: string; clientSecret?: string }> = {
          GOOGLE_WORKSPACE: {
            tokenUrl: process.env.GOOGLE_OAUTH_TOKEN_URL || "https://oauth2.googleapis.com/token",
            clientId: process.env.GOOGLE_CLIENT_ID || process.env.GOOGLE_WORKSPACE_CLIENT_ID,
            clientSecret: process.env.GOOGLE_CLIENT_SECRET || process.env.GOOGLE_WORKSPACE_CLIENT_SECRET,
          },
          GOOGLE: {
            tokenUrl: process.env.GOOGLE_OAUTH_TOKEN_URL || "https://oauth2.googleapis.com/token",
            clientId: process.env.GOOGLE_CLIENT_ID || process.env.GOOGLE_WORKSPACE_CLIENT_ID,
            clientSecret: process.env.GOOGLE_CLIENT_SECRET || process.env.GOOGLE_WORKSPACE_CLIENT_SECRET,
          },
          GMAIL: {
            tokenUrl: process.env.GOOGLE_OAUTH_TOKEN_URL || "https://oauth2.googleapis.com/token",
            clientId: process.env.GOOGLE_CLIENT_ID || process.env.GOOGLE_WORKSPACE_CLIENT_ID,
            clientSecret: process.env.GOOGLE_CLIENT_SECRET || process.env.GOOGLE_WORKSPACE_CLIENT_SECRET,
          },
          STRIPE: {
            tokenUrl: process.env.STRIPE_OAUTH_TOKEN_URL || "https://connect.stripe.com/oauth/token",
            clientId: process.env.STRIPE_CLIENT_ID,
            clientSecret: process.env.STRIPE_CLIENT_SECRET,
          },
          QUICKBOOKS: {
            tokenUrl: process.env.QUICKBOOKS_OAUTH_TOKEN_URL || "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer",
            clientId: process.env.QUICKBOOKS_CLIENT_ID,
            clientSecret: process.env.QUICKBOOKS_CLIENT_SECRET,
          },
          XERO: {
            tokenUrl: process.env.XERO_OAUTH_TOKEN_URL || "https://identity.xero.com/connect/token",
            clientId: process.env.XERO_CLIENT_ID,
            clientSecret: process.env.XERO_CLIENT_SECRET,
          },
          SLACK: {
            tokenUrl: process.env.SLACK_OAUTH_TOKEN_URL || "https://slack.com/api/oauth.v2.access",
            clientId: process.env.SLACK_CLIENT_ID,
            clientSecret: process.env.SLACK_CLIENT_SECRET,
          },
          NETSUITE: {
            tokenUrl: process.env.NETSUITE_OAUTH_TOKEN_URL || process.env.NETSUITE_TOKEN_URL,
            clientId: process.env.NETSUITE_CLIENT_ID,
            clientSecret: process.env.NETSUITE_CLIENT_SECRET,
          },
          MICROSOFT_365: {
            tokenUrl:
              process.env.MICROSOFT_365_TOKEN_URL ||
              process.env.MICROSOFT_OAUTH_TOKEN_URL ||
              "https://login.microsoftonline.com/common/oauth2/v2.0/token",
            clientId: process.env.MICROSOFT_365_CLIENT_ID || process.env.MICROSOFT_CLIENT_ID,
            clientSecret: process.env.MICROSOFT_365_CLIENT_SECRET || process.env.MICROSOFT_CLIENT_SECRET,
          },
        };

        const oauthCfg = providerOAuthMap[providerKey] || {
          tokenUrl: process.env[`${providerKey}_TOKEN_URL`] || process.env[`${providerKey}_OAUTH_TOKEN_URL`],
          clientId: process.env[`${providerKey}_CLIENT_ID`],
          clientSecret: process.env[`${providerKey}_CLIENT_SECRET`],
        };

        if (!oauthCfg.tokenUrl || !oauthCfg.clientId || !oauthCfg.clientSecret) {
          return this.sendJson(req, res, 503, {
            success: false,
            error: "OAUTH_PROVIDER_NOT_CONFIGURED",
            message: `OAuth client credentials or token endpoint are not configured for provider '${provider}'.`,
          });
        }

        const redirectUri =
          url.searchParams.get("redirect_uri") ||
          body.redirectUri ||
          process.env[`${providerKey}_REDIRECT_URI`] ||
          process.env.OAUTH_REDIRECT_URI ||
          `http://${req.headers.host || `localhost:${this.port}`}/api/integrations/oauth/callback`;

        const formParams = new URLSearchParams({
          grant_type: "authorization_code",
          code: String(code),
          client_id: oauthCfg.clientId,
          client_secret: oauthCfg.clientSecret,
          redirect_uri: redirectUri,
        });

        const tokenRes = await fetch(oauthCfg.tokenUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Accept: "application/json",
          },
          body: formParams.toString(),
        });

        const tokenPayload: any = await tokenRes.json().catch(() => ({}));
        if (!tokenRes.ok || !tokenPayload?.access_token) {
          return this.sendJson(req, res, 400, {
            success: false,
            error: "OAUTH_TOKEN_EXCHANGE_FAILED",
            message:
              tokenPayload?.error_description ||
              tokenPayload?.error ||
              `OAuth token exchange failed for '${provider}' (HTTP ${tokenRes.status}).`,
          });
        }

        const encryptedAccessToken = encryptSecret(String(tokenPayload.access_token));
        const encryptedRefreshToken = tokenPayload.refresh_token
          ? encryptSecret(String(tokenPayload.refresh_token))
          : null;
        const expiresAt = tokenPayload.expires_in
          ? new Date(Date.now() + Number(tokenPayload.expires_in) * 1000)
          : null;

        const stored = await TenantOAuthRepo.storeToken({
          company_id: companyId,
          provider,
          access_token_encrypted: encryptedAccessToken,
          refresh_token_encrypted: encryptedRefreshToken,
          token_scope: tokenPayload.scope || url.searchParams.get("scope") || body.scope || "default",
          expires_at: expiresAt,
          session_metadata: {
            oauthCodeFlow: true,
            tokenType: tokenPayload.token_type || "Bearer",
            exchangedAt: new Date().toISOString(),
            timestamp: Date.now(),
          },
        });

        return this.sendJson(req, res, 200, {
          success: true,
          companyId,
          provider: stored.provider,
          status: "CONNECTED",
          message: `OAuth callback completed successfully for ${stored.provider}.`,
        });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if ((pathname === "/api/webhooks/circle" || pathname === "/api/webhooks/circle-mint") && method === "POST") {
      try {
        const { rawBody, body } = await this.parseRawAndJsonBody(req);
        const verification = await this.verifyWebhookRequest(req, rawBody, "circle");
        if (!verification.verified) {
          return this.sendJson(req, res, 401, {
            success: false,
            error: "UNAUTHORIZED_WEBHOOK",
            message: verification.error,
          });
        }

        const eventType = body.type || body.eventType;
        const isPayoutEvent = eventType === "payout.paid" || eventType === "payouts.complete";
        const isDepositEvent =
          eventType === "transfer.complete" ||
          eventType === "payments.paid" ||
          eventType === "deposits.complete";
        const isSignedWebhook = !verification.auth?.authenticated;

        const resolved = await this.resolveWebhookTenantAndAccount(url, body, verification, {
          requireAccountId: isDepositEvent || (isSignedWebhook && isPayoutEvent),
        });
        if (!resolved.ok) {
          return this.sendJson(req, res, resolved.status, {
            success: false,
            error: resolved.error,
          });
        }

        let companyId = resolved.companyId;
        let accountId = resolved.accountId;

        if (isPayoutEvent) {
          const payoutId = body.data?.id || body.payoutId;
          if (!payoutId) {
            return this.sendJson(req, res, 400, {
              success: false,
              error: "VALIDATION_ERROR: 'payoutId' (or 'data.id') is required for payout settlement events.",
            });
          }

          const existingPayout = await FiatPayoutRepo.getPayoutById(payoutId);
          if (existingPayout) {
            const payoutCompanyId = existingPayout.company_id || "default_org";
            if (companyId && payoutCompanyId !== companyId) {
              return this.sendJson(req, res, 403, {
                success: false,
                error: `FORBIDDEN_PAYOUT_ACCESS: Payout '${payoutId}' does not belong to tenant '${companyId}'.`,
              });
            }
            if (accountId && existingPayout.account_id && existingPayout.account_id !== accountId) {
              return this.sendJson(req, res, 403, {
                success: false,
                error: `FORBIDDEN_PAYOUT_ACCESS: Payout '${payoutId}' does not belong to account '${accountId}'.`,
              });
            }
            if (!accountId && existingPayout.account_id) {
              const payoutAcc = await TreasuryAccountsRepo.getAccountById(existingPayout.account_id);
              if (!payoutAcc) {
                return this.sendJson(req, res, 404, {
                  success: false,
                  error: `ACCOUNT_NOT_FOUND: Treasury account '${existingPayout.account_id}' for payout '${payoutId}' does not exist.`,
                });
              }
              const payoutAccCompanyId = payoutAcc.company_id || "default_org";
              if (companyId && payoutAccCompanyId !== companyId) {
                return this.sendJson(req, res, 403, {
                  success: false,
                  error: `FORBIDDEN_ACCOUNT_ACCESS: Account '${existingPayout.account_id}' does not belong to tenant '${companyId}'.`,
                });
              }
              accountId = existingPayout.account_id;
              companyId = companyId || payoutAccCompanyId;
            }
            await FiatPayoutRepo.confirmPayoutSettlement(existingPayout.payout_id);
          } else {
            if (!accountId) {
              return this.sendJson(req, res, 400, {
                success: false,
                error: "VALIDATION_ERROR: 'accountId' is required when payout cannot be resolved by payoutId.",
              });
            }
            const accountPayouts = await FiatPayoutRepo.getPayoutsByAccount(accountId);
            const matchedPayout = accountPayouts.find(
              (p) => p.payout_id === payoutId || p.circle_payout_ref === payoutId
            );
            if (matchedPayout) {
              const payoutCompanyId = matchedPayout.company_id || "default_org";
              if (companyId && payoutCompanyId !== companyId) {
                return this.sendJson(req, res, 403, {
                  success: false,
                  error: `FORBIDDEN_PAYOUT_ACCESS: Payout '${payoutId}' does not belong to tenant '${companyId}'.`,
                });
              }
              await FiatPayoutRepo.confirmPayoutSettlement(matchedPayout.payout_id);
            }
          }

          this.broadcastSseEvent("BALANCE_MUTATED", { type: "CIRCLE_PAYOUT_SETTLED", payoutId, accountId, companyId, timestamp: Date.now() }, companyId);
          return this.sendJson(req, res, 200, { success: true, event: eventType, status: "SETTLED" });
        } else if (isDepositEvent) {
          const trackingMemo = body.data?.trackingMemo || body.trackingMemo || body.data?.reference || `MINT_${Date.now()}`;
          const amount = parseFloat(body.data?.amount?.amount || body.amountUsdc || body.amount || "0");
          if (amount > 0 && accountId) {
            await this.accountFundingService.reconcileDeposit({
              accountId,
              amountUsdc: amount,
              depositReference: trackingMemo,
              method: "FIAT_FEDWIRE",
              sourceInstitution: "Circle Mint Webhook",
            });

            try {
              await this.orchestrator.yieldMachine.recalculateForAccount(accountId);
            } catch {}

            this.broadcastSseEvent("BALANCE_MUTATED", { type: "CIRCLE_DEPOSIT_RECONCILED", accountId, amountUsdc: amount, companyId, timestamp: Date.now() }, companyId);
          }
          return this.sendJson(req, res, 200, { success: true, event: eventType, status: "DEPOSIT_RECONCILED", accountId, amountUsdc: amount });
        }

        return this.sendJson(req, res, 200, { success: true, received: true });
      } catch (err: any) {
        return this.sendJson(req, res, 400, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/webhooks/bank" && method === "POST") {
      try {
        const { rawBody, body } = await this.parseRawAndJsonBody(req);
        const verification = await this.verifyWebhookRequest(req, rawBody, "bank");
        if (!verification.verified) {
          return this.sendJson(req, res, 401, {
            success: false,
            error: "UNAUTHORIZED_WEBHOOK",
            message: verification.error,
          });
        }

        const status = body.status || "SETTLED";
        const isSignedWebhook = !verification.auth?.authenticated;
        const resolved = await this.resolveWebhookTenantAndAccount(url, body, verification, {
          requireAccountId: status === "SETTLED" || isSignedWebhook,
        });
        if (!resolved.ok) {
          return this.sendJson(req, res, resolved.status, {
            success: false,
            error: resolved.error,
          });
        }

        const companyId = resolved.companyId;
        const accountId = resolved.accountId;
        const trackingMemo = body.trackingMemo || body.transactionId || `BANK_WIRE_${Date.now()}`;
        const amount = parseFloat(body.amountUsdc || body.amount || "0");

        if (status === "SETTLED" && amount > 0 && accountId) {
          await this.fiatFundingService.recordFiatDeposit({
            accountId,
            amountUsdc: amount,
            depositReference: trackingMemo,
            sourceBank: body.sourceBank || "Commercial Partner Bank",
          });

          try {
            await this.orchestrator.yieldMachine.recalculateForAccount(accountId);
          } catch {}

          this.broadcastSseEvent("BALANCE_MUTATED", { type: "BANK_DEPOSIT_RECONCILED", accountId, amountUsdc: amount, trackingMemo, companyId, timestamp: Date.now() }, companyId);
        }

        return this.sendJson(req, res, 200, {
          success: true,
          eventId: body.eventId || `EV_${Date.now()}`,
          status: "RECONCILED",
          trackingMemo,
        });
      } catch (err: any) {
        return this.sendJson(req, res, 400, { success: false, error: err.message });
      }
    }

    if ((pathname === "/api/webhooks/ingest" || pathname === "/api/invoices/inbound") && method === "POST") {
      try {
        const { rawBody, body } = await this.parseRawAndJsonBody(req);
        const verification = await this.verifyWebhookRequest(req, rawBody, "ingest");
        if (!verification.verified) {
          return this.sendJson(req, res, 401, {
            success: false,
            error: "UNAUTHORIZED_WEBHOOK",
            message: verification.error,
          });
        }

        let companyId: string;
        if (verification.auth?.authenticated) {
          const activeId = verification.auth.tenant?.tenant_id || verification.auth.session?.companyId || "default_org";
          const requestedId = body.companyId || url.searchParams.get("companyId");
          if (requestedId && requestedId !== activeId && verification.auth.role !== "MASTER_ADMIN" && !verification.auth.user?.is_system_admin) {
            return this.sendJson(req, res, 403, {
              success: false,
              error: `FORBIDDEN_TENANT_ACCESS: Cross-tenant access to '${requestedId}' is forbidden.`,
            });
          }
          companyId = requestedId || activeId;
        } else {
          companyId = body.companyId || url.searchParams.get("companyId") || "default_org";
        }

        if (body.accountId) {
          const acc = await TreasuryAccountsRepo.getAccountById(body.accountId);
          if (!acc || (acc.company_id && acc.company_id !== companyId)) {
            return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Account '${body.accountId}' does not belong to active tenant.` });
          }
        }
        const result = await this.orchestrator.onInboundInvoice({ ...body, companyId });
        this.broadcastSseEvent(
          "state_machine:transition",
          { machine: "LiabilityDiscoveryStateMachine", trigger: "onInboundInvoice", companyId, result, timestamp: Date.now() },
          companyId
        );
        return this.sendJson(req, res, result.success ? 200 : 400, result);
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    // Single-Origin Static SPA Serving (when built frontend/dist exists, e.g., Docker / production)
    if ((method === "GET" || method === "HEAD") && pathname !== "/api" && !pathname.startsWith("/api/")) {
      const distDir = path.resolve(process.cwd(), "frontend", "dist");
      const indexHtmlPath = path.join(distDir, "index.html");
      if (fs.existsSync(indexHtmlPath)) {
        let decodedPath = "/";
        try {
          decodedPath = decodeURIComponent(pathname);
        } catch {
          return this.sendJson(req, res, 400, { error: "BAD_REQUEST", message: "Invalid URL encoding." });
        }
        const relPath = decodedPath.replace(/^\/+/, "") || "index.html";
        const candidatePath = path.resolve(distDir, relPath);
        if (candidatePath !== distDir && !candidatePath.startsWith(distDir + path.sep)) {
          return this.sendJson(req, res, 403, { error: "FORBIDDEN", message: "Path traversal denied." });
        }

        let targetFile: string | null = null;
        try {
          if (fs.existsSync(candidatePath) && fs.statSync(candidatePath).isFile()) {
            targetFile = candidatePath;
          } else if (!path.extname(relPath) || !pathname.startsWith("/assets/")) {
            targetFile = indexHtmlPath;
          }
        } catch {
          targetFile = null;
        }

        if (targetFile) {
          const ext = path.extname(targetFile).toLowerCase();
          const mimeMap: Record<string, string> = {
            ".html": "text/html; charset=utf-8",
            ".js": "application/javascript; charset=utf-8",
            ".mjs": "application/javascript; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".json": "application/json; charset=utf-8",
            ".webmanifest": "application/manifest+json; charset=utf-8",
            ".svg": "image/svg+xml",
            ".png": "image/png",
            ".jpg": "image/jpeg",
            ".ico": "image/x-icon",
            ".woff2": "font/woff2",
            ".txt": "text/plain; charset=utf-8",
          };
          res.writeHead(200, {
            "Content-Type": mimeMap[ext] || "application/octet-stream",
            "Cache-Control": ext === ".html" || targetFile.endsWith("sw.js") ? "no-cache" : "public, max-age=31536000, immutable",
            "X-Content-Type-Options": "nosniff",
          });
          if (method === "HEAD") {
            res.end();
          } else {
            fs.createReadStream(targetFile).pipe(res);
          }
          return;
        }
      }
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // INGRESS AUTHENTICATION BARRIER
    // ─────────────────────────────────────────────────────────────────────────────
    const auth = await this.authenticate(req);
    if (!auth.authenticated) {
      return this.sendJson(req, res, 401, {
        error: "UNAUTHORIZED",
        message: auth.error,
      });
    }

    // Enforce API key scope permissions when authenticated via a scoped tenant API key
    if (auth.isApiKey === true && !this.isApiKeyAuthorized(auth.permissions, method || "GET", pathname)) {
      return this.sendJson(req, res, 403, {
        success: false,
        error: "FORBIDDEN_API_KEY_SCOPE",
        message: `API key lacks required scope for ${method} ${pathname}.`,
      });
    }

    // Centralized Read-Only Role & Fail-Closed Mutation Guard
    const normalizedAuthRole = (auth.role || auth.session?.role || "").toUpperCase();
    const isMutationMethod = MUTATION_METHODS.has(method || "GET");
    const isExemptFromMutationGuard =
      pathname.startsWith("/api/auth/") ||
      pathname.startsWith("/api/v1/auth/") ||
      pathname === "/api/swaps/estimate" ||
      pathname === "/api/audit/journal/verify" ||
      pathname === "/api/audit/verify-tx" ||
      pathname === "/api/governance/enforcer/simulate" ||
      pathname === "/api/memory/search" ||
      pathname === "/api/notifications/read" ||
      pathname === "/api/notifications/read-all" ||
      pathname === "/api/v1/notifications/read" ||
      pathname === "/api/v1/notifications/read-all";

    if (
      isMutationMethod &&
      !isExemptFromMutationGuard &&
      (READ_ONLY_ROLES.has(normalizedAuthRole) || !ALLOWED_MUTATION_ROLES.has(normalizedAuthRole))
    ) {
      return this.sendJson(req, res, 403, {
        success: false,
        error: "FORBIDDEN",
        message: `Role '${normalizedAuthRole || "UNKNOWN"}' is not permitted to perform ${method} mutations on ${pathname}.`,
      });
    }

    // Tenant Isolation Guard
    const resolveTenantId = (requestedCompanyId?: string | null): string => {
      const activeId = auth.tenant?.tenant_id || auth.session?.companyId || "default_org";
      if (!requestedCompanyId || requestedCompanyId === activeId) {
        return activeId;
      }
      if (auth.role === "MASTER_ADMIN" || auth.user?.is_system_admin) {
        return requestedCompanyId;
      }
      throw new Error(`FORBIDDEN_TENANT_ACCESS: Cross-tenant access to '${requestedCompanyId}' is forbidden.`);
    };

    // Modular Domain Routers (Phases 1-5)
    if (pathname.startsWith("/api/")) {
      const activeTenantId = auth.tenant?.tenant_id || auth.session?.companyId || "default_org";
      const routeCtx: RouteContext = {
        req,
        res,
        pathname,
        method: method || "GET",
        url,
        auth,
        tenantId: activeTenantId,
        server: this,
        daemon: this.daemon,
        swarm: this.swarm,
        orchestrator: this.orchestrator,
        accountManagementService: this.accountManagementService,
        accountFundingService: this.accountFundingService,
        parseBody: <T = any>() => this.parseBody(req) as Promise<T>,
        sendJson: (statusCode: number, data: any) => this.sendJson(req, res, statusCode, data),
        resolveTenantId,
      };
      const handledByDomainRouter = await dispatchDomainRoutes(routeCtx);
      if (handledByDomainRouter) {
        return;
      }
    }

    // Category 11 & New Auth Me
    if ((pathname === "/api/auth/me" || pathname === "/api/auth/session") && method === "GET") {
      const availableTenants = auth.user
        ? await TenantRepo.listTenantsForUser(auth.user.user_id)
        : [];
      return this.sendJson(req, res, 200, {
        success: true,
        user: auth.user || auth.session,
        tenant: auth.tenant || { tenant_id: auth.session?.companyId, name: auth.session?.companyId },
        role: auth.role,
        permissions: auth.permissions,
        availableTenants,
      });
    }

    if (pathname === "/api/v1/auth/me" && method === "GET") {
      const availableTenants = auth.user
        ? await TenantRepo.listTenantsForUser(auth.user.user_id)
        : [];
      return this.sendJson(req, res, 200, {
        success: true,
        user: auth.user || auth.session,
        tenant: auth.tenant || { tenant_id: auth.session?.companyId, name: auth.session?.companyId },
        role: auth.role,
        permissions: auth.permissions,
        availableTenants,
      });
    }

    if ((pathname === "/api/auth/signout" || pathname === "/api/auth/logout" || pathname === "/api/v1/auth/logout") && method === "POST") {
      const authHeader = req.headers.authorization;
      const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : undefined;
      if (token) {
        await AuthService.logout(token);
        this.sessions.delete(token);
      }
      return this.sendJson(req, res, 200, { success: true, message: "Logged out successfully." });
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // MULTI-TENANT WORKSPACES & TEAMS APIS (/api/v1/tenants & /api/v1/teams)
    // ─────────────────────────────────────────────────────────────────────────────
    if ((pathname === "/api/tenants" || pathname === "/api/v1/tenants") && method === "GET") {
      if (!auth.user) {
        return this.sendJson(req, res, 200, {
          success: true,
          count: 1,
          tenants: [{ tenant_id: auth.session?.companyId || "default_org", name: "Default Organization", role: auth.role }],
        });
      }
      const tenants = await TenantRepo.listTenantsForUser(auth.user.user_id);
      return this.sendJson(req, res, 200, { success: true, count: tenants.length, tenants });
    }

    if ((pathname === "/api/tenants" || pathname === "/api/v1/tenants") && method === "POST") {
      try {
        const body = await this.parseBody(req);
        if (!body.name) {
          return this.sendJson(req, res, 400, { success: false, error: "NAME_REQUIRED: Organization name is required." });
        }
        const baseSlug = (body.slug || body.name).toLowerCase().replace(/[^a-z0-9]/g, "-").replace(/-+/g, "-");
        let slug = baseSlug || "corp";
        const existing = await TenantRepo.getTenantBySlug(slug);
        if (existing) slug = `${slug}-${Math.random().toString(36).substring(2, 6)}`;

        const tenant = await TenantRepo.createTenant({
          slug,
          name: body.name,
          legal_name: body.legalName,
          country: body.country,
          settings: body.settings,
        });

        if (auth.user) {
          await TenantMembershipRepo.addMember({
            tenant_id: tenant.tenant_id,
            user_id: auth.user.user_id,
            role: "OWNER",
          });
        }

        return this.sendJson(req, res, 201, { success: true, tenant });
      } catch (err: any) {
        return this.sendJson(req, res, 400, { success: false, error: err.message });
      }
    }

    if ((pathname === "/api/auth/switch-company" || pathname === "/api/v1/tenants/switch") && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const authHeader = req.headers.authorization;
        const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : (req.headers["x-api-key"] as string);
        if (!token) {
          return this.sendJson(req, res, 400, { success: false, error: "TOKEN_REQUIRED" });
        }
        const switched = await AuthService.switchTenant(token, body.tenantId || body.companyId);
        return this.sendJson(req, res, 200, { success: true, ...switched });
      } catch (err: any) {
        return this.sendJson(req, res, 400, { success: false, error: err.message });
      }
    }

    if ((pathname === "/api/company" || pathname === "/api/v1/tenants/current") && method === "GET") {
      const activeTenantId = auth.tenant?.tenant_id || auth.session?.companyId || "default_org";
      const tenant = await TenantRepo.getTenantById(activeTenantId);
      return this.sendJson(req, res, 200, { success: true, tenant, company: tenant });
    }

    if ((pathname === "/api/company" || pathname === "/api/v1/tenants/current") && method === "PUT") {
      if (auth.role !== "OWNER" && auth.role !== "CFO" && auth.role !== "MASTER_ADMIN") {
        return this.sendJson(req, res, 403, { success: false, error: "FORBIDDEN: Only Owners and CFOs can update organization settings." });
      }
      try {
        const activeTenantId = auth.tenant?.tenant_id || auth.session?.companyId || "default_org";
        const body = await this.parseBody(req);
        const updated = await TenantRepo.updateTenant(activeTenantId, body);
        return this.sendJson(req, res, 200, { success: true, tenant: updated, company: updated });
      } catch (err: any) {
        return this.sendJson(req, res, 400, {
          success: false,
          error: err?.message || "INVALID_REQUEST",
        });
      }
    }

    if ((pathname === "/api/team/members" || pathname === "/api/v1/teams/members") && method === "GET") {
      const activeTenantId = auth.tenant?.tenant_id || auth.session?.companyId || "default_org";
      const members = await TeamService.getMembers(activeTenantId);
      return this.sendJson(req, res, 200, { success: true, count: members.length, members });
    }

    if ((pathname === "/api/team/invites" || pathname === "/api/team/invite" || pathname === "/api/v1/teams/invite") && method === "POST") {
      if (auth.role !== "OWNER" && auth.role !== "MASTER_ADMIN") {
        return this.sendJson(req, res, 403, { success: false, error: "FORBIDDEN: Only organization Owners can invite members." });
      }
      try {
        const body = await this.parseBody(req);
        const activeTenantId = auth.tenant?.tenant_id || auth.session?.companyId || "default_org";
        const result = await TeamService.inviteMember({
          tenantId: activeTenantId,
          invitedByUserId: auth.user?.user_id || "system",
          email: body.email,
          role: body.role || "TREASURY_OFFICER",
        });
        return this.sendJson(req, res, 201, { success: true, ...result });
      } catch (err: any) {
        return this.sendJson(req, res, 400, { success: false, error: err.message });
      }
    }

    if ((pathname === "/api/team/invitations" || pathname === "/api/v1/teams/invitations") && method === "GET") {
      const activeTenantId = auth.tenant?.tenant_id || auth.session?.companyId || "default_org";
      const invitations = await TeamService.listPendingInvitations(activeTenantId);
      return this.sendJson(req, res, 200, { success: true, count: invitations.length, invitations });
    }

    const memberRoleMatch = pathname.match(/^\/api(?:\/v1)?\/teams?\/members\/([^/]+)\/role$/) ||
      (method === "PATCH" && pathname.match(/^\/api(?:\/v1)?\/teams?\/members\/([^/]+)$/));
    if (memberRoleMatch && (method === "PUT" || method === "PATCH")) {
      const targetUserId = memberRoleMatch[1];
      const activeTenantId = auth.tenant?.tenant_id || auth.session?.companyId || "default_org";
      const actorRole = (auth.role === "MASTER_ADMIN" ? "OWNER" : auth.role) as TenantRole | undefined;
      if (!actorRole) {
        return this.sendJson(req, res, 403, { success: false, error: "FORBIDDEN: Authenticated role is required." });
      }
      try {
        const body = await this.parseBody(req);
        const updated = await TeamService.updateMemberRole({
          tenantId: activeTenantId,
          targetUserId,
          newRole: body.role,
          actorRole,
        });
        return this.sendJson(req, res, 200, { success: true, membership: updated });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    const memberDelMatch = pathname.match(/^\/api(?:\/v1)?\/teams?\/members\/([^/]+)$/);
    if (memberDelMatch && method === "DELETE") {
      const targetUserId = memberDelMatch[1];
      const activeTenantId = auth.tenant?.tenant_id || auth.session?.companyId || "default_org";
      const actorRole = (auth.role === "MASTER_ADMIN" ? "OWNER" : auth.role) as TenantRole | undefined;
      if (!actorRole) {
        return this.sendJson(req, res, 403, { success: false, error: "FORBIDDEN: Authenticated role is required." });
      }
      try {
        await TeamService.removeMember({
          tenantId: activeTenantId,
          targetUserId,
          actorRole,
        });
        return this.sendJson(req, res, 200, { success: true, message: "Member removed from organization." });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    const inviteDelMatch = pathname.match(/^\/api(?:\/v1)?\/teams?\/(?:invitations|invites)\/([^/]+)$/);
    if (inviteDelMatch && method === "DELETE") {
      const invitationId = inviteDelMatch[1];
      const activeTenantId = auth.tenant?.tenant_id || auth.session?.companyId || "default_org";
      const actorRole = (auth.role === "MASTER_ADMIN" ? "OWNER" : auth.role) as TenantRole | undefined;
      if (!actorRole) {
        return this.sendJson(req, res, 403, { success: false, error: "FORBIDDEN: Authenticated role is required." });
      }
      try {
        await TeamService.revokeInvitation(activeTenantId, invitationId, actorRole);
        return this.sendJson(req, res, 200, { success: true, message: "Invitation revoked." });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // TENANT-SCOPED MACHINE API KEYS (/api/api-keys & /api/v1/settings/api-keys)
    // ─────────────────────────────────────────────────────────────────────────────
    if ((pathname === "/api/api-keys" || pathname === "/api/v1/settings/api-keys") && method === "GET") {
      const activeTenantId = auth.tenant?.tenant_id || auth.session?.companyId || "default_org";
      const apiKeys = await TenantApiKeyService.listApiKeys(activeTenantId);
      return this.sendJson(req, res, 200, { success: true, count: apiKeys.length, apiKeys });
    }

    if ((pathname === "/api/api-keys" || pathname === "/api/v1/settings/api-keys") && method === "POST") {
      const actorRole = (auth.role === "MASTER_ADMIN" ? "OWNER" : auth.role) as TenantRole | undefined;
      if (!actorRole) {
        return this.sendJson(req, res, 403, { success: false, error: "FORBIDDEN: Authenticated role is required." });
      }
      try {
        const body = await this.parseBody(req);
        const activeTenantId = auth.tenant?.tenant_id || auth.session?.companyId || "default_org";
        const result = await TenantApiKeyService.generateApiKey({
          tenantId: activeTenantId,
          name: body.name || body.label,
          scopes: body.scopes,
          createdByUserId: auth.user?.user_id,
          expiresInDays: body.expiresInDays,
          actorRole,
        });
        return this.sendJson(req, res, 201, {
          success: true,
          ...result,
          secretKey: result.rawKey,
          secret: result.rawKey,
        });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    const keyDelMatch = pathname.match(/^\/api(?:\/v1\/settings)?\/api-keys\/([^/]+)$/);
    if (keyDelMatch && method === "DELETE") {
      const keyId = keyDelMatch[1];
      const activeTenantId = auth.tenant?.tenant_id || auth.session?.companyId || "default_org";
      const actorRole = (auth.role === "MASTER_ADMIN" ? "OWNER" : auth.role) as TenantRole | undefined;
      if (!actorRole) {
        return this.sendJson(req, res, 403, { success: false, error: "FORBIDDEN: Authenticated role is required." });
      }
      try {
        await TenantApiKeyService.revokeApiKey(keyId, activeTenantId, actorRole);
        return this.sendJson(req, res, 200, { success: true, message: "API key revoked." });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // CATEGORY 1: ACCOUNT LIFECYCLE & MANAGEMENT APIS
    // ─────────────────────────────────────────────────────────────────────────────
    if (pathname === "/api/accounts" && method === "GET") {
      try {
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        const accounts = await this.accountManagementService.listAccounts(companyId);
        return this.sendJson(req, res, 200, { success: true, count: accounts.length, data: accounts });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/accounts" && method === "POST") {
      if (auth.role === "AUDITOR_VIEWER") {
        return this.sendJson(req, res, 403, { success: false, error: "FORBIDDEN: Read-only Auditor role cannot create accounts." });
      }
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const created = await this.accountManagementService.createAccount(companyId, body);
        return this.sendJson(req, res, 201, { success: true, data: created });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/accounts/transfer" && method === "POST") {
      if (auth.role === "AUDITOR_VIEWER") {
        return this.sendJson(req, res, 403, {
          success: false,
          error: "FORBIDDEN: Read-only Auditor role cannot initiate inter-account transfers.",
        });
      }
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId);
        const fromAccountId = body.fromAccountId;
        const toAccountId = body.toAccountId;
        const amountUsdcStr = this.parseUsdcString(body.amountUsdc);
        const amountUsdcNum = Number(amountUsdcStr);

        if (!fromAccountId || !toAccountId || isNaN(amountUsdcNum) || amountUsdcNum <= 0) {
          return this.sendJson(req, res, 400, {
            success: false,
            error: "VALIDATION_ERROR",
            message: "'fromAccountId', 'toAccountId', and a positive 'amountUsdc' are required.",
          });
        }

        const fromAcc = await TreasuryAccountsRepo.getAccountById(fromAccountId);
        const toAcc = await TreasuryAccountsRepo.getAccountById(toAccountId);
        if (!fromAcc || (fromAcc.company_id && fromAcc.company_id !== companyId) || !toAcc || (toAcc.company_id && toAcc.company_id !== companyId)) {
          return this.sendJson(req, res, 403, {
            success: false,
            error: "FORBIDDEN_ACCOUNT_ACCESS",
            message: "Both source and destination accounts must belong to the active tenant.",
          });
        }

        // Enforce Layer 1 / Layer 2 Cryptographic Authorization
        if (amountUsdcNum > 500) {
          const authVerification = await AuthorizationGate.verifyAuthorization({
            actionType: "INTER_ACCOUNT_TRANSFER",
            accountId: fromAccountId,
            amountUsdc: amountUsdcStr,
            adminSignature: body.adminSignature,
            clearanceCode: body.clearanceCode,
            sprsRequestId: body.sprsRequestId,
            typedData: body.typedData,
            consumeClearance: true,
          });
          if (!authVerification.isAuthorized) {
            return this.sendJson(req, res, 403, {
              success: false,
              error: "AUTHORIZATION_REQUIRED",
              message:
                authVerification.reason ||
                "Inter-account transfers exceeding $500 USDC require valid EIP-712 adminSignature, approved SPRS, or Enforcer clearanceCode.",
            });
          }
        }

        // Enforce liquid balance and min_operating_floor_usdc invariant
        const tripartite = await this.dynamicRecords.getTripartiteBalance(fromAccountId);
        const amountRaw = this.dynamicRecords.parseUsdcToRaw(amountUsdcStr);
        if (tripartite.liquidCashRaw < amountRaw) {
          return this.sendJson(req, res, 400, {
            success: false,
            error: "INSUFFICIENT_LIQUID_BALANCE",
            message: `Source account '${fromAccountId}' has insufficient liquid USDC (${tripartite.liquidCashUsdc} USDC available, ${amountUsdcStr} USDC requested).`,
          });
        }

        const minOperatingFloorUsdc = Number(fromAcc.min_operating_floor_usdc ?? 0);
        const minFloorRaw = this.dynamicRecords.parseUsdcToRaw(minOperatingFloorUsdc.toFixed(6));
        if (tripartite.liquidCashRaw - amountRaw < minFloorRaw) {
          return this.sendJson(req, res, 403, {
            success: false,
            error: "OPERATING_FLOOR_VIOLATION",
            message: `Transfer of ${amountUsdcStr} USDC would breach '${fromAccountId}' minimum operating floor of ${minOperatingFloorUsdc.toFixed(6)} USDC (current liquid balance: ${tripartite.liquidCashUsdc} USDC).`,
          });
        }

        if (!toAcc.wallet_address || !/^0x[0-9a-fA-F]{40}$/.test(toAcc.wallet_address)) {
          return this.sendJson(req, res, 400, {
            success: false,
            error: "INVALID_DESTINATION_WALLET",
            message: `Destination account '${toAccountId}' does not have a valid on-chain wallet address.`,
          });
        }

        const transferId = `TRANSFER_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

        // Execute real on-chain USDC transfer via ArcTransactionExecutor BEFORE recording journal/audit rows
        const executor = new ArcTransactionExecutor();
        const execution = await executor.execute({
          targetContract: ARC_CONSTANTS.USDC_PREDEPLOY,
          abi: USDC_ABI,
          functionName: "transfer",
          args: [toAcc.wallet_address as `0x${string}`, amountRaw],
          idempotencyKey: `transfer:${fromAccountId}:${toAccountId}:${transferId}`,
        });
        const txHash = execution.txHash;

        // Append immutable dual-entry voucher to Master Journal
        const journalEntry = await MasterJournalRepo.appendEntry({
          account_id: fromAccountId,
          company_id: companyId,
          action_type: "INTER_ACCOUNT_TRANSFER",
          debit_account: `${companyId}:${toAccountId}`,
          credit_account: `${companyId}:${fromAccountId}`,
          amount_usdc: amountUsdcNum,
          document_ref: `${transferId}:${txHash}`,
        });

        this.broadcastSseEvent(
          "ledger:appended",
          {
            companyId,
            accountId: fromAccountId,
            actionType: "INTER_ACCOUNT_TRANSFER",
            amountUsdc: amountUsdcStr,
            documentRef: `${transferId}:${txHash}`,
            txHash,
            sequenceId: journalEntry?.sequence_id,
            hash: journalEntry?.current_hash,
            timestamp: Date.now(),
          },
          companyId
        );

        // Tamper-evident Audit Log
        await AuditLogRepo.appendAuditLog({
          account_id: fromAccountId,
          company_id: companyId,
          action_type: "INTER_ACCOUNT_TRANSFER",
          amount_usdc: amountUsdcNum,
          is_autonomous: false,
          tx_hash: txHash,
          counterparty_address: toAcc.wallet_address,
          reason: body.reason || body.memo || `Transferred ${amountUsdcStr} USDC to ${toAccountId}`,
          pre_state_snapshot: {
            fromAccountId,
            toAccountId,
            amountUsdc: amountUsdcStr,
            liquidBalanceUsdc: tripartite.liquidCashUsdc,
            minOperatingFloorUsdc,
          },
          post_state_snapshot: { transferId, txHash, status: "COMPLETED" },
          actor_agent: auth.session?.operatorId || auth.user?.email || "HUMAN_OPERATOR",
        });

        // Trigger dynamic record recalculation
        try {
          await this.orchestrator.yieldMachine.recalculateForAccount(fromAccountId);
          await this.orchestrator.yieldMachine.recalculateForAccount(toAccountId);
        } catch {}

        this.broadcastSseEvent(
          "BALANCE_MUTATED",
          {
            type: "TRANSFER",
            companyId,
            fromAccountId,
            toAccountId,
            amountUsdc: amountUsdcStr,
            transferId,
            txHash,
            timestamp: Date.now(),
          },
          companyId
        );

        return this.sendJson(req, res, 200, {
          success: true,
          transferId,
          txHash,
          fromAccountId,
          toAccountId,
          amountUsdc: amountUsdcStr,
          status: "COMPLETED",
        });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    // Account Update & Deactivation (GET /api/accounts/:id is handled by modular treasuryRouter)
    if (
      pathname.startsWith("/api/accounts/") &&
      !pathname.includes("/fund") &&
      !pathname.includes("/funding-options") &&
      !pathname.endsWith("/transfer") &&
      (method === "PUT" || method === "DELETE")
    ) {
      const parts = pathname.split("/");
      const accountId = parts[3];
      try {
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        const account = await TreasuryAccountsRepo.getAccountById(accountId);

        if (!account || (account.company_id && account.company_id !== companyId)) {
          return this.sendJson(req, res, 404, { success: false, error: `Account '${accountId}' not found in active tenant.` });
        }

        if (method === "PUT") {
          const body = await this.parseBody(req);
          const updated = await this.accountManagementService.updateAccount(
            companyId,
            accountId,
            body
          );
          return this.sendJson(req, res, 200, { success: true, data: updated });
        }

        if (method === "DELETE") {
          const result = await this.accountManagementService.deactivateAccount(companyId, accountId);
          return this.sendJson(req, res, 200, { success: true, message: result.message });
        }
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // CATEGORY 2: SPRS, GOVERNANCE & EIP-712 SIGNING APIS
    // ─────────────────────────────────────────────────────────────────────────────
    if (pathname === "/api/sprs/pending" && method === "GET") {
      try {
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        const pending = await PermissionRequestRepo.getPendingRequests(companyId);
        return this.sendJson(req, res, 200, { success: true, count: pending.length, data: pending });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/sprs" && method === "GET") {
      try {
        const status = url.searchParams.get("status") as any;
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        const limit = url.searchParams.get("limit") ? parseInt(url.searchParams.get("limit")!, 10) : 100;
        const requests = await PermissionRequestRepo.getAllRequests({ status, companyId, limit });
        return this.sendJson(req, res, 200, { success: true, count: requests.length, data: requests });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (
      pathname.startsWith("/api/sprs/") &&
      (pathname.endsWith("/signing-payload") || pathname.endsWith("/typed-data")) &&
      method === "GET"
    ) {
      const parts = pathname.split("/");
      const requestId = parts[3];
      try {
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        const sprs = await PermissionRequestRepo.getRequestById(requestId, companyId);
        if (!sprs) {
          return this.sendJson(req, res, 404, { success: false, error: `SPRS Request '${requestId}' not found in active tenant.` });
        }

        const typedData = await this.buildSprsSigningTypedData(sprs, companyId);

        const signerAllowlist = AuthorizationGate.getAuthorizedAdminAddresses();

        return this.sendJson(req, res, 200, {
          success: true,
          requestId: sprs.request_id,
          typedData,
          domain: typedData.domain,
          types: typedData.types,
          primaryType: typedData.primaryType,
          message: typedData.message,
          deadline: typedData.message.deadline,
          signerAllowlist,
        });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname.startsWith("/api/sprs/") && pathname.endsWith("/sign") && method === "POST") {
      const parts = pathname.split("/");
      const requestId = parts[3];
      return this.sendJson(req, res, 410, {
        success: false,
        error: "GONE_SERVER_SIDE_SIGNING_REMOVED",
        message: `Server-side private key signing has been permanently removed. Use browser EIP-712 signing via GET /api/sprs/${requestId}/signing-payload followed by POST /api/sprs/${requestId}/decision.`,
        signingPayloadUrl: `/api/sprs/${requestId}/signing-payload`,
        decisionUrl: `/api/sprs/${requestId}/decision`,
      });
    }

    if (pathname.startsWith("/api/sprs/") && pathname.endsWith("/decision") && method === "POST") {
      const parts = pathname.split("/");
      const requestId = parts[3];
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const sprs = await PermissionRequestRepo.getRequestById(requestId, companyId);
        if (!sprs) {
          return this.sendJson(req, res, 404, { success: false, error: `SPRS Request '${requestId}' not found in active tenant.` });
        }

        if (body.decision === "APPROVE") {
          if (!auth.role || (auth.role !== "MASTER_ADMIN" && auth.role !== "OWNER" && auth.role !== "CFO" && auth.role !== "TREASURY_OFFICER")) {
            return this.sendJson(req, res, 403, {
              error: "FORBIDDEN",
              message: "Only CFO, Owner, and Treasury Officer roles have authorization to approve SPRS requests.",
            });
          }
          if (!body.adminSignature) {
            return this.sendJson(req, res, 400, {
              error: "SIGNATURE_REQUIRED",
              message: "A valid cryptographic EIP-712 human adminSignature is required to approve SPRS requests.",
            });
          }
        }

        const typedData = await this.buildSprsSigningTypedData(sprs, companyId);

        const result = await this.orchestrator.handleSprsDecision({
          requestId,
          decision: body.decision,
          adminSignature: body.adminSignature,
          adminInstruction: body.adminInstruction,
          reason: body.reason,
          typedData,
        });
        this.broadcastSseEvent(
          "state_machine:transition",
          { machine: "SprsDecision", requestId, decision: body.decision, companyId, result, timestamp: Date.now() },
          companyId
        );
        return this.sendJson(req, res, result.success ? 200 : 400, result);
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, {
          error: "AUTHORIZATION_ERROR",
          message: err.message,
        });
      }
    }

    if (pathname.startsWith("/api/sprs/") && !pathname.endsWith("/decision") && !pathname.endsWith("/sign") && !pathname.endsWith("/signing-payload") && method === "GET") {
      const parts = pathname.split("/");
      const requestId = parts[3];
      try {
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        const sprs = await PermissionRequestRepo.getRequestById(requestId, companyId);
        if (!sprs) {
          return this.sendJson(req, res, 404, { success: false, error: `SPRS Request '${requestId}' not found in active tenant.` });
        }
        return this.sendJson(req, res, 200, { success: true, data: sprs });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // CATEGORY 3: OPERATIONAL STATE, LEDGER & HASH-CHAIN VERIFICATION APIS
    // ─────────────────────────────────────────────────────────────────────────────
    if (pathname === "/api/operational-state" && method === "GET") {
      try {
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        const accountId = url.searchParams.get("accountId") || undefined;
        const horizonDays = url.searchParams.get("horizonDays") ? parseInt(url.searchParams.get("horizonDays")!, 10) : 30;
        const tenantAccounts = await TreasuryAccountsRepo.getAccountsByCompany(companyId);
        const tenantAccountIds = new Set(tenantAccounts.map((a) => a.account_id));

        if (accountId) {
          const acc = await TreasuryAccountsRepo.getAccountById(accountId);
          if (!acc || (acc.company_id && acc.company_id !== companyId) || !tenantAccountIds.has(accountId)) {
            return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Account '${accountId}' does not belong to active tenant.` });
          }
        }
        let state;
        try {
          state = await this.unifiedOperationalStateService.getUnifiedOperationalState({
            accountId,
            horizonDays,
          });
        } catch (feedErr: any) {
          // If live onchain RPC fails or throws DataFeedError in offline test environment,
          // construct balanceOverrides from verified PostgreSQL dynamic tripartite records
          const accounts = accountId
            ? tenantAccounts.filter((a) => a.account_id === accountId)
            : tenantAccounts;
          const balanceOverrides: Record<string, any> = {};
          for (const acc of accounts) {
            if (acc) {
              const trip = await this.dynamicRecords.getTripartiteBalance(acc.account_id);
              balanceOverrides[acc.account_id] = {
                liquidUsdc: trip.liquidCashUsdc,
                investedUsyc: trip.investedYieldUsdc,
              };
            }
          }
          state = await this.unifiedOperationalStateService.getUnifiedOperationalState({
            accountId,
            horizonDays,
            balanceOverrides,
          });
        }

        // Enforce strict tenant scoping on synthesized operational state
        const scopedAccounts = state.balances.accounts.filter((a) => tenantAccountIds.has(a.accountId));
        const totalLiquidRaw = scopedAccounts.reduce((acc, a) => acc + BigInt(a.liquidRaw || 0n), 0n);
        const totalInvestedRaw = scopedAccounts.reduce((acc, a) => acc + BigInt(a.investedRaw || 0n), 0n);
        const totalEffectiveRaw = totalLiquidRaw + totalInvestedRaw;

        const scopedUpcoming = state.liabilities.upcomingItems.filter((item) => tenantAccountIds.has(item.accountId));
        const scopedSafeRecords = state.safeToInvestHorizon.accountRecords.filter((r) => tenantAccountIds.has(r.accountId));
        const scopedCheckpoints = state.erpSyncStatus.recentCheckpoints.filter(
          (c) => !c.accountId || tenantAccountIds.has(c.accountId)
        );
        const scopedAuditEvents = state.auditState.auditLog.recentAuditEvents.filter((e) =>
          tenantAccountIds.has(e.accountId)
        );
        const tenantPendingSprs = await PermissionRequestRepo.getPendingRequests(companyId).catch(() => []);
        const scopedState = {
          ...state,
          companyId,
          balances: {
            ...state.balances,
            totalLiquidRaw,
            totalLiquidUsdc: this.dynamicRecords.formatRawToUsdc(totalLiquidRaw),
            totalInvestedRaw,
            totalInvestedUsyc: this.dynamicRecords.formatRawToUsdc(totalInvestedRaw),
            totalEffectiveRaw,
            totalEffectiveUsdc: this.dynamicRecords.formatRawToUsdc(totalEffectiveRaw),
            accounts: scopedAccounts,
          },
          liabilities: {
            ...state.liabilities,
            upcomingItems: scopedUpcoming,
          },
          safeToInvestHorizon: {
            ...state.safeToInvestHorizon,
            accountRecords: scopedSafeRecords,
          },
          erpSyncStatus: {
            ...state.erpSyncStatus,
            recentCheckpoints: scopedCheckpoints,
          },
          auditState: {
            ...state.auditState,
            auditLog: {
              ...state.auditState.auditLog,
              recentAuditEvents: scopedAuditEvents,
            },
          },
          transactionState: {
            ...state.transactionState,
            pendingSprs: {
              count: tenantPendingSprs.length,
              requests: tenantPendingSprs.map((r) => ({
                requestId: r.request_id,
                actionType: r.action_type,
                amountUsdc: Number(r.amount_usdc || 0),
                reason: r.reason,
                createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
              })),
            },
            activeAccountLocks: state.transactionState.activeAccountLocks.filter((id) =>
              tenantAccountIds.has(id)
            ),
          },
        };

        return this.sendJson(req, res, 200, { success: true, data: scopedState });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/treasury/overview" && method === "GET") {
      try {
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        const overview = await this.orchestrator.getTreasuryOverview(companyId);
        const accounts = Array.isArray((overview as any)?.accounts)
          ? (overview as any).accounts
          : Array.isArray(overview)
            ? [...overview]
            : [];
        const structuredOverview = {
          companyId,
          totalLiquidUsdc: (overview as any)?.totalLiquidUsdc || "0.000000",
          totalInvestedUsyc: (overview as any)?.totalInvestedUsyc || "0.000000",
          totalEffectiveUsdc: (overview as any)?.totalEffectiveUsdc || "0.000000",
          tripartiteInvariantVerified: (overview as any)?.tripartiteInvariantVerified ?? true,
          accounts,
        };
        return this.sendJson(req, res, 200, {
          success: true,
          overview: structuredOverview,
          data: structuredOverview,
        });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/treasury/distribution" && method === "GET") {
      const emptyDistribution = {
        totalNetWorthUsdc: "0.000000",
        totalLiquidUsdc: "0.000000",
        totalInvestedUsyc: "0.000000",
        totalCommittedLiabilities30dUsdc: "0.000000",
        totalProtectedReserveUsdc: "0.000000",
        totalFreeCapitalUsdc: "0.000000",
        isSolvent: true,
        totalSurplusUsdc: "0.000000",
        distributions: [],
      };
      let resolvedCompanyId = "";
      let scopedAccounts: any[] = [];
      try {
        resolvedCompanyId = resolveTenantId(url.searchParams.get("companyId"));
        scopedAccounts = await TreasuryAccountsRepo.getAccountsByCompany(resolvedCompanyId);
        if (scopedAccounts.length === 0) {
          return this.sendJson(req, res, 200, {
            success: true,
            distribution: emptyDistribution,
            data: emptyDistribution,
          });
        }
        const accountFilter: Record<string, any> = {};
        for (const a of scopedAccounts) {
          accountFilter[a.account_id] = {};
        }
        const distribution = await this.unifiedAssetAggregatorService.aggregateCompanyAssets(
          accountFilter,
          resolvedCompanyId
        );
        return this.sendJson(req, res, 200, { success: true, distribution, data: distribution });
      } catch (err: any) {
        if (err instanceof DataFeedError || err?.name === "DataFeedError" || err?.message?.includes("DataFeedError")) {
          if (scopedAccounts.length > 0 && resolvedCompanyId) {
            const fallbackOverrides: Record<string, { investedUsyc: string }> = {};
            for (const a of scopedAccounts) {
              const trip = await this.dynamicRecords.getTripartiteBalance(a.account_id);
              fallbackOverrides[a.account_id] = {
                investedUsyc: trip.investedYieldUsdc,
              };
            }
            const distribution = await this.unifiedAssetAggregatorService.aggregateCompanyAssets(
              fallbackOverrides,
              resolvedCompanyId
            );
            return this.sendJson(req, res, 200, { success: true, distribution, data: distribution });
          }
          return this.sendJson(req, res, 200, {
            success: true,
            distribution: emptyDistribution,
            data: emptyDistribution,
          });
        }
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/treasury/safe-to-invest" && method === "GET") {
      try {
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        let accountId = url.searchParams.get("accountId");
        if (!accountId) {
          const accounts = await TreasuryAccountsRepo.getAccountsByCompany(companyId);
          accountId = accounts[0]?.account_id;
        }
        if (!accountId) {
          return this.sendJson(req, res, 200, {
            success: true,
            safeToInvest: {
              accountId: "none",
              safeToInvestUsdc: "0.000000",
              upcomingLiabilitiesUsdc: "0.000000",
              targetReserveUsdc: "0.000000",
              liquidCashUsdc: "0.000000",
              investedYieldUsdc: "0.000000",
            },
          });
        }
        const acc = await TreasuryAccountsRepo.getAccountById(accountId);
        if (!acc || (acc.company_id && acc.company_id !== companyId)) {
          return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Account '${accountId}' does not belong to active tenant.` });
        }
        const safeToInvest = await this.dynamicRecords.calculateSafeToInvest(accountId);
        return this.sendJson(req, res, 200, { success: true, safeToInvest });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/treasury/shortfalls" && method === "GET") {
      try {
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        const accountId = url.searchParams.get("accountId") || undefined;
        const shortfalls = await this.predictiveRefunderService.scanUpcomingLiabilities({ accountId, companyId });
        return this.sendJson(req, res, 200, { success: true, shortfalls, data: shortfalls });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/treasury/shortfalls/run" && method === "POST") {
      try {
        const body = await this.parseBody(req).catch(() => ({}));
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const requestedAccountId = body.accountId || url.searchParams.get("accountId") || undefined;

        if (requestedAccountId) {
          const acc = await TreasuryAccountsRepo.getAccountById(requestedAccountId);
          if (!acc || (acc.company_id && acc.company_id !== companyId)) {
            return this.sendJson(req, res, 403, {
              success: false,
              error: `FORBIDDEN: Account '${requestedAccountId}' does not belong to active tenant.`,
            });
          }
        }

        const upcoming = await this.predictiveRefunderService.scanUpcomingLiabilities({
          companyId,
          accountId: requestedAccountId,
        });

        const byAccount = new Map<string, typeof upcoming>();
        for (const lia of upcoming) {
          const list = byAccount.get(lia.accountId) || [];
          list.push(lia);
          byAccount.set(lia.accountId, list);
        }

        const recallsExecuted = [];
        for (const [accId, liabilities] of byAccount.entries()) {
          const ownedAcc = await TreasuryAccountsRepo.getAccountByIdAndCompany(accId, companyId);
          if (!ownedAcc) continue;
          const assessment = await this.predictiveRefunderService.assessAccountShortfall({
            accountId: accId,
            upcomingLiabilities: liabilities,
          });
          if (assessment.requiresRecall && assessment.canCoverFromUsyc) {
            const recallRes = await this.predictiveRefunderService.executePredictiveRecall({
              accountId: accId,
              shortfallRaw: assessment.shortfallRaw,
              reason: `Autonomous predictive pre-funding: ${assessment.shortfallUsdc} USDC shortfall across ${liabilities.length} upcoming liabilities due within redemption lead time.`,
            });
            recallsExecuted.push(recallRes);
          }
        }

        const result = {
          companyId,
          scannedCount: upcoming.length,
          recallsExecuted,
        };
        this.broadcastSseEvent("BALANCE_MUTATED", { type: "SHORTFALL_RUN", companyId, result, timestamp: Date.now() }, companyId);
        return this.sendJson(req, res, 200, { success: true, result });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if ((pathname === "/api/journal" || pathname === "/api/ledger/entries") && method === "GET") {
      try {
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        const accountId = url.searchParams.get("accountId");
        const limit = url.searchParams.get("limit") ? parseInt(url.searchParams.get("limit")!, 10) : 100;
        let entries;
        if (accountId) {
          const acc = await TreasuryAccountsRepo.getAccountById(accountId);
          if (!acc || (acc.company_id && acc.company_id !== companyId)) {
            return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Account '${accountId}' does not belong to active tenant.` });
          }
          entries = await MasterJournalRepo.getEntriesByAccount(accountId, limit);
        } else {
          entries = await MasterJournalRepo.getEntriesByCompany(companyId, limit);
        }
        return this.sendJson(req, res, 200, { success: true, count: entries.length, data: entries });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/journal/latest" && method === "GET") {
      try {
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        const entry = await MasterJournalRepo.getLatestEntry(companyId);
        return this.sendJson(req, res, 200, { success: true, data: entry });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/journal/verify" && method === "GET") {
      try {
        const verification = await MasterJournalRepo.verifyChainIntegrity();
        return this.sendJson(req, res, 200, { success: true, verification });
      } catch (err: any) {
        return this.sendJson(req, res, 400, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/audit-logs" && method === "GET") {
      try {
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        const accountId = url.searchParams.get("accountId");
        const limit = url.searchParams.get("limit") ? parseInt(url.searchParams.get("limit")!, 10) : 50;
        let logs;
        if (accountId) {
          const acc = await TreasuryAccountsRepo.getAccountById(accountId);
          if (!acc || (acc.company_id && acc.company_id !== companyId)) {
            return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Account '${accountId}' does not belong to active tenant.` });
          }
          logs = await AuditLogRepo.getAuditLogsByAccount(accountId, limit);
        } else {
          logs = await AuditLogRepo.getAuditLogsByCompany(companyId, limit);
        }
        return this.sendJson(req, res, 200, { success: true, count: logs.length, data: logs });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // CATEGORY 4: LIABILITIES & INVOICE SETTLEMENT APIS
    // ─────────────────────────────────────────────────────────────────────────────
    if (pathname === "/api/liabilities" && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const resolvedPreferredRail = body.preferredPaymentRail || body.preferredRail;
        if (body.frequencyCron || body.frequency_cron || body.isRecurring) {
          const recResult = await RecurringLiabilityService.addRecurringLiability({
            spec: {
              companyId,
              accountId: body.accountId,
              vendorId: body.vendorId,
              title: body.title,
              category: body.category,
              amountUsdc: String(body.amountUsdc),
              dueDate: new Date(body.dueDate || Date.now() + 86400000),
              frequencyCron: body.frequencyCron || body.frequency_cron || "0 0 1 * *",
              payoutAddress: body.payoutAddress,
              poReference: body.poReference,
              preferredPaymentRail: resolvedPreferredRail,
              preferredSubMethod: body.preferredSubMethod,
              bankDetails: body.fiatDetails || body.bankDetails,
              cryptoDetails: body.cryptoDetails,
            },
            proposedBy: (auth.role === "OWNER" || auth.role === "CFO") ? "HUMAN" : "SystemHttpServer",
            rationale: body.declaredReason || body.rationale || "Recurring liability added via API",
            adminSignature: body.adminSignature,
          });
          return this.sendJson(req, res, 201, { success: true, ...recResult });
        }
        const liability = await this.liabilityManagementService.createLiability(companyId, {
          ...body,
          preferredPaymentRail: resolvedPreferredRail,
        });
        return this.sendJson(req, res, 201, { success: true, data: liability });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/liabilities" && method === "GET") {
      try {
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        const accountId = url.searchParams.get("accountId") || undefined;
        const status = (url.searchParams.get("status") as any) || undefined;
        const liabilities = await this.liabilityManagementService.listLiabilities(companyId, { accountId, status });
        return this.sendJson(req, res, 200, { success: true, count: liabilities.length, data: liabilities });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if ((pathname === "/api/liabilities/dispute" || pathname.endsWith("/dispute")) && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const parts = pathname.split("/");
        const liabilityId = body.liabilityId || (parts[3] !== "dispute" ? parts[3] : undefined);
        const reason = body.reason || body.adminInstruction || "Disputed by corporate officer";

        if (!liabilityId) {
          return this.sendJson(req, res, 400, { success: false, error: "Missing 'liabilityId'." });
        }

        const liability = await LiabilityRepo.getLiabilityById(liabilityId);
        if (!liability) {
          return this.sendJson(req, res, 404, { success: false, error: `Liability '${liabilityId}' not found.` });
        }
        if (liability.company_id && liability.company_id !== companyId) {
          return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Liability '${liabilityId}' does not belong to active tenant.` });
        }

        await LiabilityRepo.updateLiabilityStatus(liabilityId, "UNMATCHED_DISPUTED");
        await AuditLogRepo.appendAuditLog({
          account_id: body.accountId || liability.account_id || "acc_primary",
          action_type: "LIABILITY_DISPUTED",
          amount_usdc: Number(body.amountUsdc || liability.amount_usdc || 0),
          is_autonomous: false,
          reason,
          pre_state_snapshot: { liabilityId, status: liability.status },
          post_state_snapshot: { liabilityId, status: "DISPUTED", reason },
          actor_agent: auth.session?.operatorId || "HUMAN_OFFICER",
        });

        return this.sendJson(req, res, 200, {
          success: true,
          liabilityId,
          status: "DISPUTED",
          reason,
        });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/liabilities/preflight-alerts" && method === "GET") {
      try {
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        const alerts = await this.liabilityRadarService.scanPreFlightLiabilities(48, undefined, companyId);
        return this.sendJson(req, res, 200, { success: true, count: alerts.length, data: alerts });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (
      (pathname === "/api/liability-proposals" || pathname === "/api/liabilities/proposals") &&
      method === "GET"
    ) {
      try {
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        const proposals = await RecurringProposalRepo.getPendingProposals(companyId);
        return this.sendJson(req, res, 200, {
          success: true,
          companyId,
          count: proposals.length,
          data: proposals,
        });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (
      (pathname === "/api/liability-proposals" || pathname === "/api/liabilities/proposals") &&
      method === "POST"
    ) {
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const targetAccountId = body.accountId || "acc_primary";
        const ownedAccount = await TreasuryAccountsRepo.getAccountByIdAndCompany(targetAccountId, companyId);
        if (!ownedAccount) {
          return this.sendJson(req, res, 403, {
            success: false,
            error: `FORBIDDEN: Account '${targetAccountId}' does not belong to active tenant.`,
          });
        }
        if (body.liabilityId) {
          const existingLiability = await LiabilityRepo.getLiabilityById(body.liabilityId);
          if (existingLiability && existingLiability.company_id && existingLiability.company_id !== companyId) {
            return this.sendJson(req, res, 403, {
              success: false,
              error: `FORBIDDEN: Liability '${body.liabilityId}' does not belong to active tenant.`,
            });
          }
        }
        const isHuman = (auth.role === "OWNER" || auth.role === "CFO") && body.isHumanInitiated === true && (body.proposedBy === "HUMAN" || !body.proposedBy);
        const proposal = await RecurringProposalRepo.submitProposal({
          actionType: body.actionType || "ADD",
          liabilityId: body.liabilityId,
          accountId: targetAccountId,
          vendorId: body.vendorId,
          proposedBy: isHuman ? "HUMAN" : (body.proposedBy || "LiabilityRadarAgent"),
          details: body.details,
          isHumanInitiated: isHuman,
        });
        this.broadcastSseEvent("proposal:created", { proposalId: proposal.proposal_id, companyId, proposal }, companyId);
        return this.sendJson(req, res, 201, { success: true, data: proposal });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (
      pathname.startsWith("/api/liabilities/") &&
      !pathname.endsWith("/payment-method") &&
      !pathname.endsWith("/dispute") &&
      !pathname.endsWith("/decision") &&
      pathname !== "/api/liabilities/preflight-alerts" &&
      pathname !== "/api/liabilities/proposals"
    ) {
      const parts = pathname.split("/");
      const liabilityId = parts[3];

      if (method === "GET") {
        try {
          const companyId = resolveTenantId(url.searchParams.get("companyId"));
          const liability = await LiabilityRepo.getLiabilityById(liabilityId);
          if (!liability) {
            return this.sendJson(req, res, 404, { success: false, error: `Liability '${liabilityId}' not found.` });
          }
          if (liability.company_id && liability.company_id !== companyId) {
            return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Liability '${liabilityId}' does not belong to active tenant.` });
          }
          return this.sendJson(req, res, 200, { success: true, data: liability });
        } catch (err: any) {
          const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
          return this.sendJson(req, res, status, { success: false, error: err.message });
        }
      }

      if (method === "PUT") {
        try {
          const body = await this.parseBody(req);
          const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
          const liability = await LiabilityRepo.getLiabilityById(liabilityId);
          if (!liability) {
            return this.sendJson(req, res, 404, { success: false, error: `Liability '${liabilityId}' not found.` });
          }
          if (liability.company_id && liability.company_id !== companyId) {
            return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Liability '${liabilityId}' does not belong to active tenant.` });
          }
          const updated = await this.liabilityManagementService.updateLiability(
            companyId,
            liabilityId,
            body
          );
          return this.sendJson(req, res, 200, { success: true, data: updated });
        } catch (err: any) {
          const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
          return this.sendJson(req, res, status, { success: false, error: err.message });
        }
      }

      if (method === "DELETE") {
        try {
          const body = await this.parseBody(req).catch(() => ({}));
          const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
          const liability = await LiabilityRepo.getLiabilityById(liabilityId);
          if (!liability) {
            return this.sendJson(req, res, 404, { success: false, error: `Liability '${liabilityId}' not found.` });
          }
          if (liability.company_id && liability.company_id !== companyId) {
            return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Liability '${liabilityId}' does not belong to active tenant.` });
          }
          const adminInstruction = body.adminInstruction || body.reason || "Cancelled via REST API";
          const cancelled = await this.liabilityManagementService.cancelLiability(
            companyId,
            liabilityId,
            adminInstruction
          );
          return this.sendJson(req, res, 200, { success: true, data: cancelled });
        } catch (err: any) {
          const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
          return this.sendJson(req, res, status, { success: false, error: err.message });
        }
      }
    }

    if (pathname.startsWith("/api/liabilities/") && pathname.endsWith("/payment-method")) {
      const parts = pathname.split("/");
      const liabilityId = parts[3];
      if (method === "POST") {
        try {
          const body = await this.parseBody(req);
          const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
          const liability = await LiabilityRepo.getLiabilityById(liabilityId);
          if (liability && liability.company_id && liability.company_id !== companyId) {
            return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Liability '${liabilityId}' does not belong to active tenant.` });
          }
          const result = await this.liabilitySettingsService.configurePaymentMethod({
            companyId,
            vendorId: body.vendorId,
            liabilityId,
            preferredRail: body.preferredRail,
            preferredSubMethod: body.preferredSubMethod,
            cryptoDetails: body.cryptoDetails,
            fiatDetails: body.fiatDetails,
            disbursalRules: body.disbursalRules,
          });
          return this.sendJson(req, res, 200, { success: true, data: result });
        } catch (err: any) {
          const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
          return this.sendJson(req, res, status, { success: false, error: err.message });
        }
      } else if (method === "GET") {
        try {
          const companyId = resolveTenantId(url.searchParams.get("companyId"));
          const vendorId = url.searchParams.get("vendorId") || liabilityId;
          const liability = await LiabilityRepo.getLiabilityById(liabilityId);
          if (liability && liability.company_id && liability.company_id !== companyId) {
            return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Liability '${liabilityId}' does not belong to active tenant.` });
          }
          const result = await this.liabilitySettingsService.getPaymentMethod({
            companyId,
            vendorId,
            liabilityId,
          });
          return this.sendJson(req, res, 200, { success: true, data: result });
        } catch (err: any) {
          const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
          return this.sendJson(req, res, status, { success: false, error: err.message });
        }
      }
    }


    const proposalDecisionMatch = pathname.match(/^\/api\/liability-proposals\/([^/]+)\/decision$/);
    if (proposalDecisionMatch && method === "POST") {
      const proposalId = proposalDecisionMatch[1];
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const decision = (body.decision || body.action || "").toUpperCase();
        const adminInstruction = body.adminInstruction || body.instructions || body.reason || "Decided by CFO";

        if (decision !== "APPROVE" && decision !== "REJECT") {
          return this.sendJson(req, res, 400, {
            success: false,
            error: "INVALID_DECISION: 'decision' must be 'APPROVE' or 'REJECT'.",
          });
        }

        const existingProposal = await RecurringProposalRepo.getProposalById(proposalId);
        if (!existingProposal) {
          return this.sendJson(req, res, 404, {
            success: false,
            error: `Proposal '${proposalId}' not found.`,
          });
        }
        const ownedAccount = await TreasuryAccountsRepo.getAccountByIdAndCompany(
          existingProposal.account_id,
          companyId
        );
        if (!ownedAccount) {
          return this.sendJson(req, res, 403, {
            success: false,
            error: `FORBIDDEN: Proposal '${proposalId}' does not belong to active tenant.`,
          });
        }

        let updated: any;
        if (decision === "APPROVE") {
          updated = await RecurringProposalRepo.approveProposal(proposalId, adminInstruction);
          this.broadcastSseEvent("proposal:approved", { proposalId, companyId, proposal: updated }, companyId);
        } else {
          updated = await RecurringProposalRepo.rejectProposal(proposalId, adminInstruction);
          this.broadcastSseEvent("proposal:rejected", { proposalId, companyId, proposal: updated }, companyId);
        }

        return this.sendJson(req, res, 200, {
          success: true,
          proposalId,
          status: updated.status,
          decision,
          data: updated,
        });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN")
          ? 403
          : err.message.includes("not found")
            ? 404
            : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    const liabilityDecisionMatch = pathname.match(/^\/api\/liabilities\/([^/]+)\/decision$/);
    if (liabilityDecisionMatch && method === "POST") {
      const liabilityId = liabilityDecisionMatch[1];
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const existingProposal = await RecurringProposalRepo.getProposalById(liabilityId);
        if (liabilityId.startsWith("PROP_") || existingProposal) {
          if (!existingProposal) {
            return this.sendJson(req, res, 404, {
              success: false,
              error: `Proposal '${liabilityId}' not found.`,
            });
          }
          const ownedAccount = await TreasuryAccountsRepo.getAccountByIdAndCompany(
            existingProposal.account_id,
            companyId
          );
          if (!ownedAccount) {
            return this.sendJson(req, res, 403, {
              success: false,
              error: `FORBIDDEN: Proposal '${liabilityId}' does not belong to active tenant.`,
            });
          }
          const decision = (body.decision || body.action || "").toUpperCase();
          const adminInstruction = body.adminInstruction || body.instructions || body.reason || "Decided by CFO";
          if (decision !== "APPROVE" && decision !== "REJECT") {
            return this.sendJson(req, res, 400, {
              success: false,
              error: "INVALID_DECISION: 'decision' must be 'APPROVE' or 'REJECT'.",
            });
          }
          let updated: any;
          if (decision === "APPROVE") {
            updated = await RecurringProposalRepo.approveProposal(liabilityId, adminInstruction);
            this.broadcastSseEvent("proposal:approved", { proposalId: liabilityId, companyId, proposal: updated }, companyId);
          } else {
            updated = await RecurringProposalRepo.rejectProposal(liabilityId, adminInstruction);
            this.broadcastSseEvent("proposal:rejected", { proposalId: liabilityId, companyId, proposal: updated }, companyId);
          }
          return this.sendJson(req, res, 200, { success: true, proposalId: liabilityId, status: updated.status, decision, data: updated });
        }

        // Verify ownership of target liability and/or SPRS permission request before resolving decision
        const targetLiability = await LiabilityRepo.getLiabilityById(liabilityId);
        if (targetLiability && targetLiability.company_id && targetLiability.company_id !== companyId) {
          return this.sendJson(req, res, 403, {
            success: false,
            error: `FORBIDDEN: Liability '${liabilityId}' does not belong to active tenant.`,
          });
        }

        const resolvedRequestId = body.requestId || body.permissionRequestId || liabilityId;
        const ownedSprs = await PermissionRequestRepo.getRequestById(resolvedRequestId, companyId);
        if (!ownedSprs && !targetLiability) {
          const anySprs = await PermissionRequestRepo.getRequestById(resolvedRequestId);
          if (anySprs) {
            return this.sendJson(req, res, 403, {
              success: false,
              error: `FORBIDDEN: Decision target '${resolvedRequestId}' does not belong to active tenant.`,
            });
          }
          return this.sendJson(req, res, 404, {
            success: false,
            error: `Liability or permission request '${liabilityId}' not found for active tenant.`,
          });
        }
        if ((body.requestId || body.permissionRequestId) && !ownedSprs) {
          return this.sendJson(req, res, 403, {
            success: false,
            error: `FORBIDDEN: Permission request '${resolvedRequestId}' does not belong to active tenant.`,
          });
        }

        const result = await this.liabilityRadarService.resolveAdminDecision({
          requestId: resolvedRequestId,
          decision: body.decision,
          adminInstructions: body.instructions || body.adminInstruction,
        });
        this.broadcastSseEvent("LIABILITY_MUTATED", { liabilityId, companyId, decision: body.decision, result, timestamp: Date.now() }, companyId);
        return this.sendJson(req, res, 200, { success: true, ...result });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/disbursals/qualify-route" && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const amountUsdc = this.parseUsdcString(body.amountUsdc);
        const qualification = await this.disbursalRouterService.qualifyDisbursalRoute({
          invoiceId: body.invoiceId || `INV_${Date.now()}`,
          vendorId: body.vendorId || "vendor_general",
          payoutAddress: (body.destinationAddress || body.payoutAddress || "0x0000000000000000000000000000000000000000") as `0x${string}`,
          amountUsdc,
          category: body.category || "GENERAL_OPEX",
          preferredAccountId: body.accountId || body.preferredAccountId,
        });
        return this.sendJson(req, res, 200, { success: true, ...qualification });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // CATEGORY 5: VENDOR MASTER & BANKING PROFILES APIS
    // ─────────────────────────────────────────────────────────────────────────────
    if (pathname === "/api/vendors" && method === "GET") {
      try {
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        const vendors = await VendorMasterRepo.getAllVendors(companyId);
        return this.sendJson(req, res, 200, { success: true, count: vendors.length, data: vendors });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/vendors" && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const vendorId = body.vendorId || `vnd_${crypto.randomUUID().slice(0, 8)}`;
        const payoutRail = body.payoutRail || body.preferredPaymentRail || body.preferredRail;
        const rawPayoutAddress = body.verifiedPayoutAddress ?? body.payoutAddress;
        const verifiedPayoutAddress =
          payoutRail === "FIAT_PAYOUT" && (!rawPayoutAddress || String(rawPayoutAddress).trim() === "")
            ? null
            : rawPayoutAddress;

        const vendor = await VendorLifecycleService.registerVendor({
          vendorId,
          companyId,
          name: body.name,
          verifiedPayoutAddress,
          paymentEndpointUrl: body.paymentEndpointUrl,
          payoutRail,
          taxId: body.taxId,
          authorizedCategory: body.authorizedCategory,
          verifiedByAdmin: body.verifiedByAdmin || auth.session?.operatorId || "ADMIN_API",
        });

        let bankAccount = null;
        if (body.bankDetails) {
          bankAccount = await VendorBankRepo.createBankAccount({
            vendor_id: vendor.vendor_id || vendorId,
            company_id: companyId,
            account_holder_name: body.bankDetails.accountHolderName || body.name,
            iban_account_number: body.bankDetails.ibanAccountNumber,
            routing_swift: body.bankDetails.routingSwift,
            bank_name: body.bankDetails.bankName,
            bank_country: body.bankDetails.bankCountry || "USA",
            payment_sub_method: body.bankDetails.paymentSubMethod || "FEDWIRE",
            verified_by_admin: auth.session?.operatorId || "ADMIN_API",
            is_verified: true,
          });
        }

        return this.sendJson(req, res, 201, { success: true, data: { vendor, bankAccount } });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    // Note: GET /api/vendors/:id is handled by modular payablesRouter

    if (pathname.startsWith("/api/vendors/") && method === "PUT") {
      const parts = pathname.split("/");
      const vendorId = parts[3];
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const vendor = await VendorMasterRepo.getVendorById(vendorId, companyId);
        if (!vendor) {
          return this.sendJson(req, res, 404, { success: false, error: `Vendor '${vendorId}' not found for tenant.` });
        }

        const actorId = auth.user?.email || auth.user?.user_id || auth.session?.operatorId || "ADMIN_API";
        const result = await VendorLifecycleService.proposeOrUpdateVendor({
          vendorId,
          companyId,
          name: body.name,
          newPayoutAddress: body.newPayoutAddress || body.newAddress,
          newPaymentEndpointUrl: body.newPaymentEndpointUrl,
          payoutRail: body.payoutRail || body.preferredPaymentRail,
          reason: body.reason || "Payout address update via Admin API",
          proposedBy: actorId,
          adminSignature: body.adminSignature,
          sprsRequestId: body.sprsRequestId,
        });

        if (result.status === "PENDING_HUMAN_APPROVAL") {
          return this.sendJson(req, res, 202, {
            success: true,
            status: "PENDING_HUMAN_APPROVAL",
            sprsRequestId: result.sprsRequestId,
            message: result.message,
          });
        }

        if (body.bankDetails) {
          await VendorBankRepo.createBankAccount({
            vendor_id: vendorId,
            company_id: companyId,
            account_holder_name: body.bankDetails.accountHolderName || vendorId,
            iban_account_number: body.bankDetails.ibanAccountNumber,
            routing_swift: body.bankDetails.routingSwift,
            bank_name: body.bankDetails.bankName,
            bank_country: body.bankDetails.bankCountry || "USA",
            payment_sub_method: body.bankDetails.paymentSubMethod || "FEDWIRE",
            verified_by_admin: auth.session?.operatorId || "ADMIN_API",
            is_verified: true,
          });
        }

        const updated = await VendorMasterRepo.getVendorById(vendorId, companyId);
        return this.sendJson(req, res, 200, { success: true, data: updated });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname.startsWith("/api/vendors/") && method === "DELETE") {
      if (auth.role !== "OWNER" && auth.role !== "CFO" && auth.role !== "MASTER_ADMIN") {
        return this.sendJson(req, res, 403, {
          success: false,
          error: "FORBIDDEN: Only Owners, CFOs, and Master Admins can delete vendors.",
        });
      }
      const parts = pathname.split("/");
      const vendorId = parts[3];
      try {
        const body = await this.parseBody(req).catch(() => ({}));
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const vendor = await VendorMasterRepo.getVendorById(vendorId, companyId);
        if (!vendor) {
          return this.sendJson(req, res, 404, { success: false, error: `Vendor '${vendorId}' not found for tenant.` });
        }

        const actorId = auth.user?.email || auth.user?.user_id || auth.session?.operatorId || "ADMIN_API";
        const reason = body.reason || "Vendor removal via Admin API";

        if (!body.sprsRequestId && !body.adminSignature) {
          const sprsRequestId = `SPRS_DEL_VEND_${vendorId}_${Date.now()}`;
          await PermissionRequestRepo.createRequest({
            request_id: sprsRequestId,
            company_id: companyId,
            action_type: "REMOVE_VENDOR_MASTER",
            reason: `Deactivating vendor ${vendor.name} (${vendorId}): ${reason}`,
            amount_usdc: 0,
            status: "PENDING",
            payload: {
              companyId,
              vendorId,
              vendorName: vendor.name,
              reason,
              proposedBy: actorId,
            },
          });
          this.broadcastSseEvent(
            "proposal:created",
            { sprsRequestId, companyId, actionType: "REMOVE_VENDOR_MASTER", vendorId, timestamp: Date.now() },
            companyId
          );
          return this.sendJson(req, res, 202, {
            success: true,
            status: "PENDING_HUMAN_APPROVAL",
            sprsRequestId,
            vendorId,
            message: `Vendor deletion routed to SPRS governance approval (${sprsRequestId}).`,
          });
        }

        const result = await VendorLifecycleService.removeVendor({
          vendorId,
          companyId,
          reason,
          proposedBy: actorId,
          sprsRequestId: body.sprsRequestId,
          adminSignature: body.adminSignature,
        });
        if (result.status === "PENDING_HUMAN_APPROVAL") {
          return this.sendJson(req, res, 202, {
            success: true,
            status: result.status,
            sprsRequestId: result.sprsRequestId,
            vendorId,
          });
        }
        return this.sendJson(req, res, 200, { success: true, deleted: true, status: result.status, vendorId });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // CATEGORY 6: YIELD, SWEEPS & LIQUIDITY MANAGEMENT APIS
    // ─────────────────────────────────────────────────────────────────────────────
    if (pathname === "/api/yield/sweep" && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId);
        const accountId = body.accountId || "acc_primary";
        const acc = await TreasuryAccountsRepo.getAccountById(accountId);
        if (!acc || (acc.company_id && acc.company_id !== companyId)) {
          return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Account '${accountId}' does not belong to active tenant.` });
        }
        const amountUsdcStr = this.parseUsdcString(body.amountUsdc);
        const amountUsdc = Number(amountUsdcStr);
        if (!Number.isFinite(amountUsdc) || amountUsdc <= 0) {
          return this.sendJson(req, res, 400, {
            success: false,
            error: "VALIDATION_ERROR",
            message: "'amountUsdc' must be a finite positive number greater than 0.",
          });
        }

        const safeToInvest = await this.dynamicRecords.calculateSafeToInvest(accountId);
        const amountRaw = this.dynamicRecords.parseUsdcToRaw(amountUsdcStr);
        if (amountRaw > safeToInvest.safeToInvestRaw) {
          return this.sendJson(req, res, 400, {
            success: false,
            error: "SAFE_TO_INVEST_CAP_EXCEEDED",
            message: `Requested sweep amount (${amountUsdcStr} USDC) exceeds Safe-to-Invest cap (${safeToInvest.safeToInvestUsdc} USDC) for account '${accountId}'.`,
            safeToInvestUsdc: safeToInvest.safeToInvestUsdc,
          });
        }

        const result = await this.orchestrator.yieldMachine.executeOperatorSweep({
          accountId,
          amountUsdc,
          reason: body.reason,
        });
        return this.sendJson(req, res, 200, { success: true, accountId, amountUsdc: amountUsdcStr, result });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/yield/recall" && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId);
        const accountId = body.accountId || "acc_primary";
        const acc = await TreasuryAccountsRepo.getAccountById(accountId);
        if (!acc || (acc.company_id && acc.company_id !== companyId)) {
          return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Account '${accountId}' does not belong to active tenant.` });
        }
        const amountUsdcStr = this.parseUsdcString(body.amountUsdc);
        const [whole, frac = ""] = amountUsdcStr.split(".");
        const shortfallRaw = BigInt(whole) * 1_000_000n + BigInt(frac.padEnd(6, "0").slice(0, 6));
        if (shortfallRaw <= 0n) {
          return this.sendJson(req, res, 400, {
            success: false,
            error: "VALIDATION_ERROR",
            message: "'amountUsdc' must be greater than 0.",
          });
        }
        const result = await this.predictiveRefunderService.executePredictiveRecall({
          accountId,
          shortfallRaw,
          reason: body.reason || `Manual USYC yield recall of ${amountUsdcStr} USDC initiated via API.`,
          clearanceCode: body.clearanceCode,
          sprsRequestId: body.sprsRequestId,
          adminSignature: body.adminSignature,
        });
        if (result.status === "EXECUTED") {
          this.broadcastSseEvent(
            "BALANCE_MUTATED",
            { type: "USYC_RECALL", companyId, accountId, amountUsdc: amountUsdcStr, txHash: result.txHash, timestamp: Date.now() },
            companyId
          );
          this.broadcastSseEvent(
            "ledger:appended",
            {
              companyId,
              accountId,
              actionType: "PREDICTIVE_RECALL_SETTLED",
              amountUsdc: amountUsdcStr,
              sequenceId: result.journalSequenceId,
              hash: result.journalHash,
              timestamp: Date.now(),
            },
            companyId
          );
        }
        const statusCode =
          result.status === "EXECUTED"
            ? 200
            : result.status === "ESCALATE_TO_SPRS"
              ? 202
              : result.status === "REJECTED_UNAUTHORIZED"
                ? 403
                : 400;
        return this.sendJson(req, res, statusCode, {
          success: result.status === "EXECUTED" || result.status === "ESCALATE_TO_SPRS",
          accountId,
          amountUsdc: Number(amountUsdcStr),
          status: result.status,
          result,
        });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/yield/performance" && method === "GET") {
      try {
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        const accounts = await TreasuryAccountsRepo.getAccountsByCompany(companyId);

        let totalInvestedUsyc = 0;
        const positions = [];
        for (const acc of accounts) {
          const tripartite = await this.dynamicRecords.getTripartiteBalance(acc.account_id);
          const invested = parseFloat(tripartite.investedYieldUsdc) || 0;
          totalInvestedUsyc += invested;
          positions.push({
            accountId: acc.account_id,
            name: acc.name,
            investedYieldUsdc: tripartite.investedYieldUsdc,
            investedYieldRaw: tripartite.investedYieldRaw.toString(),
          });
        }

        const policies = await TenantPolicyManager.getInstance().getActiveProfile(companyId);
        const annualYieldRate = (policies as any).investment_rules?.target_annual_yield_rate || "5.15%";

        return this.sendJson(req, res, 200, {
          success: true,
          data: {
            companyId,
            totalInvestedUsyc: totalInvestedUsyc.toFixed(6),
            annualYieldRate,
            compoundingFrequency: "DAILY_REINVESTED",
            positions,
          },
        });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if ((pathname === "/api/treasury/yield/moves" || pathname === "/api/yield/moves") && method === "GET") {
      try {
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        const accountId = url.searchParams.get("accountId") || undefined;
        const limit = url.searchParams.get("limit") ? parseInt(url.searchParams.get("limit")!, 10) : 50;

        let rawLogs: any[] = [];
        if (accountId) {
          const acc = await TreasuryAccountsRepo.getAccountById(accountId);
          if (!acc || (acc.company_id && acc.company_id !== companyId)) {
            return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Account '${accountId}' does not belong to active tenant.` });
          }
          rawLogs = await AuditLogRepo.getAuditLogsByAccount(accountId, limit);
        } else {
          rawLogs = await AuditLogRepo.getAuditLogsByCompany(companyId, limit);
        }

        const policies = await TenantPolicyManager.getInstance().getActiveProfile(companyId);
        const invRules = policies.investment_rules || {
          min_sweep_amount_usdc: 500,
          invest_hysteresis_band_usdc: 1000,
          recall_hysteresis_band_usdc: 500,
        };

        const yieldActions = new Set([
          "AUTONOMOUS_SWEEP",
          "AUTONOMOUS_RECALL",
          "SWEEP_TO_USYC",
          "USYC_RECALL",
          "YIELD_SWEEP",
          "YIELD_DEPOSIT",
          "SWEEP_SUPPRESSED",
          "RECALL_SUPPRESSED",
          "PROTECTED_ACCOUNT",
          "HIGH_VALUE_SWEEP_EXEMPTION",
          "SURPLUS_SWEEP_EXECUTED",
          "DEFICIT_RECALL_EXECUTED",
          "HYSTERESIS_SUPPRESSED",
        ]);

        const moves = rawLogs
          .filter((l) => {
            const act = (l.action_type || "").toUpperCase();
            const reason = (l.reason || "").toUpperCase();
            return (
              yieldActions.has(act) ||
              act.includes("SWEEP") ||
              act.includes("RECALL") ||
              act.includes("YIELD") ||
              reason.includes("SWEEP") ||
              reason.includes("RECALL") ||
              reason.includes("YIELD") ||
              reason.includes("HYSTERESIS") ||
              reason.includes("PROTECTED")
            );
          })
          .map((l) => ({
            logId: l.log_id,
            accountId: l.account_id,
            actionType: l.action_type,
            amountUsdc: l.amount_usdc,
            isAutonomous: l.is_autonomous,
            permissionRequestId: l.permission_request_id,
            txHash: l.tx_hash,
            reason: l.reason,
            timestamp: l.timestamp,
            actorAgent: l.actor_agent,
            snapshot: {
              pre: l.pre_state_snapshot,
              post: l.post_state_snapshot,
            },
          }));

        const operatingAccounts = policies.operating_accounts || [];
        const protectedAccounts = operatingAccounts
          .filter((a: any) => (a.max_autonomous_sweep_limit ?? 0) <= 0)
          .map((a: any) => a.account_id);

        return this.sendJson(req, res, 200, {
          success: true,
          companyId,
          count: moves.length,
          moves,
          shields: {
            payrollShieldActive: protectedAccounts.length > 0,
            protectedAccountIds: protectedAccounts,
            hysteresisShieldActive: true,
            minSweepAmountUsdc: invRules.min_sweep_amount_usdc ?? 500,
            investHysteresisBandUsdc: invRules.invest_hysteresis_band_usdc ?? 1000,
            recallHysteresisBandUsdc: invRules.recall_hysteresis_band_usdc ?? 500,
          },
        });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // CATEGORY 7: CURRENCY SWAPS & FIAT OFF-RAMPING APIS
    // ─────────────────────────────────────────────────────────────────────────────
    if (pathname === "/api/swaps/estimate" && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const estimate = await this.swapService.estimateSwap(body);
        return this.sendJson(req, res, 200, { success: true, companyId, data: estimate });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/swaps/execute" && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const targetAccountId = body.accountId || body.sourceAccountId;
        if (!targetAccountId) {
          return this.sendJson(req, res, 400, {
            success: false,
            error: "VALIDATION_ERROR: 'accountId' is required to execute a swap.",
          });
        }
        const acc = await TreasuryAccountsRepo.getAccountById(targetAccountId);
        if (!acc) {
          return this.sendJson(req, res, 404, {
            success: false,
            error: `Account '${targetAccountId}' not found.`,
          });
        }
        if (acc.company_id && acc.company_id !== companyId) {
          return this.sendJson(req, res, 403, {
            success: false,
            error: `FORBIDDEN: Account '${targetAccountId}' does not belong to active tenant.`,
          });
        }
        const result = await this.swapService.executeSwap({
          ...body,
          accountId: targetAccountId,
        });
        return this.sendJson(req, res, result.success ? 200 : 400, result);
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/swaps/quotes" && method === "GET") {
      try {
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        const fromToken = url.searchParams.get("fromToken") || "USDT";
        const toToken = url.searchParams.get("toToken") || "USDC";
        const amount = url.searchParams.get("amount") || "100";
        const estimate = await this.swapService.estimateSwap({
          fromChain: url.searchParams.get("fromChain") || "Arc",
          fromToken,
          toChain: url.searchParams.get("toChain") || "Arc",
          toToken,
          amount,
        });
        return this.sendJson(req, res, 200, { success: true, companyId, quote: estimate });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/funding/fiat/onramp" && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const targetAccountId = body.targetAccountId || body.accountId;
        if (targetAccountId) {
          const acc = await TreasuryAccountsRepo.getAccountById(targetAccountId);
          if (!acc || (acc.company_id && acc.company_id !== companyId)) {
            return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Account '${targetAccountId}' does not belong to active tenant.` });
          }
        }
        const amountUsdc = Number(body.amountUsdc ?? body.amountUsd ?? 0);
        const result = await this.fiatFundingService.createFiatOnRampSession({
          ...body,
          amountUsdc,
        });
        return this.sendJson(req, res, 200, { success: true, data: result });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/funding/fiat/wire-instructions" && method === "GET") {
      try {
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        const accountId = url.searchParams.get("accountId") || "acc_primary";
        const acc = await TreasuryAccountsRepo.getAccountById(accountId);
        if (!acc || (acc.company_id && acc.company_id !== companyId)) {
          return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Account '${accountId}' does not belong to active tenant.` });
        }
        const currency = (url.searchParams.get("currency") as "USD" | "EUR") || "USD";
        const instructions = await this.fiatFundingService.getFiatWireInstructions({ accountId, currency });
        return this.sendJson(req, res, 200, { success: true, data: instructions });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/funding/fiat/deposit-reconcile" && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const accountId = body.accountId || body.targetAccountId;
        if (accountId) {
          const acc = await TreasuryAccountsRepo.getAccountById(accountId);
          if (!acc || (acc.company_id && acc.company_id !== companyId)) {
            return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Account '${accountId}' does not belong to active tenant.` });
          }
        }
        const depositReference = body.depositReference || body.wireReference;
        const amountUsdc = Number(body.amountUsdc ?? body.amountUsd ?? 0);
        const result = await this.fiatFundingService.recordFiatDeposit({
          ...body,
          accountId,
          depositReference,
          amountUsdc,
        });
        this.broadcastSseEvent("deposit:confirmed", { companyId, accountId, amountUsdc, depositReference, result }, companyId);
        return this.sendJson(req, res, 200, { success: true, data: result });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/disbursals/fiat" && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        if (body.accountId) {
          const acc = await TreasuryAccountsRepo.getAccountById(body.accountId);
          if (!acc || (acc.company_id && acc.company_id !== companyId)) {
            return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Account '${body.accountId}' does not belong to active tenant.` });
          }
        }
        const router = new UniversalPaymentRouter();
        const result = await router.routeAndExecute({
          intent: {
            intentId: body.intentId || `INTENT_FIAT_${Date.now()}`,
            primaryAccountId: body.accountId,
            vendorId: body.vendorId,
            vendorName: body.vendorName || body.vendorId,
            amountUsdc: Number(body.amountUsdc),
            beneficiaryBank: body.beneficiaryBank,
            declaredReason: body.declaredReason || "Vendor traditional bank settlement via Rail 5",
            invoiceId: body.invoiceId,
          },
          overrideRail: "FIAT_PAYOUT",
          adminSignature: body.adminSignature,
          clearanceCode: body.clearanceCode,
          sprsRequestId: body.sprsRequestId,
        });
        return this.sendJson(req, res, result.success ? 200 : 400, result);
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    // Note: GET /api/payments is handled by modular payablesRouter

    // ─────────────────────────────────────────────────────────────────────────────
    // CATEGORY 8: ONBOARDING WIZARD & MATH RULES QA APIS
    // ─────────────────────────────────────────────────────────────────────────────
    if (pathname === "/api/onboarding/discovery" && method === "POST") {
      try {
        const body = await this.parseBody(req).catch(() => ({}));
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const jobId = `job_disc_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

        const jobEntry: {
          jobId: string;
          companyId: string;
          status: "PENDING" | "RUNNING" | "COMPLETED" | "FAILED";
          progress: number;
          result?: any;
          error?: string;
          createdAt: number;
          completedAt?: number;
        } = {
          jobId,
          companyId,
          status: "RUNNING",
          progress: 10,
          createdAt: Date.now(),
        };
        this.discoveryJobs.set(jobId, jobEntry);
        await DiscoveryJobRepo.createJob({ jobId, companyId, status: "RUNNING", progress: 10 }).catch(() => {});

        // Run asynchronous intake discovery background job without blocking HTTP response
        (async () => {
          try {
            const agent = new IntakeDiscoveryAgent({ companyId });
            jobEntry.progress = 35;
            await DiscoveryJobRepo.updateJob(jobId, { progress: 35 }).catch(() => {});
            const result = await agent.synthesizeAllSources();
            jobEntry.status = "COMPLETED";
            jobEntry.progress = 100;
            (jobEntry as any).result = result;
            (jobEntry as any).completedAt = Date.now();
            await DiscoveryJobRepo.updateJob(jobId, { status: "COMPLETED", progress: 100, result }).catch(() => {});
            this.broadcastSseEvent("discovery:completed", { jobId, companyId, totalSpend: result.totalCommittedMonthlySpendUsdc });
          } catch (jobErr: any) {
            jobEntry.status = "FAILED";
            jobEntry.progress = 100;
            (jobEntry as any).error = jobErr.message;
            (jobEntry as any).completedAt = Date.now();
            await DiscoveryJobRepo.updateJob(jobId, { status: "FAILED", progress: 100, error: jobErr.message }).catch(() => {});
            this.broadcastSseEvent("discovery:failed", { jobId, companyId, error: jobErr.message });
          }
        })();

        return this.sendJson(req, res, 202, {
          success: true,
          jobId,
          status: "RUNNING",
          progress: 10,
          message: "Intake discovery background job initiated across MCP, ERPs, and vendor connectors.",
        });
      } catch (err: any) {
        return this.sendJson(req, res, 400, { success: false, error: err.message });
      }
    }

    if (pathname.startsWith("/api/onboarding/discovery") && method === "GET") {
      const parts = pathname.split("/");
      const jobId = parts[4]; // /api/onboarding/discovery/:jobId
      const companyId = resolveTenantId(url.searchParams.get("companyId"));

      if (!jobId) {
        const tenantJobs = Array.from(this.discoveryJobs.values())
          .filter((j) => j.companyId === companyId)
          .sort((a, b) => b.createdAt - a.createdAt);
        return this.sendJson(req, res, 200, { success: true, count: tenantJobs.length, jobs: tenantJobs });
      }

      let job: any = this.discoveryJobs.get(jobId);
      if (!job) {
        const dbJob = await DiscoveryJobRepo.getJob(jobId).catch(() => null);
        if (dbJob) {
          job = {
            jobId: dbJob.job_id,
            companyId: dbJob.company_id,
            status: dbJob.status,
            progress: dbJob.progress,
            result: dbJob.result,
            error: dbJob.error,
            createdAt: dbJob.created_at ? new Date(dbJob.created_at).getTime() : Date.now(),
          };
        }
      }
      if (!job) {
        return this.sendJson(req, res, 404, { success: false, error: `Discovery job '${jobId}' not found.` });
      }
      if (job.companyId !== companyId) {
        return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Discovery job does not belong to active tenant.` });
      }

      return this.sendJson(req, res, 200, {
        success: true,
        ...job,
      });
    }

    if (pathname === "/api/onboarding/session" && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const result = await this.orchestrator.onboardingMachine.startOnboarding({ ...body, companyId });
        return this.sendJson(req, res, result.success ? 200 : 400, result);
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname.startsWith("/api/onboarding/session/") && method === "GET") {
      const parts = pathname.split("/");
      const sessionId = parts[4];
      try {
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        const session = await WizardSessionRepo.getSession(sessionId);
        if (!session) {
          return this.sendJson(req, res, 404, { success: false, error: `Wizard session '${sessionId}' not found.` });
        }
        if (session.company_id && session.company_id !== companyId) {
          return this.sendJson(req, res, 403, {
            success: false,
            error: `FORBIDDEN: Wizard session '${sessionId}' does not belong to active tenant.`,
          });
        }
        return this.sendJson(req, res, 200, { success: true, session });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/onboarding/step" && method === "POST") {
      const body = await this.parseBody(req);
      try {
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        if (!body.sessionId) {
          return this.sendJson(req, res, 400, { success: false, error: "VALIDATION_ERROR: 'sessionId' is required." });
        }
        const existingSession = await WizardSessionRepo.getSession(body.sessionId);
        if (!existingSession) {
          return this.sendJson(req, res, 404, { success: false, error: `Wizard session '${body.sessionId}' not found.` });
        }
        if (existingSession.company_id && existingSession.company_id !== companyId) {
          return this.sendJson(req, res, 403, {
            success: false,
            error: `FORBIDDEN: Wizard session '${body.sessionId}' does not belong to active tenant.`,
          });
        }
        const result = await this.orchestrator.onboardingMachine.submitStep(
          body.sessionId,
          body.step,
          body.payload
        );
        this.broadcastSseEvent(
          "state_machine:transition",
          { machine: "OnboardingStateMachine", trigger: "submitStep", step: body.step, sessionId: body.sessionId, companyId, timestamp: Date.now() },
          companyId
        );
        return this.sendJson(req, res, result.success ? 200 : 400, result);
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/onboarding/activate" && method === "POST") {
      const body = await this.parseBody(req);
      try {
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        if (!body.sessionId) {
          return this.sendJson(req, res, 400, { success: false, error: "VALIDATION_ERROR: 'sessionId' is required." });
        }
        const existingSession = await WizardSessionRepo.getSession(body.sessionId);
        if (!existingSession) {
          return this.sendJson(req, res, 404, { success: false, error: `Wizard session '${body.sessionId}' not found.` });
        }
        if (existingSession.company_id && existingSession.company_id !== companyId) {
          return this.sendJson(req, res, 403, {
            success: false,
            error: `FORBIDDEN: Wizard session '${body.sessionId}' does not belong to active tenant.`,
          });
        }
        const result = await this.orchestrator.onboardingMachine.activateOrganization(body.sessionId);
        this.broadcastSseEvent(
          "state_machine:transition",
          { machine: "OnboardingStateMachine", trigger: "activateOrganization", sessionId: body.sessionId, companyId, timestamp: Date.now() },
          companyId
        );
        return this.sendJson(req, res, result.success ? 200 : 400, result);
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/onboarding/qa/questions" && method === "GET") {
      const category = url.searchParams.get("category") as any;
      try {
        const questions = category
          ? this.mathEngine.getQuestionsByCategory(category)
          : this.mathEngine.getAllQuestions();
        return this.sendJson(req, res, 200, { success: true, count: questions.length, questions });
      } catch (err: any) {
        return this.sendJson(req, res, 400, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/onboarding/qa/evaluate" && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const results = this.mathEngine.evaluateAnswers(body.answers || []);
        if (body.persist !== false) {
          await this.mathEngine.persistQAResponses(companyId, results, {
            accountId: body.accountId,
            liabilityId: body.liabilityId,
          });
        }
        return this.sendJson(req, res, 200, { success: true, companyId, results });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // CATEGORY 9: ERP SYNCHRONIZATION & MODEL CONTEXT PROTOCOL (MCP) APIS
    // ─────────────────────────────────────────────────────────────────────────────
    if (
      (pathname === "/api/integrations/oauth/connect" ||
        pathname === "/api/integrations/oauth/authorize" ||
        pathname === "/api/integrations/oauth/start") &&
      (method === "GET" || method === "POST")
    ) {
      try {
        const body = method === "POST" ? await this.parseBody(req).catch(() => ({})) : {};
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const provider = String(body.provider || url.searchParams.get("provider") || "GOOGLE_WORKSPACE")
          .trim()
          .toUpperCase();
        const state = this.generateOAuthState(companyId, provider);
        const callbackUrl = `http://${req.headers.host || `localhost:${this.port}`}/api/integrations/oauth/callback`;
        return this.sendJson(req, res, 200, {
          success: true,
          companyId,
          provider,
          state,
          expiresInSeconds: Math.floor(OAUTH_STATE_TTL_MS / 1000),
          callbackUrl,
        });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/integrations/erp/status" && method === "GET") {
      try {
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        const checkpoint = await ErpSyncRepo.getLatestSyncCheckpoint(companyId);
        return this.sendJson(req, res, 200, { success: true, status: checkpoint || { status: "DISCONNECTED" } });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/integrations/mcp/extract" && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const connector = new McpAppConnector({
          companyId,
          googleAppsConnected: true,
          microsoftAppsConnected: true,
        });
        const mcpData = await connector.aggregateAllCompanyAppData();
        return this.sendJson(req, res, 200, { success: true, companyId, extracted: mcpData });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/integrations/credentials" && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const provider = body.provider;
        const accessToken = body.accessToken || body.apiKey || body.token;

        if (!provider || !accessToken) {
          return this.sendJson(req, res, 400, { success: false, error: "VALIDATION_ERROR: 'provider' and 'accessToken' (or 'apiKey') are required." });
        }

        const record = await TenantOAuthRepo.storeToken({
          company_id: companyId,
          provider,
          access_token_encrypted: encryptSecret(String(accessToken)),
          refresh_token_encrypted: body.refreshToken ? encryptSecret(String(body.refreshToken)) : null,
          token_scope: body.scope || null,
          expires_at: body.expiresAt ? new Date(body.expiresAt) : null,
          session_metadata: body.metadata || {},
        });

        return this.sendJson(req, res, 200, {
          success: true,
          companyId,
          provider: record.provider,
          status: "CONNECTED",
          message: `Credentials stored successfully for ${record.provider}.`,
        });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // CATEGORY 10: SYSTEM GOVERNANCE, CIRCUIT BREAKERS & POLICIES APIS
    // ─────────────────────────────────────────────────────────────────────────────
    if (pathname === "/api/governance/readiness" && method === "GET") {
      try {
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        const report = await this.productionReadinessService.auditProductionReadiness(companyId);
        return this.sendJson(req, res, 200, { success: true, companyId, report });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/governance/circuit-breaker" && method === "POST") {
      if (auth.role === "AUDITOR_VIEWER") {
        return this.sendJson(req, res, 403, { success: false, error: "FORBIDDEN: Read-only Auditor role cannot trigger circuit breaker." });
      }
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const reason = body.reason || "Manual emergency shutdown triggered by administrator.";
        const triggeredAt = new Date().toISOString();
        const actor = auth.session?.operatorId || auth.user?.user_id || "ADMIN";
        await ProductionReadinessService.triggerCircuitBreaker(reason, actor);
        this.broadcastSseEvent(
          "circuit_breaker:tripped",
          {
            active: true,
            companyId,
            reason,
            triggeredAt,
            actor,
          },
          companyId
        );
        return this.sendJson(req, res, 200, {
          success: true,
          companyId,
          circuitBreaker: {
            active: true,
            reason,
            triggeredAt,
          },
        });
      } catch (err: any) {
        const status = err.message?.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/governance/circuit-breaker/disarm" && method === "POST") {
      if (auth.role !== "OWNER" && auth.role !== "CFO" && auth.role !== "MASTER_ADMIN") {
        return this.sendJson(req, res, 403, {
          success: false,
          error: "FORBIDDEN: Only Owners, CFOs, and Master Admins can disarm the emergency circuit breaker.",
        });
      }
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const clearanceCode = typeof body?.clearanceCode === "string" ? body.clearanceCode.trim() : "";
        if (!clearanceCode) {
          return this.sendJson(req, res, 400, {
            success: false,
            error: "VALIDATION_ERROR: 'clearanceCode' is required to disarm the emergency circuit breaker.",
          });
        }
        const disarmedAt = new Date().toISOString();
        const adminIdentifier = auth.user?.email || auth.user?.user_id || auth.session?.operatorId || "admin";
        await ProductionReadinessService.disarmCircuitBreaker(adminIdentifier, clearanceCode);
        this.broadcastSseEvent(
          "circuit_breaker:disarmed",
          {
            active: false,
            companyId,
            disarmedAt,
            actor: adminIdentifier,
          },
          companyId
        );
        return this.sendJson(req, res, 200, {
          success: true,
          companyId,
          circuitBreaker: {
            active: false,
            disarmedAt,
          },
        });
      } catch (err: any) {
        const status = err.message?.startsWith("FORBIDDEN") || err.message?.includes("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/governance/policies" && method === "GET") {
      try {
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        const policies = await TenantPolicyManager.getInstance().getActiveProfile(companyId);
        return this.sendJson(req, res, 200, { success: true, companyId, policies });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/governance/policies" && method === "PUT") {
      if (auth.role !== "OWNER" && auth.role !== "CFO" && auth.role !== "MASTER_ADMIN") {
        return this.sendJson(req, res, 403, {
          success: false,
          error: "FORBIDDEN: Only Owners, CFOs, and Master Admins can update governance policies.",
        });
      }
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const updated = await TenantPolicyManager.getInstance().mutatePolicy(companyId, (current) => ({
          ...current,
          spending_limits: body.spendingLimits || body.spending_limits || current.spending_limits,
          investment_rules: body.investmentRules || body.investment_rules || current.investment_rules,
          declared_policies: body.declaredPolicies || body.declared_policies || current.declared_policies,
        }));
        return this.sendJson(req, res, 200, { success: true, companyId, policies: updated });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // CATEGORY 12: OPERATIONAL STATE MACHINE TRIGGERS & DISBURSALS
    // ─────────────────────────────────────────────────────────────────────────────
    if (pathname === "/api/events/balance-mutation" && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        if (body.accountId) {
          const acc = await TreasuryAccountsRepo.getAccountById(body.accountId);
          if (!acc || (acc.company_id && acc.company_id !== companyId)) {
            return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Account '${body.accountId}' does not belong to active tenant.` });
          }
        }
        const result = await this.orchestrator.onBalanceMutation({ ...body, companyId });
        this.broadcastSseEvent(
          "state_machine:transition",
          { machine: "YieldRebalancingStateMachine", trigger: "onBalanceMutation", companyId, accountId: body.accountId, result, timestamp: Date.now() },
          companyId
        );
        return this.sendJson(req, res, result.success ? 200 : 400, result);
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/disbursal/trigger-due" && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        let liability = body.liability;
        if (!liability && body.liabilityId) {
          liability = await LiabilityRepo.getLiabilityById(body.liabilityId);
          if (!liability) {
            return this.sendJson(req, res, 404, {
              success: false,
              error: `Liability '${body.liabilityId}' not found.`,
            });
          }
        }
        if (!liability) {
          return this.sendJson(req, res, 400, {
            success: false,
            error: "VALIDATION_ERROR: Either 'liability' or 'liabilityId' is required.",
          });
        }
        const liabAccountId = liability.accountId || liability.account_id;
        if (liabAccountId) {
          const acc = await TreasuryAccountsRepo.getAccountById(liabAccountId);
          if (!acc || (acc.company_id && acc.company_id !== companyId)) {
            return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Liability account '${liabAccountId}' does not belong to active tenant.` });
          }
        }
        if (liability.company_id && liability.company_id !== companyId) {
          return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Liability does not belong to active tenant.` });
        }
        const result = await this.orchestrator.onDueLiabilityDisbursal(liability);
        this.broadcastSseEvent(
          "state_machine:transition",
          { machine: "LiabilityDisbursalStateMachine", trigger: "onDueLiabilityDisbursal", companyId, liabilityId: liability.liability_id || liability.liabilityId, result, timestamp: Date.now() },
          companyId
        );
        return this.sendJson(req, res, result.success ? 200 : 400, result);
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/payments/ad-hoc" && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        if (body.accountId) {
          const acc = await TreasuryAccountsRepo.getAccountById(body.accountId);
          if (!acc || (acc.company_id && acc.company_id !== companyId)) {
            return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Account '${body.accountId}' does not belong to active tenant.` });
          }
        }
        const result = await this.orchestrator.onAdHocPaymentRequest({ ...body, companyId });
        this.broadcastSseEvent(
          "state_machine:transition",
          { machine: "AdHocPaymentStateMachine", trigger: "onAdHocPaymentRequest", companyId, accountId: body.accountId, result, timestamp: Date.now() },
          companyId
        );
        return this.sendJson(req, res, result.success ? 200 : 400, result);
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname === "/api/disbursals/manual" && method === "POST") {
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const sourceAccountId = body.sourceAccountId || body.accountId;
        if (sourceAccountId) {
          const acc = await TreasuryAccountsRepo.getAccountById(sourceAccountId);
          if (!acc || (acc.company_id && acc.company_id !== companyId)) {
            return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Source account '${sourceAccountId}' does not belong to active tenant.` });
          }
        }
        const result = await this.manualDisbursalService.executeManualDisbursal({
          companyId,
          sourceAccountId,
          vendorId: body.vendorId,
          vendorName: body.vendorName || body.vendorId,
          amountUsdc: Number(body.amountUsdc),
          paymentRail: body.paymentRail,
          fiatDetails: body.fiatDetails,
          cryptoDetails: body.cryptoDetails,
          declaredReason: body.declaredReason || "Manual payment initiated by user",
          invoiceId: body.invoiceId,
          poReference: body.poReference,
          category: body.category,
          adminSignature: body.adminSignature,
          clearanceCode: body.clearanceCode,
        });
        return this.sendJson(req, res, result.success ? 200 : 400, result);
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname.startsWith("/api/accounts/") && pathname.endsWith("/funding-options") && method === "GET") {
      const parts = pathname.split("/");
      const accountId = parts[3];
      try {
        const companyId = resolveTenantId(url.searchParams.get("companyId"));
        const acc = await TreasuryAccountsRepo.getAccountById(accountId);
        if (!acc || (acc.company_id && acc.company_id !== companyId)) {
          return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Account '${accountId}' does not belong to active tenant.` });
        }
        const result = await this.accountFundingService.getFundingOptions(accountId);
        return this.sendJson(req, res, 200, { success: true, data: result });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    if (pathname.startsWith("/api/accounts/") && pathname.endsWith("/fund") && method === "POST") {
      const parts = pathname.split("/");
      const accountId = parts[3];
      try {
        const body = await this.parseBody(req);
        const companyId = resolveTenantId(body.companyId || url.searchParams.get("companyId"));
        const acc = await TreasuryAccountsRepo.getAccountById(accountId);
        if (!acc || (acc.company_id && acc.company_id !== companyId)) {
          return this.sendJson(req, res, 403, { success: false, error: `FORBIDDEN: Account '${accountId}' does not belong to active tenant.` });
        }
        const methodRaw = (body.method || "").toUpperCase();
        let method = methodRaw;
        if (methodRaw === "CARD" || methodRaw === "CARD_ONRAMP") method = "FIAT_CARD_ONRAMP";
        else if (methodRaw === "ACH") method = "FIAT_ACH";
        else if (methodRaw === "FEDWIRE" || methodRaw === "WIRE") method = "FIAT_FEDWIRE";
        else if (methodRaw === "SEPA") method = "FIAT_SEPA";
        else if (methodRaw === "CRYPTO" || methodRaw === "NATIVE" || methodRaw === "ARC") method = "CRYPTO_ARC_NATIVE";

        const result = await this.accountFundingService.initiateFundingSession({
          accountId,
          method: method as any,
          amountUsdc: Number(body.amountUsdc),
          userEmail: body.userEmail,
          sourceChain: body.sourceChain,
          sourceToken: body.sourceToken,
        });
        return this.sendJson(req, res, 200, { success: true, data: result });
      } catch (err: any) {
        const status = err.message.startsWith("FORBIDDEN") ? 403 : 400;
        return this.sendJson(req, res, status, { success: false, error: err.message });
      }
    }

    return this.sendJson(req, res, 404, { error: "NOT_FOUND", pathname });
  }
}
