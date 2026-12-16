import crypto from "node:crypto";
import type { DomainRouter, RouteContext } from "./types.js";
import { DbClient } from "../../database/dbClient.js";
import { SwarmCoordinator, type AgentStreamEvent } from "../../agents/swarmCoordinator.js";
import { ContinuousContextManager } from "../../context/continuousContextManager.js";
import { VectorMemoryService } from "../../memory/vectorMemoryService.js";
import {
  generateDeterministicEmbedding,
  getRuntimeConfig,
  isSimulationAllowedForTenant,
  llmEngine,
  LlmProviderNotConfiguredError,
  LlmSimulationForbiddenError,
  runWithLlmTenantContext,
  testLlmConnection,
  updateRuntimeConfig,
  type LlmRuntimeModeInput,
} from "../../llm/llmEngine.js";
import { assertSafeExternalUrl, SsrfBlockedError } from "../../security/ssrfGuard.js";

const BLOCKED_ROLES = new Set(["VIEWER", "AUDITOR", "AUDITOR_VIEWER", ""]);
const OPERATOR_ROLES = new Set([
  "OWNER",
  "CFO",
  "ADMIN",
  "TREASURY_OFFICER",
  "TREASURY_MANAGER",
  "AP_SPECIALIST",
  "MASTER_ADMIN",
  "OPERATOR",
  "APPROVER",
  "API_SERVICE",
]);
const MEMORY_DELETE_ROLES = new Set(["OWNER", "ADMIN", "TREASURY_MANAGER", "MASTER_ADMIN"]);
const LLM_ADMIN_ROLES = new Set(["OWNER", "CFO", "ADMIN", "MASTER_ADMIN"]);
const VALID_LLM_MODES = new Set(["live", "simulated", "simulation"]);
const VALID_DOC_TYPES = new Set(["PO", "RECEIPT", "CONTRACT", "POLICY", "OTHER"]);

const DOC_TYPE_TO_COLLECTION: Record<string, string> = {
  PO: "erp_pos",
  RECEIPT: "delivery_receipts",
  CONTRACT: "msas",
  POLICY: "company_bylaws",
  OTHER: "company_documents",
};

const COLLECTION_TO_DOC_TYPE: Record<string, string> = {
  erp_pos: "PO",
  delivery_receipts: "RECEIPT",
  msas: "CONTRACT",
  company_bylaws: "POLICY",
  company_documents: "OTHER",
  episodic_memory: "OTHER",
};

interface AgentMetadataSpec {
  persona: string;
  role: string;
  canSign: boolean;
  canWriteLedger: boolean;
  description: string;
}

const AGENT_METADATA: Record<number, AgentMetadataSpec> = {
  100: {
    persona: "Entity & Genesis Architect",
    role: "ONBOARDING",
    canSign: true,
    canWriteLedger: false,
    description:
      "Ingests corporate truth, synthesizes policies, provisions Arc L1 wallets, and seeds tenant genesis ledgers.",
  },
  101: {
    persona: "Liquidity & Yield Orchestrator",
    role: "TREASURY_SENTINEL",
    canSign: true,
    canWriteLedger: false,
    description:
      "Monitors tripartite liquidity invariants (BE = BL + BY), executes Safe-to-Invest USYC sweeps, and triggers predictive recalls.",
  },
  102: {
    persona: "Forensic 3-Way Match & AP Auditor",
    role: "LIABILITY_RADAR",
    canSign: false,
    canWriteLedger: false,
    description:
      "Enforces strict PO/Receipt/Invoice 3-way matching, payee substitution defense, and exact 6-decimal liability staging.",
  },
  103: {
    persona: "Multi-Rail Settlement Router",
    role: "DISBURSAL_ROUTER",
    canSign: true,
    canWriteLedger: false,
    description:
      "Qualifies multi-account waterfall routes and executes deterministic crypto/fiat payouts with Keccak-256 idempotency.",
  },
  104: {
    persona: "Deterministic Enforcer & SPRS Gate",
    role: "POLICY_COMPLIANCE",
    canSign: false,
    canWriteLedger: false,
    description:
      "Evaluates reason-bearing intents against Tier A mathematical rules and Tier B bylaws, issuing clearance codes or SPRS escalations.",
  },
  105: {
    persona: "Tamper-Evident Journal Witness",
    role: "LEDGER_WITNESS",
    canSign: false,
    canWriteLedger: true,
    description:
      "Verifies onchain receipts and records document-linked double-entry vouchers in the hash-linked master system journal.",
  },
};

const TREASURY_STATE_MACHINES = [
  {
    name: "ONBOARDING_STATE_MACHINE",
    label: "Tenant Genesis & Onboarding",
    description:
      "Governs the unbroken transition from initial signup or workspace OAuth to full corporate activation and dashboard readiness.",
    states: [
      "UNINITIALIZED",
      "DISCOVERY_INGESTION",
      "DRAFT_SYNTHESIS",
      "QA_MATH_DERIVATION",
      "ACCOUNTS_CONFIGURED",
      "LIABILITIES_ATTACHED",
      "ATOMIC_ACTIVATION_PENDING",
      "COMPLETED_OPERATIONAL",
      "FAILED",
    ],
    transitions: [
      { from: "UNINITIALIZED", to: "DISCOVERY_INGESTION", trigger: "SIGNUP_TRIGGER" },
      { from: "DISCOVERY_INGESTION", to: "DRAFT_SYNTHESIS", trigger: "DATA_EXTRACTED" },
      { from: "DRAFT_SYNTHESIS", to: "QA_MATH_DERIVATION", trigger: "SUBMIT_STEP_2" },
      { from: "QA_MATH_DERIVATION", to: "ACCOUNTS_CONFIGURED", trigger: "SUBMIT_STEP_4" },
      { from: "ACCOUNTS_CONFIGURED", to: "LIABILITIES_ATTACHED", trigger: "SUBMIT_STEP_5" },
      { from: "LIABILITIES_ATTACHED", to: "ATOMIC_ACTIVATION_PENDING", trigger: "SUBMIT_STEP_6" },
      { from: "ATOMIC_ACTIVATION_PENDING", to: "COMPLETED_OPERATIONAL", trigger: "ATOMIC_ACTIVATION_TRIGGER" },
    ],
  },
  {
    name: "LIABILITY_DISCOVERY_STATE_MACHINE",
    label: "Liability Discovery & 3-Way Match",
    description:
      "Governs cognitive verification of incoming invoices, 3-Way Matching, payee substitution defense, and stealth price creep escalation.",
    states: [
      "PAYLOAD_RECEIVED",
      "FORENSIC_3_WAY_MATCH",
      "VENDOR_MASTER_VERIFIED",
      "PRICE_CREEP_DETECTED",
      "PAYEE_MISMATCH_REJECTED",
      "STAGED_SCHEDULED",
      "ESCALATED_TO_SPRS",
      "FAILED",
    ],
    transitions: [
      { from: "PAYLOAD_RECEIVED", to: "FORENSIC_3_WAY_MATCH", trigger: "RADAR_INSPECTION_STARTED" },
      { from: "FORENSIC_3_WAY_MATCH", to: "PAYEE_MISMATCH_REJECTED", trigger: "PAYEE_SUBSTITUTION_DETECTED" },
      { from: "FORENSIC_3_WAY_MATCH", to: "VENDOR_MASTER_VERIFIED", trigger: "VENDOR_VERIFIED" },
      { from: "VENDOR_MASTER_VERIFIED", to: "PRICE_CREEP_DETECTED", trigger: "STEALTH_PRICE_CREEP_EXCEEDED" },
      { from: "PRICE_CREEP_DETECTED", to: "ESCALATED_TO_SPRS", trigger: "SPRS_EMITTED" },
      { from: "VENDOR_MASTER_VERIFIED", to: "STAGED_SCHEDULED", trigger: "LIABILITY_SCHEDULED" },
    ],
  },
  {
    name: "YIELD_REBALANCING_STATE_MACHINE",
    label: "Yield Engine & Safe-to-Invest",
    description:
      "Evaluates Dynamic Record 1 & 2, filters internal settlement loops, swaps non-USDC inflows, and executes autonomous USYC sweeps/recalls.",
    states: [
      "MUTATION_DETECTED",
      "TOKEN_SWAP_CONVERTED",
      "INTERNAL_FILTERED",
      "DEBOUNCED",
      "RECORD_2_RECALCULATED",
      "SURPLUS_SWEEP_EXECUTED",
      "DEFICIT_RECALL_EXECUTED",
      "HYSTERESIS_SUPPRESSED",
      "PROTECTED_ACCOUNT_IGNORED",
      "FAILED",
    ],
    transitions: [
      { from: "MUTATION_DETECTED", to: "INTERNAL_FILTERED", trigger: "INTERNAL_SETTLEMENT_SUPPRESSED" },
      { from: "MUTATION_DETECTED", to: "TOKEN_SWAP_CONVERTED", trigger: "TOKEN_SWAPPED_TO_USDC" },
      { from: "MUTATION_DETECTED", to: "DEBOUNCED", trigger: "DEBOUNCE_PASSED" },
      { from: "DEBOUNCED", to: "RECORD_2_RECALCULATED", trigger: "SAFE_TO_INVEST_COMPUTED" },
      { from: "RECORD_2_RECALCULATED", to: "SURPLUS_SWEEP_EXECUTED", trigger: "SWEEP" },
      { from: "RECORD_2_RECALCULATED", to: "DEFICIT_RECALL_EXECUTED", trigger: "RECALL" },
      { from: "RECORD_2_RECALCULATED", to: "HYSTERESIS_SUPPRESSED", trigger: "NONE" },
      { from: "RECORD_2_RECALCULATED", to: "PROTECTED_ACCOUNT_IGNORED", trigger: "PROTECTED_ACCOUNT" },
    ],
  },
  {
    name: "LIABILITY_DISBURSAL_STATE_MACHINE",
    label: "Scheduled Liability Disbursal",
    description:
      "Executes due liabilities via predictive USYC recall, payroll-safe waterfall routing, DisbursalVault staging, dual-rail settlement, and witnessing.",
    states: [
      "DUE_WINDOW_REACHED",
      "PREDICTIVE_RECALL_EXECUTED",
      "WATERFALL_QUALIFIED",
      "CLEARANCE_GRANTED",
      "AWAITING_HUMAN_APPROVAL",
      "FUNDS_STAGED_IN_VAULT",
      "FIAT_OFFRAMP_DISPATCHED",
      "CRYPTO_PAYMENT_DISPATCHED",
      "WITNESSED_AND_SETTLED",
      "FAILED",
    ],
    transitions: [
      { from: "DUE_WINDOW_REACHED", to: "PREDICTIVE_RECALL_EXECUTED", trigger: "USYC_RECALL_AUTOMATED" },
      { from: "PREDICTIVE_RECALL_EXECUTED", to: "WATERFALL_QUALIFIED", trigger: "ROUTE_QUALIFIED" },
      { from: "WATERFALL_QUALIFIED", to: "AWAITING_HUMAN_APPROVAL", trigger: "POLICY_ESCALATION" },
      { from: "WATERFALL_QUALIFIED", to: "CLEARANCE_GRANTED", trigger: "POLICY_PERMITTED" },
      { from: "CLEARANCE_GRANTED", to: "FUNDS_STAGED_IN_VAULT", trigger: "DISBURSAL_VAULT_STAGED" },
      { from: "FUNDS_STAGED_IN_VAULT", to: "AWAITING_HUMAN_APPROVAL", trigger: "SPRS_ESCALATED" },
      { from: "FUNDS_STAGED_IN_VAULT", to: "FIAT_OFFRAMP_DISPATCHED", trigger: "FIAT_CONVERSION_INITIATED" },
      { from: "FUNDS_STAGED_IN_VAULT", to: "CRYPTO_PAYMENT_DISPATCHED", trigger: "ARC_L1_TRANSACTED" },
      { from: "FIAT_OFFRAMP_DISPATCHED", to: "WITNESSED_AND_SETTLED", trigger: "PAYMENT_CONFIRMED" },
      { from: "CRYPTO_PAYMENT_DISPATCHED", to: "WITNESSED_AND_SETTLED", trigger: "PAYMENT_CONFIRMED" },
    ],
  },
  {
    name: "AD_HOC_PAYMENT_STATE_MACHINE",
    label: "Ad-Hoc & Discretionary Disbursal",
    description:
      "Processes non-scheduled discretionary outflows through account qualification, SPRS human approval gates, vault staging, and witnessing.",
    states: [
      "REQUEST_RECEIVED",
      "ACCOUNT_QUALIFIED",
      "PREDICTIVE_RECALL_EXECUTED",
      "SPRS_APPROVAL_REQUIRED",
      "CLEARANCE_GRANTED",
      "STAGED_IN_DISBURSAL_VAULT",
      "FIAT_OR_CRYPTO_EXECUTED",
      "WITNESSED_AND_COMPLETED",
      "REJECTED_BY_ADMIN",
      "FAILED",
    ],
    transitions: [
      { from: "REQUEST_RECEIVED", to: "ACCOUNT_QUALIFIED", trigger: "ACCOUNT_SELECTED" },
      { from: "ACCOUNT_QUALIFIED", to: "SPRS_APPROVAL_REQUIRED", trigger: "SPRS_GENERATED" },
      { from: "ACCOUNT_QUALIFIED", to: "PREDICTIVE_RECALL_EXECUTED", trigger: "USYC_RECALL_TRIGGERED" },
      { from: "ACCOUNT_QUALIFIED", to: "STAGED_IN_DISBURSAL_VAULT", trigger: "VAULT_STAGING" },
      { from: "STAGED_IN_DISBURSAL_VAULT", to: "SPRS_APPROVAL_REQUIRED", trigger: "SPRS_ESCALATED" },
      { from: "STAGED_IN_DISBURSAL_VAULT", to: "WITNESSED_AND_COMPLETED", trigger: "SETTLED" },
    ],
  },
];

let tablesInitPromise: Promise<void> | null = null;
let cachedFallbackSwarm: SwarmCoordinator | null = null;
const serverFallbackSwarms = new WeakMap<object, SwarmCoordinator>();

interface TraceDispatcherEntry {
  baseCb?: (ev: AgentStreamEvent) => void;
  listeners: Map<symbol, (ev: AgentStreamEvent) => void>;
}
const swarmTraceDispatchers = new WeakMap<SwarmCoordinator, TraceDispatcherEntry>();

async function ensureSwarmTables(): Promise<void> {
  if (!tablesInitPromise) {
    tablesInitPromise = (async () => {
      await DbClient.query(`
        CREATE TABLE IF NOT EXISTS swarm_sessions (
          session_id VARCHAR(128) PRIMARY KEY,
          company_id VARCHAR(64) NOT NULL,
          created_by VARCHAR(128),
          title VARCHAR(255),
          created_at TIMESTAMPTZ DEFAULT NOW(),
          updated_at TIMESTAMPTZ DEFAULT NOW()
        );
      `);
      await DbClient.query(
        `CREATE INDEX IF NOT EXISTS idx_swarm_sessions_company ON swarm_sessions(company_id, updated_at DESC);`
      );
      await DbClient.query(`
        CREATE TABLE IF NOT EXISTS orchestration_runs (
          run_id VARCHAR(128) PRIMARY KEY,
          company_id VARCHAR(64) NOT NULL,
          machine_name VARCHAR(64) NOT NULL,
          instance_id VARCHAR(128) NOT NULL,
          current_state VARCHAR(64) NOT NULL,
          status VARCHAR(32) NOT NULL DEFAULT 'RUNNING',
          trigger VARCHAR(128),
          actor_agent VARCHAR(64),
          sprs_request_id VARCHAR(64),
          payload JSONB NOT NULL DEFAULT '{}'::jsonb,
          created_at TIMESTAMPTZ DEFAULT NOW(),
          updated_at TIMESTAMPTZ DEFAULT NOW()
        );
      `);
      await DbClient.query(
        `CREATE INDEX IF NOT EXISTS idx_orchestration_runs_company ON orchestration_runs(company_id, updated_at DESC);`
      );
    })().catch((err) => {
      tablesInitPromise = null;
      throw err;
    });
  }
  await tablesInitPromise;
}

function getNormalizedRole(ctx: RouteContext): string {
  return (ctx.auth.role || "").toUpperCase();
}

function enforceOperatorRbac(ctx: RouteContext, action: string): boolean {
  const role = getNormalizedRole(ctx);
  if (BLOCKED_ROLES.has(role) || !OPERATOR_ROLES.has(role)) {
    ctx.sendJson(403, {
      success: false,
      error: "FORBIDDEN",
      message: `Insufficient role permissions to ${action}.`,
    });
    return false;
  }
  return true;
}

function enforceMemoryDeleteRbac(ctx: RouteContext): boolean {
  const role = getNormalizedRole(ctx);
  if (BLOCKED_ROLES.has(role) || !MEMORY_DELETE_ROLES.has(role)) {
    ctx.sendJson(403, {
      success: false,
      error: "FORBIDDEN",
      message:
        "Only OWNER, ADMIN, TREASURY_MANAGER, or MASTER_ADMIN roles may delete vector memory documents.",
    });
    return false;
  }
  return true;
}

function enforceLlmAdminRbac(ctx: RouteContext, action: string): boolean {
  const role = getNormalizedRole(ctx);
  if (BLOCKED_ROLES.has(role) || !LLM_ADMIN_ROLES.has(role)) {
    ctx.sendJson(403, {
      success: false,
      error: "FORBIDDEN",
      message: `Insufficient role permissions to ${action}. Only OWNER, CFO, ADMIN, or MASTER_ADMIN may update LLM configuration.`,
    });
    return false;
  }
  return true;
}

function getActorLabel(ctx: RouteContext): string {
  return (
    ctx.auth.user?.email ||
    ctx.auth.user?.user_id ||
    ctx.auth.session?.operatorId ||
    "operator"
  );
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

function safeDecode(ctx: RouteContext, segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    ctx.sendJson(400, {
      success: false,
      error: "BAD_REQUEST",
      message: "Malformed URL path segment.",
    });
    return null;
  }
}

function emitTenantSse(
  ctx: RouteContext,
  eventType: string,
  data: Record<string, any>
): void {
  const payload = { ...data, companyId: ctx.tenantId };
  const fn =
    (ctx as any).broadcastSseEvent ??
    ctx.server?.broadcastSseEvent?.bind(ctx.server);
  if (typeof fn === "function") {
    fn(eventType, payload, ctx.tenantId);
  }
}

function getSwarmInstance(ctx: RouteContext): SwarmCoordinator {
  if (ctx.swarm) {
    return ctx.swarm;
  }
  const serverRef = ctx.server;
  if (serverRef && typeof serverRef === "object") {
    let instance = serverFallbackSwarms.get(serverRef);
    if (!instance) {
      instance = new SwarmCoordinator({
        onEvent: (event: AgentStreamEvent) => {
          const companyId = event.companyId;
          if (companyId) {
            serverRef.broadcastSseEvent?.(event.type, event, companyId);
          }
        },
      });
      serverFallbackSwarms.set(serverRef, instance);
    }
    return instance;
  }
  if (!cachedFallbackSwarm) {
    cachedFallbackSwarm = new SwarmCoordinator();
  }
  return cachedFallbackSwarm;
}

function chunkDocumentText(text: string, chunkSize = 800): string[] {
  const trimmed = text.trim();
  if (trimmed.length <= chunkSize) {
    return [trimmed];
  }
  const chunks: string[] = [];
  let cursor = 0;
  while (cursor < trimmed.length) {
    chunks.push(trimmed.slice(cursor, cursor + chunkSize));
    cursor += chunkSize;
  }
  return chunks;
}

function computeCosineSimilarity(a: number[], b: number[]): number {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const av = Number(a[i]) || 0;
    const bv = Number(b[i]) || 0;
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0 || !Number.isFinite(denom)) {
    return 0;
  }
  return Math.max(0, Math.min(1, dot / denom));
}

async function embedWithFallback(text: string, companyId?: string): Promise<number[]> {
  try {
    const vec = await runWithLlmTenantContext(companyId, () => llmEngine.embedText(text));
    if (Array.isArray(vec) && vec.length > 0) {
      return vec;
    }
  } catch {
    // Fall back to deterministic embedding
  }
  return generateDeterministicEmbedding(text);
}

async function verifyOrRegisterSession(
  ctx: RouteContext,
  requestedSessionId: unknown,
  titleHint: string
): Promise<string | null> {
  await ensureSwarmTables();

  if (requestedSessionId !== undefined && requestedSessionId !== null) {
    if (typeof requestedSessionId !== "string" || requestedSessionId.trim().length === 0) {
      ctx.sendJson(400, {
        success: false,
        error: "BAD_REQUEST",
        message: "sessionId must be a non-empty string.",
      });
      return null;
    }
    const cleanId = requestedSessionId.trim();
    if (cleanId.length > 64) {
      ctx.sendJson(400, {
        success: false,
        error: "BAD_REQUEST",
        message: "sessionId must be at most 64 characters.",
      });
      return null;
    }

    const existing = await DbClient.query<{ session_id: string; company_id: string }>(
      `SELECT session_id, company_id FROM swarm_sessions WHERE session_id = $1 LIMIT 1;`,
      [cleanId]
    );
    if (existing.rows.length > 0) {
      if (existing.rows[0].company_id !== ctx.tenantId) {
        ctx.sendJson(404, {
          success: false,
          error: "NOT_FOUND",
          message: "Context session not found.",
        });
        return null;
      }
      await DbClient.query(
        `UPDATE swarm_sessions SET updated_at = NOW() WHERE session_id = $1 AND company_id = $2;`,
        [cleanId, ctx.tenantId]
      );
      return cleanId;
    }

    // Prevent claiming an orphan legacy session_id already present in agent_continuous_context
    const legacyCheck = await DbClient.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM agent_continuous_context WHERE session_id = $1;`,
      [cleanId]
    );
    if (Number(legacyCheck.rows[0]?.cnt || 0) > 0) {
      ctx.sendJson(404, {
        success: false,
        error: "NOT_FOUND",
        message: "Context session not found.",
      });
      return null;
    }

    await DbClient.query(
      `INSERT INTO swarm_sessions (session_id, company_id, created_by, title)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (session_id) DO NOTHING;`,
      [cleanId, ctx.tenantId, getActorLabel(ctx), titleHint.slice(0, 250)]
    );

    const recheck = await DbClient.query<{ company_id: string }>(
      `SELECT company_id FROM swarm_sessions WHERE session_id = $1 LIMIT 1;`,
      [cleanId]
    );
    if (recheck.rows.length === 0 || recheck.rows[0].company_id !== ctx.tenantId) {
      ctx.sendJson(404, {
        success: false,
        error: "NOT_FOUND",
        message: "Context session not found.",
      });
      return null;
    }
    return cleanId;
  }

  const generatedId = `sess_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
  await DbClient.query(
    `INSERT INTO swarm_sessions (session_id, company_id, created_by, title)
     VALUES ($1, $2, $3, $4);`,
    [generatedId, ctx.tenantId, getActorLabel(ctx), titleHint.slice(0, 250)]
  );
  return generatedId;
}

async function requireOwnedSession(
  ctx: RouteContext,
  sessionId: string
): Promise<{ session_id: string; title: string | null; created_at: Date; updated_at: Date } | null> {
  await ensureSwarmTables();
  const res = await DbClient.query<{
    session_id: string;
    title: string | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT session_id, title, created_at, updated_at
     FROM swarm_sessions
     WHERE session_id = $1 AND company_id = $2
     LIMIT 1;`,
    [sessionId, ctx.tenantId]
  );
  if (res.rows.length === 0) {
    ctx.sendJson(404, {
      success: false,
      error: "NOT_FOUND",
      message: "Context session not found.",
    });
    return null;
  }
  return res.rows[0];
}

function buildTraceFromExecution(
  capturedEvents: AgentStreamEvent[],
  agentId: string,
  agentName: string,
  toolCalls: any[]
): Array<Record<string, any>> {
  if (capturedEvents.length > 0) {
    return capturedEvents.map((ev, index) => ({
      step: index + 1,
      type: ev.type,
      agentId: ev.agentId,
      agentName: ev.agentName || agentName,
      timestamp: ev.timestamp,
      ...(ev.payload || {}),
    }));
  }

  const trace: Array<Record<string, any>> = [
    {
      step: 1,
      type: "agent:thinking",
      agentId,
      agentName,
      timestamp: new Date().toISOString(),
      status: "deliberating",
    },
  ];
  let stepNum = 2;
  for (const tc of toolCalls || []) {
    const toolName = tc?.name || tc?.function?.name || "tool";
    const args = tc?.args ?? {};
    trace.push({
      step: stepNum++,
      type: "agent:tool_call",
      agentId,
      agentName,
      timestamp: new Date().toISOString(),
      toolName,
      args,
    });
    trace.push({
      step: stepNum++,
      type: "agent:tool_result",
      agentId,
      agentName,
      timestamp: new Date().toISOString(),
      toolName,
      success: tc?.result?.success ?? true,
      data: tc?.result?.data ?? tc?.result ?? null,
      error: tc?.result?.error,
    });
  }
  return trace;
}

async function runWithTraceCapture<T>(
  ctx: RouteContext,
  swarm: SwarmCoordinator,
  sessionId: string,
  fn: () => Promise<T>
): Promise<{ result: T; captured: AgentStreamEvent[] }> {
  const captured: AgentStreamEvent[] = [];
  const hasSetCallback = typeof (swarm as any).setEventCallback === "function";
  if (!hasSetCallback) {
    const result = await fn();
    return { result, captured };
  }

  let entry = swarmTraceDispatchers.get(swarm);
  if (!entry) {
    const baseCb = (swarm as any).onEvent as ((ev: AgentStreamEvent) => void) | undefined;
    const listeners = new Map<symbol, (ev: AgentStreamEvent) => void>();
    entry = { baseCb, listeners };
    swarmTraceDispatchers.set(swarm, entry);

    swarm.setEventCallback((ev: AgentStreamEvent) => {
      if (entry!.baseCb) {
        try {
          entry!.baseCb(ev);
        } catch {
          // ignore callback errors from existing listeners
        }
      }
      for (const listener of entry!.listeners.values()) {
        try {
          listener(ev);
        } catch {
          // ignore per-request listener errors
        }
      }
    });
  }

  const listenerToken = Symbol("trace_capture");
  entry.listeners.set(listenerToken, (ev: AgentStreamEvent) => {
    if (ev.sessionId !== sessionId) return;
    if (ev.companyId && ev.companyId !== ctx.tenantId) return;
    captured.push(ev);
    if (!entry!.baseCb && !ctx.daemon) {
      emitTenantSse(ctx, ev.type, {
        agentId: ev.agentId,
        agentName: ev.agentName,
        sessionId: ev.sessionId,
        timestamp: ev.timestamp,
        payload: ev.payload,
      });
    }
  });

  try {
    const result = await fn();
    return { result, captured };
  } finally {
    entry.listeners.delete(listenerToken);
    if (entry.listeners.size === 0) {
      swarmTraceDispatchers.delete(swarm);
      swarm.setEventCallback(entry.baseCb);
    }
  }
}

async function insertTenantVectorDocument(params: {
  tenantId: string;
  collection: string;
  documentId: string;
  title: string;
  content: string;
  metadata: Record<string, any>;
}): Promise<{ id: string; chunkCount: number; createdAt: string }> {
  const vectorSvc = new VectorMemoryService(llmEngine);
  const usePgvector = await vectorSvc.isPgvectorAvailable();
  const chunks = chunkDocumentText(params.content, 800);

  await DbClient.query(
    `DELETE FROM enterprise_vector_memory WHERE company_id = $1 AND document_id = $2;`,
    [params.tenantId, params.documentId]
  );

  let firstId = "";
  let createdAt = new Date().toISOString();

  for (let i = 0; i < chunks.length; i++) {
    const chunkText = chunks[i];
    const embedding = await embedWithFallback(`${params.title}\n${chunkText}`, params.tenantId);
    const embeddingJson = JSON.stringify(embedding);

    let res;
    if (usePgvector) {
      const embeddingSql = `[${embedding.join(",")}]`;
      res = await DbClient.query<{ id: string; created_at: Date }>(
        `INSERT INTO enterprise_vector_memory
          (company_id, collection, document_id, title, chunk_index, content, metadata, embedding, embedding_json)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::vector, $9::jsonb)
         RETURNING id, created_at;`,
        [
          params.tenantId,
          params.collection,
          params.documentId,
          params.title,
          i,
          chunkText,
          JSON.stringify(params.metadata),
          embeddingSql,
          embeddingJson,
        ]
      );
    } else {
      res = await DbClient.query<{ id: string; created_at: Date }>(
        `INSERT INTO enterprise_vector_memory
          (company_id, collection, document_id, title, chunk_index, content, metadata, embedding_json)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)
         RETURNING id, created_at;`,
        [
          params.tenantId,
          params.collection,
          params.documentId,
          params.title,
          i,
          chunkText,
          JSON.stringify(params.metadata),
          embeddingJson,
        ]
      );
    }

    if (i === 0 && res.rows[0]) {
      firstId = res.rows[0].id;
      createdAt = res.rows[0].created_at
        ? new Date(res.rows[0].created_at).toISOString()
        : createdAt;
    }
  }

  return { id: firstId, chunkCount: chunks.length, createdAt };
}

function buildStarterDocuments() {
  return [
    {
      docType: "POLICY",
      collection: "company_bylaws",
      documentId: "BYLAWS-2026-TREASURY",
      title: "BizArc Corporate Treasury Policy & Governance Bylaws 2026",
      content: `ARTICLE 1: ARC L1 TREASURY MANAGEMENT
Section 1.1: All corporate liquidity shall be anchored on the Arc Layer-1 blockchain with USDC as the native settlement asset.
Section 1.2: Operating accounts shall maintain sufficient liquid buffer (min 20% above 7-day scheduled liabilities).
Section 1.3: All idle funds exceeding the target reserve shall be swept into ERC-4626 tokenized US Treasury yield vaults (USYC).
Section 1.4: Dual authorization: Payments exceeding 50,000 USDC require cryptographic EIP-712 human sign-off from designated treasury officers.
Section 1.5: Autonomous agent transactions are strictly capped at 25,000 USDC per transaction and 100,000 USDC daily per operating pool.`,
      metadata: { docType: "POLICY", category: "governance", effective_year: 2026, dual_sign_threshold: 50000 },
    },
    {
      docType: "CONTRACT",
      collection: "msas",
      documentId: "MSA-AWS-CLOUD-01",
      title: "Amazon Web Services Enterprise Master Services Agreement",
      content: `VENDOR MASTER: Amazon Web Services Inc. (Vendor ID: VEND-AWS-01)
AUTHORIZED SETTLEMENT ADDRESS: 0x1111111111111111111111111111111111111111
TERMS OF PAYMENT: Net-15 upon receipt of valid cryptographic billing manifest.
SERVICE DESCRIPTION: Cloud compute, PostgreSQL enterprise clusters, and bandwidth.
MONTHLY SPEND CAP: 20,000.000000 USDC. Any bill exceeding cap requires CFO approval.
PO LINKAGE MANDATE: All invoices must reference active purchase order PO-2026-AWS-01.`,
      metadata: {
        docType: "CONTRACT",
        vendor_id: "VEND-AWS-01",
        payout_address: "0x1111111111111111111111111111111111111111",
        monthly_cap: 20000,
      },
    },
    {
      docType: "PO",
      collection: "erp_pos",
      documentId: "PO-2026-AWS-01",
      title: "ERP Purchase Order PO-2026-AWS-01 (Odoo/ERPNext Linked)",
      content: `PURCHASE ORDER: PO-2026-AWS-01
STATUS: APPROVED
VENDOR: Amazon Web Services Inc.
APPROVED AMOUNT: 12,500.000000 USDC
DESCRIPTION: Q3/Q4 Cloud Infrastructure, GPU nodes, and Arc RPC endpoints.
MATCHING REQUIREMENT: Strict 3-Way Match required (PO + CloudWatch Usage Telemetry Receipt + Monthly Invoice).
PAYOUT DESTINATION: 0x1111111111111111111111111111111111111111`,
      metadata: {
        docType: "PO",
        po_number: "PO-2026-AWS-01",
        vendor_id: "VEND-AWS-01",
        amount_usdc: 12500,
        status: "APPROVED",
      },
    },
    {
      docType: "RECEIPT",
      collection: "delivery_receipts",
      documentId: "GRN-2026-AWS-01",
      title: "ERP Goods Receipt Note GRN-2026-AWS-01 / Cloud Telemetry Verification",
      content: `GOODS RECEIPT NOTE (GRN): GRN-2026-AWS-01
LINKED PO: PO-2026-AWS-01
VENDOR: Amazon Web Services Inc. (VEND-AWS-01)
STATUS: VERIFIED_DELIVERED
DELIVERY PROOF: AWS CloudWatch operational metrics confirm 100% compute node uptime, RPC endpoint SLA met, and egress bandwidth consumed as billed.
VERIFIED AMOUNT: 12,500.000000 USDC`,
      metadata: {
        docType: "RECEIPT",
        po_number: "PO-2026-AWS-01",
        grn_number: "GRN-2026-AWS-01",
        vendor_id: "VEND-AWS-01",
        amount_usdc: 12500,
        status: "VERIFIED_DELIVERED",
      },
    },
    {
      docType: "CONTRACT",
      collection: "msas",
      documentId: "MSA-DATADOG-02",
      title: "Datadog Enterprise Monitoring Master Subscription Agreement",
      content: `VENDOR MASTER: Datadog Inc. (Vendor ID: VEND-DD-02)
AUTHORIZED SETTLEMENT ADDRESS: 0x2222222222222222222222222222222222222222
TERMS OF PAYMENT: Monthly automated debit via DisbursalVault.
MONTHLY SUBSCRIPTION AMOUNT: 3,400.000000 USDC.
SERVICE DESCRIPTION: APM, Synthetics, Real-Time Log Ingestion and Security Audits.
PO LINKAGE MANDATE: Tied to blanket annual purchase order PO-2026-DD-02.`,
      metadata: {
        docType: "CONTRACT",
        vendor_id: "VEND-DD-02",
        payout_address: "0x2222222222222222222222222222222222222222",
        monthly_amount: 3400,
      },
    },
  ];
}

export const swarmRoutes: DomainRouter = async (ctx: RouteContext): Promise<boolean> => {
  const { pathname, method, url, tenantId, sendJson } = ctx;

  // ============================================================================
  // 1. GET /api/swarm/agents
  // ============================================================================
  if (pathname === "/api/swarm/agents" && method === "GET") {
    try {
      await ensureSwarmTables();
      const swarm = getSwarmInstance(ctx);
      const agentsList = swarm.getAllAgents();

      const statsMap = new Map<
        number,
        { lastRunAt: string | null; actions24h: number; lastAction: string | null }
      >();

      try {
        const statsRes = await DbClient.query<{
          agent_id: number;
          last_run_at: Date | null;
          actions_24h: string;
          last_action: string | null;
        }>(
          `SELECT c.agent_id,
                  MAX(c.created_at) AS last_run_at,
                  COUNT(*) FILTER (WHERE c.created_at >= NOW() - INTERVAL '24 hours')::text AS actions_24h,
                  (ARRAY_AGG(c.content ORDER BY c.created_at DESC, c.event_seq DESC))[1] AS last_action
           FROM agent_continuous_context c
           INNER JOIN swarm_sessions s ON s.session_id = c.session_id
           WHERE s.company_id = $1
           GROUP BY c.agent_id;`,
          [tenantId]
        );
        for (const row of statsRes.rows) {
          statsMap.set(Number(row.agent_id), {
            lastRunAt: row.last_run_at ? new Date(row.last_run_at).toISOString() : null,
            actions24h: Number(row.actions_24h || 0),
            lastAction: row.last_action ?? null,
          });
        }
      } catch {
        // Default cleanly to empty stats if continuous context table is not yet populated
      }

      const agents = agentsList.map((agent) => {
        const numericId = Number(agent.agentId);
        const meta = AGENT_METADATA[numericId] || {
          persona: agent.agentName,
          role: "SPECIALIST",
          canSign: false,
          canWriteLedger: false,
          description: "",
        };
        const stats = statsMap.get(numericId);
        const allowedTools = Array.isArray((agent as any).allowedTools)
          ? [...((agent as any).allowedTools as string[])]
          : [];
        return {
          id: `agent_${numericId}`,
          numericId,
          name: agent.agentName,
          persona: meta.persona,
          role: meta.role,
          canSign: meta.canSign,
          canWriteLedger: meta.canWriteLedger,
          allowedTools,
          status: "ACTIVE",
          lastRunAt: stats?.lastRunAt ?? null,
          lastAction: stats?.lastAction ?? null,
          actions24h: stats?.actions24h ?? 0,
          description: meta.description,
        };
      });

      sendJson(200, { success: true, agents });
      return true;
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "INTERNAL_ERROR",
        message: err?.message || "Failed to load swarm agents.",
      });
      return true;
    }
  }

  // ============================================================================
  // 2. LLM Config & Test Endpoints
  // ============================================================================
  if (pathname === "/api/llm/config" && method === "GET") {
    const config = getRuntimeConfig(tenantId);
    sendJson(200, {
      success: true,
      live: config.mode === "live",
      simulated: config.mode !== "live",
      simulationAllowed: config.simulationAllowed,
      configured: config.configured,
      config,
    });
    return true;
  }

  if (pathname === "/api/llm/config" && method === "PUT") {
    if (!enforceLlmAdminRbac(ctx, "update LLM configuration")) {
      return true;
    }
    const body = await safeParseBody<{
      mode?: unknown;
      provider?: unknown;
      model?: unknown;
      baseUrl?: unknown;
      apiKey?: unknown;
    }>(ctx);
    if (!body) return true;

    let normalizedMode: LlmRuntimeModeInput | undefined;
    if (body.mode !== undefined) {
      if (typeof body.mode !== "string") {
        sendJson(400, {
          success: false,
          error: "BAD_REQUEST",
          message: "mode must be 'live' or 'simulated'.",
        });
        return true;
      }
      const cleaned = body.mode.trim().toLowerCase();
      if (!VALID_LLM_MODES.has(cleaned)) {
        sendJson(400, {
          success: false,
          error: "BAD_REQUEST",
          message: "mode must be 'live' or 'simulated'.",
        });
        return true;
      }
      normalizedMode = cleaned as LlmRuntimeModeInput;
    }

    if (body.provider !== undefined && typeof body.provider !== "string") {
      sendJson(400, { success: false, error: "BAD_REQUEST", message: "provider must be a string." });
      return true;
    }
    if (body.model !== undefined && typeof body.model !== "string") {
      sendJson(400, { success: false, error: "BAD_REQUEST", message: "model must be a string." });
      return true;
    }
    if (body.baseUrl !== undefined && typeof body.baseUrl !== "string") {
      sendJson(400, { success: false, error: "BAD_REQUEST", message: "baseUrl must be a string." });
      return true;
    }
    if (body.apiKey !== undefined && typeof body.apiKey !== "string") {
      sendJson(400, { success: false, error: "BAD_REQUEST", message: "apiKey must be a string." });
      return true;
    }

    if (typeof body.baseUrl === "string" && body.baseUrl.trim().length > 0) {
      const trimmedUrl = body.baseUrl.trim();
      try {
        await assertSafeExternalUrl(trimmedUrl);
      } catch (err: any) {
        if (err instanceof SsrfBlockedError) {
          sendJson(400, {
            success: false,
            error: "INVALID_URL",
            message: err.message,
          });
          return true;
        }
        sendJson(400, {
          success: false,
          error: "INVALID_URL",
          message: err?.message || "Invalid baseUrl.",
        });
        return true;
      }
    }

    const wantsSimulation =
      normalizedMode === "simulated" ||
      normalizedMode === "simulation" ||
      (typeof body.provider === "string" && body.provider.trim().toLowerCase() === "simulation");

    if (wantsSimulation && !isSimulationAllowedForTenant(tenantId)) {
      sendJson(403, {
        success: false,
        error: "LLM_SIMULATION_FORBIDDEN",
        message:
          "Simulated LLM mode is restricted strictly to the seeded demo organization. Real organizations must run live LLM inference.",
      });
      return true;
    }

    let config;
    try {
      config = updateRuntimeConfig(
        {
          mode: normalizedMode,
          provider: body.provider as string | undefined,
          model: body.model as string | undefined,
          baseUrl: body.baseUrl as string | undefined,
          apiKey: body.apiKey as string | undefined,
        },
        tenantId
      );
    } catch (err: any) {
      if (err instanceof LlmSimulationForbiddenError || err?.code === "LLM_SIMULATION_FORBIDDEN") {
        sendJson(403, {
          success: false,
          error: "LLM_SIMULATION_FORBIDDEN",
          message: err.message,
        });
        return true;
      }
      sendJson(400, {
        success: false,
        error: "BAD_REQUEST",
        message: err?.message || "Invalid LLM configuration.",
      });
      return true;
    }

    sendJson(200, {
      success: true,
      live: config.mode === "live",
      simulated: config.mode !== "live",
      simulationAllowed: config.simulationAllowed,
      configured: config.configured,
      config,
    });
    return true;
  }

  if (
    (pathname === "/api/llm/test" || pathname === "/api/swarm/llm-config/test") &&
    method === "POST"
  ) {
    if (!enforceOperatorRbac(ctx, "test LLM connectivity")) {
      return true;
    }
    try {
      const result = await testLlmConnection(tenantId);
      sendJson(200, { success: true, ...result });
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "LLM_TEST_FAILED",
        message: err?.message || "LLM connectivity test failed.",
      });
    }
    return true;
  }

  // ============================================================================
  // 3. POST /api/swarm/chat
  // ============================================================================
  if (pathname === "/api/swarm/chat" && method === "POST") {
    if (!enforceOperatorRbac(ctx, "chat with the agent swarm")) {
      return true;
    }
    const body = await safeParseBody<{
      message?: unknown;
      sessionId?: unknown;
      agentId?: unknown;
    }>(ctx);
    if (!body) return true;

    if (typeof body.message !== "string" || body.message.trim().length === 0) {
      sendJson(400, {
        success: false,
        error: "BAD_REQUEST",
        message: "message must be a non-empty string.",
      });
      return true;
    }

    const message = body.message.trim();
    const swarm = getSwarmInstance(ctx);

    let explicitAgentId: string | undefined;
    if (body.agentId !== undefined && body.agentId !== null && String(body.agentId).trim() !== "") {
      const target = swarm.resolveAgent(String(body.agentId));
      if (!target) {
        sendJson(404, {
          success: false,
          error: "NOT_FOUND",
          message: `Unknown agent '${body.agentId}'.`,
        });
        return true;
      }
      explicitAgentId = String(target.agentId);
    }

    try {
      const effectiveSessionId = await verifyOrRegisterSession(
        ctx,
        body.sessionId,
        `Chat: ${message.slice(0, 80)}`
      );
      if (!effectiveSessionId) return true;

      const execMetadata = {
        companyId: tenantId,
        operatorId: getActorLabel(ctx),
        role: ctx.auth.role,
      };

      const { result, captured } = await runWithLlmTenantContext(tenantId, () =>
        runWithTraceCapture(
          ctx,
          swarm,
          effectiveSessionId,
          async () => {
            if (explicitAgentId) {
              const taskRes = await swarm.executeAgentTask(
                explicitAgentId,
                effectiveSessionId,
                message,
                execMetadata
              );
              return {
                reply: taskRes.result,
                agentId: taskRes.agentId,
                agentName: taskRes.agentName,
                toolCalls: taskRes.toolCalls || [],
                mode: taskRes.mode,
              };
            }
            const chatRes = await swarm.chat(effectiveSessionId, message, execMetadata);
            return {
              reply: chatRes.reply,
              agentId: chatRes.agentId,
              agentName: chatRes.agentName,
              toolCalls: chatRes.toolCalls || [],
              mode: chatRes.mode,
            };
          }
        )
      );

      await DbClient.query(
        `UPDATE swarm_sessions SET updated_at = NOW() WHERE session_id = $1 AND company_id = $2;`,
        [effectiveSessionId, tenantId]
      );

      const trace = buildTraceFromExecution(
        captured,
        result.agentId,
        result.agentName,
        result.toolCalls
      );

      if (!ctx.daemon && captured.length === 0) {
        for (const step of trace) {
          emitTenantSse(ctx, step.type, {
            agentId: result.agentId,
            agentName: result.agentName,
            sessionId: effectiveSessionId,
            timestamp: step.timestamp,
            payload: step,
          });
        }
      }

      sendJson(200, {
        success: true,
        sessionId: effectiveSessionId,
        reply: result.reply,
        agentId: result.agentId,
        agentName: result.agentName,
        trace,
        toolCalls: result.toolCalls,
        mode: result.mode,
      });
    } catch (err: any) {
      if (
        err instanceof LlmProviderNotConfiguredError ||
        err?.code === "LLM_PROVIDER_NOT_CONFIGURED" ||
        String(err?.message || "").includes("LLM_PROVIDER_NOT_CONFIGURED")
      ) {
        sendJson(503, {
          success: false,
          error: "LLM_PROVIDER_NOT_CONFIGURED",
          message: err?.message || "No live LLM API key is configured for this organization.",
        });
        return true;
      }
      sendJson(500, {
        success: false,
        error: "SWARM_EXECUTION_ERROR",
        message: err?.message || "Swarm chat execution failed.",
      });
    }
    return true;
  }

  // ============================================================================
  // 4. POST /api/swarm/agents/:id/execute
  // ============================================================================
  if (method === "POST") {
    const execMatch = pathname.match(/^\/api\/swarm\/agents\/([^/]+)\/execute$/);
    if (execMatch) {
      if (!enforceOperatorRbac(ctx, "execute a specialist agent task")) {
        return true;
      }
      const rawAgentId = safeDecode(ctx, execMatch[1]);
      if (rawAgentId === null) return true;

      const swarm = getSwarmInstance(ctx);
      const targetAgent = swarm.resolveAgent(rawAgentId);
      if (!targetAgent) {
        sendJson(404, {
          success: false,
          error: "NOT_FOUND",
          message: `Unknown agent '${rawAgentId}'.`,
        });
        return true;
      }

      const body = await safeParseBody<{
        task?: unknown;
        sessionId?: unknown;
        parameters?: unknown;
      }>(ctx);
      if (!body) return true;

      if (typeof body.task !== "string" || body.task.trim().length === 0) {
        sendJson(400, {
          success: false,
          error: "BAD_REQUEST",
          message: "task must be a non-empty string.",
        });
        return true;
      }

      if (
        body.parameters !== undefined &&
        (typeof body.parameters !== "object" ||
          body.parameters === null ||
          Array.isArray(body.parameters))
      ) {
        sendJson(400, {
          success: false,
          error: "BAD_REQUEST",
          message: "parameters must be a JSON object.",
        });
        return true;
      }

      const task = body.task.trim();

      try {
        const effectiveSessionId = await verifyOrRegisterSession(
          ctx,
          body.sessionId,
          `${targetAgent.agentName}: ${task.slice(0, 80)}`
        );
        if (!effectiveSessionId) return true;

        const rawParams = { ...((body.parameters as Record<string, any>) || {}) };
        delete rawParams.companyId;
        delete rawParams.company_id;

        const metadata = {
          ...rawParams,
          companyId: tenantId,
          operatorId: getActorLabel(ctx),
          role: ctx.auth.role,
        };

        const { result, captured } = await runWithLlmTenantContext(tenantId, () =>
          runWithTraceCapture(
            ctx,
            swarm,
            effectiveSessionId,
            () =>
              swarm.executeAgentTask(
                String(targetAgent.agentId),
                effectiveSessionId,
                task,
                metadata
              )
          )
        );

        await DbClient.query(
          `UPDATE swarm_sessions SET updated_at = NOW() WHERE session_id = $1 AND company_id = $2;`,
          [effectiveSessionId, tenantId]
        );

        const toolCalls = result.toolCalls || [];
        const trace = buildTraceFromExecution(
          captured,
          result.agentId,
          result.agentName,
          toolCalls
        );

        if (!ctx.daemon && captured.length === 0) {
          for (const step of trace) {
            emitTenantSse(ctx, step.type, {
              agentId: result.agentId,
              agentName: result.agentName,
              sessionId: effectiveSessionId,
              timestamp: step.timestamp,
              payload: step,
            });
          }
        }

        sendJson(200, {
          success: true,
          sessionId: effectiveSessionId,
          agentId: result.agentId,
          agentName: result.agentName,
          result: result.result,
          reply: result.result,
          trace,
          toolCalls,
          mode: result.mode,
        });
      } catch (err: any) {
        if (
          err instanceof LlmProviderNotConfiguredError ||
          err?.code === "LLM_PROVIDER_NOT_CONFIGURED" ||
          String(err?.message || "").includes("LLM_PROVIDER_NOT_CONFIGURED")
        ) {
          sendJson(503, {
            success: false,
            error: "LLM_PROVIDER_NOT_CONFIGURED",
            message: err?.message || "No live LLM API key is configured for this organization.",
          });
          return true;
        }
        sendJson(500, {
          success: false,
          error: "AGENT_EXECUTION_ERROR",
          message: err?.message || "Agent execution failed.",
        });
      }
      return true;
    }
  }

  // ============================================================================
  // 5-8. Continuous Context Sessions, Events, Episodes & Dual-Stream Compaction
  // ============================================================================
  if (pathname === "/api/context/sessions" && method === "GET") {
    try {
      await ensureSwarmTables();
      const res = await DbClient.query<{
        session_id: string;
        title: string | null;
        started_at: Date;
        last_event_at: Date;
        event_count: string;
        uncompacted_count: string;
        hot_chars: string;
        episode_count: string;
        last_compacted_at: Date | null;
      }>(
        `WITH ctx_stats AS (
           SELECT session_id,
                  COUNT(*) AS event_count,
                  COUNT(*) FILTER (WHERE is_compacted = FALSE) AS uncompacted_count,
                  COALESCE(SUM(LENGTH(content)) FILTER (WHERE is_compacted = FALSE), 0) AS hot_chars,
                  MAX(created_at) AS last_event_at
           FROM agent_continuous_context
           GROUP BY session_id
         ),
         ep_stats AS (
           SELECT session_id,
                  COUNT(*) AS episode_count,
                  MAX(created_at) AS last_compacted_at
           FROM agent_context_compaction_episodes
           GROUP BY session_id
         )
         SELECT
           s.session_id,
           s.title,
           s.created_at AS started_at,
           COALESCE(c.last_event_at, s.updated_at) AS last_event_at,
           COALESCE(c.event_count, 0)::text AS event_count,
           COALESCE(c.uncompacted_count, 0)::text AS uncompacted_count,
           COALESCE(c.hot_chars, 0)::text AS hot_chars,
           COALESCE(e.episode_count, 0)::text AS episode_count,
           e.last_compacted_at
         FROM swarm_sessions s
         LEFT JOIN ctx_stats c ON c.session_id = s.session_id
         LEFT JOIN ep_stats e ON e.session_id = s.session_id
         WHERE s.company_id = $1
         ORDER BY COALESCE(c.last_event_at, s.updated_at) DESC
         LIMIT 100;`,
        [tenantId]
      );

      const sessions = res.rows.map((row) => {
        const eventCount = Number(row.event_count || 0);
        const uncompactedCount = Number(row.uncompacted_count || 0);
        const episodeCount = Number(row.episode_count || 0);
        const hotChars = Number(row.hot_chars || 0);
        return {
          sessionId: row.session_id,
          title: row.title || row.session_id,
          startedAt: row.started_at ? new Date(row.started_at).toISOString() : null,
          lastEventAt: row.last_event_at ? new Date(row.last_event_at).toISOString() : null,
          eventCount,
          uncompactedCount,
          episodeCount,
          lastCompactedAt: row.last_compacted_at
            ? new Date(row.last_compacted_at).toISOString()
            : null,
          tokenEstimate: Math.ceil(hotChars / 4),
          status: uncompactedCount > 0 ? "ACTIVE" : episodeCount > 0 ? "COMPACTED" : "IDLE",
        };
      });

      sendJson(200, { success: true, sessions });
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "INTERNAL_ERROR",
        message: err?.message || "Failed to list context sessions.",
      });
    }
    return true;
  }

  if (method === "GET") {
    const eventsMatch = pathname.match(/^\/api\/context\/sessions\/([^/]+)\/events$/);
    if (eventsMatch) {
      const sessionId = safeDecode(ctx, eventsMatch[1]);
      if (sessionId === null) return true;

      try {
        const owned = await requireOwnedSession(ctx, sessionId);
        if (!owned) return true;

        const agentFilter = url.searchParams.get("agent")?.trim();
        const typeFilter = url.searchParams.get("type")?.trim();
        const rawLimit = Number.parseInt(url.searchParams.get("limit") || "100", 10);
        const limit = Number.isFinite(rawLimit)
          ? Math.max(1, Math.min(500, rawLimit))
          : 100;

        const conditions: string[] = ["session_id = $1"];
        const params: any[] = [sessionId];

        if (agentFilter) {
          const maybeNum = Number(agentFilter.replace(/^#/, ""));
          if (Number.isInteger(maybeNum) && String(maybeNum) === agentFilter.replace(/^#/, "")) {
            params.push(maybeNum);
            conditions.push(`agent_id = $${params.length}`);
          } else {
            params.push(agentFilter.toLowerCase());
            conditions.push(`LOWER(agent_name) = $${params.length}`);
          }
        }

        if (typeFilter) {
          params.push(typeFilter.toUpperCase());
          conditions.push(`UPPER(event_type) = $${params.length}`);
        }

        params.push(limit);

        const res = await DbClient.query<{
          id: string;
          session_id: string;
          event_seq: string;
          agent_id: number;
          agent_name: string;
          event_type: string;
          role: string;
          content: string;
          tool_calls: any;
          tool_call_id: string | null;
          metadata: Record<string, any>;
          is_compacted: boolean;
          created_at: Date;
        }>(
          `SELECT id, session_id, event_seq, agent_id, agent_name, event_type, role,
                  content, tool_calls, tool_call_id, metadata, is_compacted, created_at
           FROM agent_continuous_context
           WHERE ${conditions.join(" AND ")}
           ORDER BY event_seq ASC
           LIMIT $${params.length};`,
          params
        );

        const events = res.rows.map((row) => ({
          id: row.id,
          sessionId: row.session_id,
          eventSeq: Number(row.event_seq),
          agentId: row.agent_id,
          agentName: row.agent_name,
          eventType: row.event_type,
          role: row.role,
          content: row.content,
          toolCalls: row.tool_calls ?? null,
          toolCallId: row.tool_call_id ?? null,
          metadata: row.metadata || {},
          isCompacted: Boolean(row.is_compacted),
          createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
        }));

        sendJson(200, { success: true, sessionId, events });
      } catch (err: any) {
        sendJson(500, {
          success: false,
          error: "INTERNAL_ERROR",
          message: err?.message || "Failed to load session events.",
        });
      }
      return true;
    }

    const episodesMatch = pathname.match(/^\/api\/context\/sessions\/([^/]+)\/episodes$/);
    if (episodesMatch) {
      const sessionId = safeDecode(ctx, episodesMatch[1]);
      if (sessionId === null) return true;

      try {
        const owned = await requireOwnedSession(ctx, sessionId);
        if (!owned) return true;

        const res = await DbClient.query<{
          id: string;
          session_id: string;
          episode_index: number;
          start_seq: string;
          end_seq: string;
          narrative_summary: string;
          deterministic_anchors: Record<string, any>;
          created_at: Date;
        }>(
          `SELECT id, session_id, episode_index, start_seq, end_seq,
                  narrative_summary, deterministic_anchors, created_at
           FROM agent_context_compaction_episodes
           WHERE session_id = $1
           ORDER BY episode_index DESC;`,
          [sessionId]
        );

        const episodes = res.rows.map((row) => ({
          id: row.id,
          sessionId: row.session_id,
          episodeIndex: Number(row.episode_index),
          startSeq: Number(row.start_seq),
          endSeq: Number(row.end_seq),
          narrativeSummary: row.narrative_summary,
          deterministicAnchors: row.deterministic_anchors || {},
          createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
        }));

        sendJson(200, { success: true, sessionId, episodes });
      } catch (err: any) {
        sendJson(500, {
          success: false,
          error: "INTERNAL_ERROR",
          message: err?.message || "Failed to load compaction episodes.",
        });
      }
      return true;
    }
  }

  if (method === "POST") {
    const compactMatch = pathname.match(/^\/api\/context\/sessions\/([^/]+)\/compact$/);
    if (compactMatch) {
      if (!enforceOperatorRbac(ctx, "compact context session")) {
        return true;
      }
      const sessionId = safeDecode(ctx, compactMatch[1]);
      if (sessionId === null) return true;

      try {
        const owned = await requireOwnedSession(ctx, sessionId);
        if (!owned) return true;

        const swarm = getSwarmInstance(ctx);
        const contextManager =
          swarm.contextManager || new ContinuousContextManager(llmEngine);
        const episode = await runWithLlmTenantContext(tenantId, () =>
          contextManager.performDualStreamCompaction(sessionId, tenantId)
        );

        if (episode) {
          const episodeDocId = `EPISODE-${sessionId}-${episode.episodeIndex}`;
          await DbClient.query(
            `UPDATE enterprise_vector_memory
             SET company_id = $1
             WHERE collection = 'episodic_memory' AND document_id = $2;`,
            [tenantId, episodeDocId]
          );
          await DbClient.query(
            `UPDATE swarm_sessions SET updated_at = NOW() WHERE session_id = $1 AND company_id = $2;`,
            [sessionId, tenantId]
          );
        }

        const countsRes = await DbClient.query<{
          event_count: string;
          uncompacted_count: string;
        }>(
          `SELECT COUNT(*)::text AS event_count,
                  COUNT(*) FILTER (WHERE is_compacted = FALSE)::text AS uncompacted_count
           FROM agent_continuous_context
           WHERE session_id = $1;`,
          [sessionId]
        );
        const epCountRes = await DbClient.query<{ episode_count: string }>(
          `SELECT COUNT(*)::text AS episode_count
           FROM agent_context_compaction_episodes
           WHERE session_id = $1;`,
          [sessionId]
        );

        sendJson(200, {
          success: true,
          sessionId,
          compacted: Boolean(episode),
          episode,
          session: {
            sessionId,
            title: owned.title || sessionId,
            eventCount: Number(countsRes.rows[0]?.event_count || 0),
            uncompactedCount: Number(countsRes.rows[0]?.uncompacted_count || 0),
            episodeCount: Number(epCountRes.rows[0]?.episode_count || 0),
            lastCompactedAt: episode?.createdAt
              ? new Date(episode.createdAt).toISOString()
              : null,
          },
        });
      } catch (err: any) {
        sendJson(500, {
          success: false,
          error: "COMPACTION_ERROR",
          message: err?.message || "Failed to compact context session.",
        });
      }
      return true;
    }
  }

  // ============================================================================
  // 9-13. Enterprise Vector Memory Endpoints
  // ============================================================================
  if (pathname === "/api/memory/documents" && method === "GET") {
    try {
      const rawDocType = url.searchParams.get("docType")?.trim().toUpperCase();
      if (rawDocType && !VALID_DOC_TYPES.has(rawDocType)) {
        sendJson(400, {
          success: false,
          error: "BAD_REQUEST",
          message: "docType must be one of PO, RECEIPT, CONTRACT, POLICY, OTHER.",
        });
        return true;
      }

      const params: any[] = [tenantId];
      let sql = `
        SELECT id, document_id, title, collection, chunk_index, content, metadata, created_at
        FROM enterprise_vector_memory
        WHERE company_id = $1
      `;
      if (rawDocType) {
        const mappedCollection = DOC_TYPE_TO_COLLECTION[rawDocType];
        params.push(rawDocType, mappedCollection);
        sql += ` AND (UPPER(COALESCE(metadata->>'docType', '')) = $2 OR collection = $3)`;
      }
      sql += ` ORDER BY created_at DESC, chunk_index ASC;`;

      const res = await DbClient.query<{
        id: string;
        document_id: string;
        title: string;
        collection: string;
        chunk_index: number;
        content: string;
        metadata: Record<string, any>;
        created_at: Date;
      }>(sql, params);

      const grouped = new Map<
        string,
        {
          id: string;
          documentId: string;
          title: string;
          docType: string;
          collection: string;
          chunkCount: number;
          createdAt: string | null;
          metadata: Record<string, any>;
          chunks: Array<{ id: string; chunkIndex: number; content: string }>;
        }
      >();

      for (const row of res.rows) {
        let entry = grouped.get(row.document_id);
        const derivedDocType =
          (typeof row.metadata?.docType === "string" &&
            row.metadata.docType.toUpperCase()) ||
          COLLECTION_TO_DOC_TYPE[row.collection] ||
          "OTHER";
        if (!entry) {
          entry = {
            id: row.id,
            documentId: row.document_id,
            title: row.title,
            docType: derivedDocType,
            collection: row.collection,
            chunkCount: 0,
            createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
            metadata: row.metadata || {},
            chunks: [],
          };
          grouped.set(row.document_id, entry);
        }
        entry.chunkCount += 1;
        entry.chunks.push({
          id: row.id,
          chunkIndex: Number(row.chunk_index),
          content: row.content,
        });
      }

      sendJson(200, {
        success: true,
        documents: Array.from(grouped.values()),
      });
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "INTERNAL_ERROR",
        message: err?.message || "Failed to list vector memory documents.",
      });
    }
    return true;
  }

  if (pathname === "/api/memory/documents" && method === "POST") {
    if (!enforceOperatorRbac(ctx, "ingest vector memory documents")) {
      return true;
    }

    const body = await safeParseBody<{
      title?: unknown;
      docType?: unknown;
      content?: unknown;
      vendorId?: unknown;
      amountUsdc?: unknown;
      refCode?: unknown;
    }>(ctx);
    if (!body) return true;

    if (typeof body.title !== "string" || body.title.trim().length === 0) {
      sendJson(400, {
        success: false,
        error: "BAD_REQUEST",
        message: "title must be a non-empty string.",
      });
      return true;
    }
    if (typeof body.content !== "string" || body.content.trim().length === 0) {
      sendJson(400, {
        success: false,
        error: "BAD_REQUEST",
        message: "content must be a non-empty string.",
      });
      return true;
    }

    let docType = "OTHER";
    if (body.docType !== undefined && body.docType !== null && String(body.docType).trim() !== "") {
      if (typeof body.docType !== "string") {
        sendJson(400, {
          success: false,
          error: "BAD_REQUEST",
          message: "docType must be a valid document type string.",
        });
        return true;
      }
      const normalizedType = body.docType.trim().toUpperCase();
      if (!VALID_DOC_TYPES.has(normalizedType)) {
        sendJson(400, {
          success: false,
          error: "BAD_REQUEST",
          message: "docType must be one of PO, RECEIPT, CONTRACT, POLICY, OTHER.",
        });
        return true;
      }
      docType = normalizedType;
    }

    const title = body.title.trim();
    const content = body.content.trim();
    const collection = DOC_TYPE_TO_COLLECTION[docType] || "company_documents";
    const refCode =
      typeof body.refCode === "string" && body.refCode.trim().length > 0
        ? body.refCode.trim().replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 100)
        : "";
    const documentId =
      refCode ||
      `${docType}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;

    const metadata: Record<string, any> = {
      docType,
      ingestedBy: getActorLabel(ctx),
      ingestedAt: new Date().toISOString(),
    };
    if (typeof body.vendorId === "string" && body.vendorId.trim()) {
      metadata.vendor_id = body.vendorId.trim();
    }
    if (typeof body.amountUsdc === "string" || typeof body.amountUsdc === "number") {
      metadata.amount_usdc = String(body.amountUsdc);
    }
    if (refCode) {
      metadata.refCode = refCode;
    }

    try {
      const inserted = await insertTenantVectorDocument({
        tenantId,
        collection,
        documentId,
        title,
        content,
        metadata,
      });

      sendJson(201, {
        success: true,
        document: {
          id: inserted.id,
          documentId,
          title,
          docType,
          collection,
          chunkCount: inserted.chunkCount,
          createdAt: inserted.createdAt,
          metadata,
        },
      });
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "INGESTION_ERROR",
        message: err?.message || "Failed to ingest vector document.",
      });
    }
    return true;
  }

  if (method === "DELETE") {
    const deleteMatch = pathname.match(/^\/api\/memory\/documents\/([^/]+)$/);
    if (deleteMatch) {
      if (!enforceMemoryDeleteRbac(ctx)) {
        return true;
      }
      const docId = safeDecode(ctx, deleteMatch[1]);
      if (docId === null) return true;

      try {
        const res = await DbClient.query(
          `DELETE FROM enterprise_vector_memory
           WHERE company_id = $1 AND (document_id = $2 OR id::text = $2);`,
          [tenantId, docId]
        );
        const deletedChunks = res.rowCount ?? 0;
        if (deletedChunks === 0) {
          sendJson(404, {
            success: false,
            error: "NOT_FOUND",
            message: "Document not found.",
          });
          return true;
        }
        sendJson(200, {
          success: true,
          deletedId: docId,
          deletedChunks,
        });
      } catch (err: any) {
        sendJson(500, {
          success: false,
          error: "DELETE_ERROR",
          message: err?.message || "Failed to delete vector document.",
        });
      }
      return true;
    }
  }

  if (pathname === "/api/memory/search" && method === "POST") {
    const body = await safeParseBody<{
      query?: unknown;
      limit?: unknown;
      docType?: unknown;
    }>(ctx);
    if (!body) return true;

    if (typeof body.query !== "string" || body.query.trim().length === 0) {
      sendJson(400, {
        success: false,
        error: "BAD_REQUEST",
        message: "query must be a non-empty string.",
      });
      return true;
    }

    const queryText = body.query.trim();
    const rawLimit = typeof body.limit === "number" ? body.limit : Number(body.limit ?? 10);
    const limit = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(50, Math.floor(rawLimit)))
      : 10;

    let docTypeFilter: string | undefined;
    if (body.docType !== undefined && body.docType !== null && String(body.docType).trim() !== "") {
      if (typeof body.docType !== "string") {
        sendJson(400, {
          success: false,
          error: "BAD_REQUEST",
          message: "docType must be a string.",
        });
        return true;
      }
      const upper = body.docType.trim().toUpperCase();
      if (!VALID_DOC_TYPES.has(upper)) {
        sendJson(400, {
          success: false,
          error: "BAD_REQUEST",
          message: "docType must be one of PO, RECEIPT, CONTRACT, POLICY, OTHER.",
        });
        return true;
      }
      docTypeFilter = upper;
    }

    try {
      const queryEmbedding = await embedWithFallback(queryText, tenantId);

      const params: any[] = [tenantId];
      let sql = `
        SELECT id, document_id, title, collection, chunk_index, content, metadata, embedding_json
        FROM enterprise_vector_memory
        WHERE company_id = $1 AND embedding_json IS NOT NULL
      `;
      if (docTypeFilter) {
        const mappedCollection = DOC_TYPE_TO_COLLECTION[docTypeFilter];
        params.push(docTypeFilter, mappedCollection);
        sql += ` AND (UPPER(COALESCE(metadata->>'docType', '')) = $2 OR collection = $3)`;
      }

      const res = await DbClient.query<{
        id: string;
        document_id: string;
        title: string;
        collection: string;
        chunk_index: number;
        content: string;
        metadata: Record<string, any>;
        embedding_json: any;
      }>(sql, params);

      const scored = res.rows.map((row) => {
        const rowVec: number[] = Array.isArray(row.embedding_json)
          ? row.embedding_json
          : typeof row.embedding_json === "string"
          ? JSON.parse(row.embedding_json)
          : [];
        const similarityScore = computeCosineSimilarity(queryEmbedding, rowVec);
        const derivedDocType =
          (typeof row.metadata?.docType === "string" &&
            row.metadata.docType.toUpperCase()) ||
          COLLECTION_TO_DOC_TYPE[row.collection] ||
          "OTHER";
        return {
          id: row.id,
          documentId: row.document_id,
          title: row.title,
          docType: derivedDocType,
          collection: row.collection,
          chunkIndex: Number(row.chunk_index),
          content: row.content,
          similarityScore,
          metadata: row.metadata || {},
        };
      });

      scored.sort((a, b) => b.similarityScore - a.similarityScore);
      sendJson(200, {
        success: true,
        query: queryText,
        results: scored.slice(0, limit),
      });
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "SEARCH_ERROR",
        message: err?.message || "Failed to search vector memory.",
      });
    }
    return true;
  }

  if (pathname === "/api/memory/seed" && method === "POST") {
    if (!enforceOperatorRbac(ctx, "seed vector memory")) {
      return true;
    }

    try {
      const starterDocs = buildStarterDocuments();
      const seededDocuments: Array<{
        id: string;
        documentId: string;
        title: string;
        docType: string;
        collection: string;
        chunkCount: number;
        createdAt: string;
      }> = [];

      for (const doc of starterDocs) {
        const inserted = await insertTenantVectorDocument({
          tenantId,
          collection: doc.collection,
          documentId: doc.documentId,
          title: doc.title,
          content: doc.content,
          metadata: {
            ...doc.metadata,
            seededBy: getActorLabel(ctx),
          },
        });
        seededDocuments.push({
          id: inserted.id,
          documentId: doc.documentId,
          title: doc.title,
          docType: doc.docType,
          collection: doc.collection,
          chunkCount: inserted.chunkCount,
          createdAt: inserted.createdAt,
        });
      }

      sendJson(200, {
        success: true,
        seededCount: seededDocuments.length,
        documents: seededDocuments,
      });
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "SEED_ERROR",
        message: err?.message || "Failed to seed enterprise vector memory.",
      });
    }
    return true;
  }

  // ============================================================================
  // 14-15. State Machine Orchestration Endpoints
  // ============================================================================
  if (pathname === "/api/orchestration/machines" && method === "GET") {
    sendJson(200, {
      success: true,
      machines: TREASURY_STATE_MACHINES,
    });
    return true;
  }

  if (pathname === "/api/orchestration/runs" && method === "GET") {
    try {
      await ensureSwarmTables();

      const runsRes = await DbClient.query<{
        run_id: string;
        company_id: string;
        machine_name: string;
        instance_id: string;
        current_state: string;
        status: string;
        trigger: string | null;
        actor_agent: string | null;
        sprs_request_id: string | null;
        payload: Record<string, any>;
        created_at: Date;
        updated_at: Date;
      }>(
        `SELECT run_id, company_id, machine_name, instance_id, current_state, status,
                trigger, actor_agent, sprs_request_id, payload, created_at, updated_at
         FROM orchestration_runs
         WHERE company_id = $1
         ORDER BY updated_at DESC
         LIMIT 100;`,
        [tenantId]
      );

      let transitions: any[] = [];
      try {
        const transRes = await DbClient.query<{
          id: string;
          instance_id: string;
          machine_name: string;
          from_state: string;
          to_state: string;
          trigger: string;
          actor_agent_id: number | null;
          actor_agent_name: string | null;
          details: Record<string, any>;
          created_at: Date;
        }>(
          `SELECT id, instance_id, machine_name, from_state, to_state, trigger,
                  actor_agent_id, actor_agent_name, details, created_at
           FROM state_machine_transitions
           WHERE company_id = $1
           ORDER BY created_at DESC, id DESC
           LIMIT 200;`,
          [tenantId]
        );
        transitions = transRes.rows.map((t) => ({
          id: Number(t.id),
          instanceId: t.instance_id,
          machineName: t.machine_name,
          fromState: t.from_state,
          toState: t.to_state,
          trigger: t.trigger,
          actorAgentId: t.actor_agent_id,
          actorAgentName: t.actor_agent_name,
          details: t.details || {},
          createdAt: t.created_at ? new Date(t.created_at).toISOString() : null,
        }));
      } catch {
        transitions = [];
      }

      const runsByInstance = new Set(runsRes.rows.map((r) => r.instance_id));
      const runs = runsRes.rows.map((r) => ({
        runId: r.run_id,
        companyId: r.company_id,
        machineName: r.machine_name,
        instanceId: r.instance_id,
        currentState: r.current_state,
        status: r.status,
        trigger: r.trigger,
        actorAgent: r.actor_agent,
        sprsRequestId: r.sprs_request_id,
        payload: r.payload || {},
        createdAt: r.created_at ? new Date(r.created_at).toISOString() : null,
        updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null,
      }));

      // Synthesize run entries for historical transitions not explicitly inserted into orchestration_runs
      const latestByInstance = new Map<string, any>();
      for (const tr of transitions) {
        if (tr.instanceId && !runsByInstance.has(tr.instanceId) && !latestByInstance.has(tr.instanceId)) {
          latestByInstance.set(tr.instanceId, tr);
        }
      }
      for (const [instId, tr] of latestByInstance.entries()) {
        const isWaiting =
          tr.toState === "AWAITING_HUMAN_APPROVAL" ||
          tr.toState === "SPRS_APPROVAL_REQUIRED" ||
          tr.toState === "ESCALATED_TO_SPRS";
        const isFailed =
          tr.toState === "FAILED" ||
          tr.toState === "PAYEE_MISMATCH_REJECTED" ||
          tr.toState === "REJECTED_BY_ADMIN";
        const isDone =
          tr.toState === "COMPLETED_OPERATIONAL" ||
          tr.toState === "WITNESSED_AND_SETTLED" ||
          tr.toState === "WITNESSED_AND_COMPLETED" ||
          tr.toState === "SURPLUS_SWEEP_EXECUTED" ||
          tr.toState === "DEFICIT_RECALL_EXECUTED" ||
          tr.toState === "STAGED_SCHEDULED";

        runs.push({
          runId: instId,
          companyId: tenantId,
          machineName: tr.machineName,
          instanceId: instId,
          currentState: tr.toState,
          status: isWaiting ? "WAITING_APPROVAL" : isFailed ? "FAILED" : isDone ? "COMPLETED" : "RUNNING",
          trigger: tr.trigger,
          actorAgent: tr.actorAgentName,
          sprsRequestId: tr.details?.sprsRequestId || null,
          payload: tr.details || {},
          createdAt: tr.createdAt,
          updatedAt: tr.createdAt,
        });
      }

      sendJson(200, { success: true, runs, transitions });
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "INTERNAL_ERROR",
        message: err?.message || "Failed to load orchestration runs.",
      });
    }
    return true;
  }

  if (method === "GET") {
    const runMatch = pathname.match(/^\/api\/orchestration\/runs\/([^/]+)$/);
    if (runMatch) {
      const runId = safeDecode(ctx, runMatch[1]);
      if (runId === null) return true;

      try {
        await ensureSwarmTables();
        const runRes = await DbClient.query<{
          run_id: string;
          company_id: string;
          machine_name: string;
          instance_id: string;
          current_state: string;
          status: string;
          trigger: string | null;
          actor_agent: string | null;
          sprs_request_id: string | null;
          payload: Record<string, any>;
          created_at: Date;
          updated_at: Date;
        }>(
          `SELECT run_id, company_id, machine_name, instance_id, current_state, status,
                  trigger, actor_agent, sprs_request_id, payload, created_at, updated_at
           FROM orchestration_runs
           WHERE (run_id = $1 OR instance_id = $1) AND company_id = $2
           LIMIT 1;`,
          [runId, tenantId]
        );

        const targetInstanceId = runRes.rows[0]?.instance_id || runId;
        const transRes = await DbClient.query<{
          id: string;
          instance_id: string;
          machine_name: string;
          from_state: string;
          to_state: string;
          trigger: string;
          actor_agent_id: number | null;
          actor_agent_name: string | null;
          details: Record<string, any>;
          created_at: Date;
        }>(
          `SELECT id, instance_id, machine_name, from_state, to_state, trigger,
                  actor_agent_id, actor_agent_name, details, created_at
           FROM state_machine_transitions
           WHERE company_id = $1 AND instance_id = $2
           ORDER BY created_at ASC, id ASC;`,
          [tenantId, targetInstanceId]
        );

        if (runRes.rows.length === 0 && transRes.rows.length === 0) {
          sendJson(404, {
            success: false,
            error: "NOT_FOUND",
            message: "Orchestration run not found.",
          });
          return true;
        }

        const transitions = transRes.rows.map((t) => ({
          id: Number(t.id),
          instanceId: t.instance_id,
          machineName: t.machine_name,
          fromState: t.from_state,
          toState: t.to_state,
          trigger: t.trigger,
          actorAgentId: t.actor_agent_id,
          actorAgentName: t.actor_agent_name,
          details: t.details || {},
          createdAt: t.created_at ? new Date(t.created_at).toISOString() : null,
        }));

        const r = runRes.rows[0];
        const latestTrans = transitions[transitions.length - 1];
        const run = r
          ? {
              runId: r.run_id,
              companyId: r.company_id,
              machineName: r.machine_name,
              instanceId: r.instance_id,
              currentState: r.current_state,
              status: r.status,
              trigger: r.trigger,
              actorAgent: r.actor_agent,
              sprsRequestId: r.sprs_request_id,
              payload: r.payload || {},
              createdAt: r.created_at ? new Date(r.created_at).toISOString() : null,
              updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null,
            }
          : {
              runId,
              companyId: tenantId,
              machineName: latestTrans.machineName,
              instanceId: latestTrans.instanceId,
              currentState: latestTrans.toState,
              status:
                latestTrans.toState === "AWAITING_HUMAN_APPROVAL" ||
                latestTrans.toState === "SPRS_APPROVAL_REQUIRED" ||
                latestTrans.toState === "ESCALATED_TO_SPRS"
                  ? "WAITING_APPROVAL"
                  : "RUNNING",
              trigger: latestTrans.trigger,
              actorAgent: latestTrans.actorAgentName,
              sprsRequestId: latestTrans.details?.sprsRequestId || null,
              payload: latestTrans.details || {},
              createdAt: transitions[0]?.createdAt || null,
              updatedAt: latestTrans.createdAt,
            };

        sendJson(200, { success: true, run, transitions });
      } catch (err: any) {
        sendJson(500, {
          success: false,
          error: "INTERNAL_ERROR",
          message: err?.message || "Failed to fetch orchestration run.",
        });
      }
      return true;
    }
  }

  if (method === "POST") {
    const resumeMatch = pathname.match(/^\/api\/orchestration\/runs\/([^/]+)\/resume$/);
    if (resumeMatch) {
      if (!enforceOperatorRbac(ctx, "resume orchestration run")) {
        return true;
      }
      const runId = safeDecode(ctx, resumeMatch[1]);
      if (runId === null) return true;

      const body = await safeParseBody<{
        decision?: unknown;
        adminSignature?: unknown;
        adminInstruction?: unknown;
        reason?: unknown;
      }>(ctx);
      if (!body) return true;

      let decision: "APPROVE" | "REJECT" = "APPROVE";
      if (body.decision !== undefined) {
        if (typeof body.decision !== "string") {
          sendJson(400, {
            success: false,
            error: "BAD_REQUEST",
            message: "decision must be 'APPROVE' or 'REJECT'.",
          });
          return true;
        }
        const upper = body.decision.trim().toUpperCase();
        if (upper !== "APPROVE" && upper !== "REJECT") {
          sendJson(400, {
            success: false,
            error: "BAD_REQUEST",
            message: "decision must be 'APPROVE' or 'REJECT'.",
          });
          return true;
        }
        decision = upper;
      }

      try {
        await ensureSwarmTables();

        const runRes = await DbClient.query<{
          run_id: string;
          company_id: string;
          machine_name: string;
          instance_id: string;
          current_state: string;
          status: string;
          trigger: string | null;
          actor_agent: string | null;
          sprs_request_id: string | null;
          payload: Record<string, any>;
          created_at: Date;
          updated_at: Date;
        }>(
          `SELECT run_id, company_id, machine_name, instance_id, current_state, status,
                  trigger, actor_agent, sprs_request_id, payload, created_at, updated_at
           FROM orchestration_runs
           WHERE (run_id = $1 OR instance_id = $1) AND company_id = $2
           LIMIT 1;`,
          [runId, tenantId]
        );

        let existingRun = runRes.rows[0] || null;
        if (!existingRun) {
          // Check if a tenant-owned transition exists for this instanceId
          const transRes = await DbClient.query<{
            instance_id: string;
            machine_name: string;
            to_state: string;
            trigger: string;
            actor_agent_name: string | null;
            details: Record<string, any>;
          }>(
            `SELECT instance_id, machine_name, to_state, trigger, actor_agent_name, details
             FROM state_machine_transitions
             WHERE company_id = $1 AND instance_id = $2
             ORDER BY created_at DESC, id DESC
             LIMIT 1;`,
            [tenantId, runId]
          );
          if (transRes.rows.length === 0) {
            sendJson(404, {
              success: false,
              error: "NOT_FOUND",
              message: "Orchestration run not found.",
            });
            return true;
          }
          const t = transRes.rows[0];
          const materialized = await DbClient.query<typeof existingRun & {}>(
            `INSERT INTO orchestration_runs
              (run_id, company_id, machine_name, instance_id, current_state, status, trigger, actor_agent, sprs_request_id, payload)
             VALUES ($1, $2, $3, $4, $5, 'PAUSED', $6, $7, $8, $9::jsonb)
             ON CONFLICT (run_id) DO UPDATE SET updated_at = NOW()
             RETURNING *;`,
            [
              runId,
              tenantId,
              t.machine_name,
              t.instance_id,
              t.to_state,
              t.trigger,
              t.actor_agent_name,
              t.details?.sprsRequestId || null,
              JSON.stringify(t.details || {}),
            ]
          );
          existingRun = materialized.rows[0];
        }

        const fromState = existingRun.current_state;
        const machineName = existingRun.machine_name;

        let nextState = "CLEARANCE_GRANTED";
        let nextStatus = "RESUMED";
        let triggerName = "ADMIN_RESUMED";

        if (decision === "REJECT") {
          nextState =
            machineName === "AD_HOC_PAYMENT_STATE_MACHINE" ? "REJECTED_BY_ADMIN" : "FAILED";
          nextStatus = "REJECTED";
          triggerName = "ADMIN_REJECTED";
        } else {
          if (machineName === "ONBOARDING_STATE_MACHINE") {
            nextState = "COMPLETED_OPERATIONAL";
          } else if (machineName === "LIABILITY_DISCOVERY_STATE_MACHINE") {
            nextState = "STAGED_SCHEDULED";
          } else if (machineName === "YIELD_REBALANCING_STATE_MACHINE") {
            nextState = "RECORD_2_RECALCULATED";
          } else {
            nextState = "CLEARANCE_GRANTED";
          }
          nextStatus = "RESUMED";
          triggerName = "ADMIN_APPROVED_RESUME";
        }

        const resumeMetadata = {
          resumedBy: getActorLabel(ctx),
          decision,
          adminInstruction:
            typeof body.adminInstruction === "string" ? body.adminInstruction : undefined,
          reason: typeof body.reason === "string" ? body.reason : undefined,
          hasAdminSignature: Boolean(body.adminSignature),
          resumedAt: new Date().toISOString(),
        };

        const updatedRes = await DbClient.query<{
          run_id: string;
          company_id: string;
          machine_name: string;
          instance_id: string;
          current_state: string;
          status: string;
          trigger: string | null;
          actor_agent: string | null;
          sprs_request_id: string | null;
          payload: Record<string, any>;
          created_at: Date;
          updated_at: Date;
        }>(
          `UPDATE orchestration_runs
           SET current_state = $1,
               status = $2,
               trigger = $3,
               payload = COALESCE(payload, '{}'::jsonb) || $4::jsonb,
               updated_at = NOW()
           WHERE run_id = $5 AND company_id = $6
           RETURNING *;`,
          [
            nextState,
            nextStatus,
            triggerName,
            JSON.stringify(resumeMetadata),
            existingRun.run_id,
            tenantId,
          ]
        );

        const transInsertRes = await DbClient.query<{
          id: string;
          instance_id: string;
          machine_name: string;
          from_state: string;
          to_state: string;
          trigger: string;
          actor_agent_id: number | null;
          actor_agent_name: string | null;
          details: Record<string, any>;
          created_at: Date;
        }>(
          `INSERT INTO state_machine_transitions
            (company_id, instance_id, machine_name, from_state, to_state, trigger, actor_agent_id, actor_agent_name, details)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
           RETURNING *;`,
          [
            tenantId,
            existingRun.instance_id,
            machineName,
            fromState,
            nextState,
            triggerName,
            104,
            existingRun.actor_agent || "PolicyComplianceAgent",
            JSON.stringify(resumeMetadata),
          ]
        );

        const updated = updatedRes.rows[0];
        const trRow = transInsertRes.rows[0];

        const runDto = {
          runId: updated.run_id,
          companyId: updated.company_id,
          machineName: updated.machine_name,
          instanceId: updated.instance_id,
          currentState: updated.current_state,
          status: updated.status,
          trigger: updated.trigger,
          actorAgent: updated.actor_agent,
          sprsRequestId: updated.sprs_request_id,
          payload: updated.payload || {},
          createdAt: updated.created_at ? new Date(updated.created_at).toISOString() : null,
          updatedAt: updated.updated_at ? new Date(updated.updated_at).toISOString() : null,
        };

        const transitionDto = {
          id: Number(trRow.id),
          instanceId: trRow.instance_id,
          machineName: trRow.machine_name,
          fromState: trRow.from_state,
          toState: trRow.to_state,
          trigger: trRow.trigger,
          actorAgentId: trRow.actor_agent_id,
          actorAgentName: trRow.actor_agent_name,
          details: trRow.details || {},
          createdAt: trRow.created_at ? new Date(trRow.created_at).toISOString() : null,
        };

        emitTenantSse(ctx, "state_machine:transition", {
          machine: machineName,
          machineName,
          runId: runDto.runId,
          instanceId: runDto.instanceId,
          fromState,
          toState: nextState,
          trigger: triggerName,
          status: nextStatus,
          decision,
          timestamp: Date.now(),
        });

        sendJson(200, {
          success: true,
          run: runDto,
          transition: transitionDto,
        });
      } catch (err: any) {
        sendJson(500, {
          success: false,
          error: "RESUME_ERROR",
          message: err?.message || "Failed to resume orchestration run.",
        });
      }
      return true;
    }
  }

  return false;
};
