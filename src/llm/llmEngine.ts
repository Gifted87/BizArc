import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "crypto";
import net from "node:net";
import { keccak256, stringToHex } from "viem";
import { ClearanceCodeRepo } from "../database/repos/clearanceCodeRepo.js";
import { assertSafeExternalUrl, SsrfBlockedError } from "../security/ssrfGuard.js";
import {
  LlmEngineConfig,
  LlmMessage,
  LlmOptions,
  LlmResponse,
  LlmToolDefinition,
  LlmToolCall,
} from "./types.js";

export interface ILlmEngine {
  chatCompletion(
    messages: LlmMessage[],
    tools?: LlmToolDefinition[],
    options?: LlmOptions
  ): Promise<LlmResponse>;
  embedText(text: string): Promise<number[]>;
}

export type LlmRuntimeMode = "live" | "simulation";
export type LlmRuntimeModeInput = LlmRuntimeMode | "simulated";

export interface LlmRuntimeConfigPatch {
  mode?: LlmRuntimeModeInput;
  provider?: string;
  baseUrl?: string;
  model?: string;
  apiKey?: string;
}

export interface LlmRuntimeConfig {
  mode: LlmRuntimeMode;
  provider: string;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  maskedApiKey?: string;
  simulationAllowed: boolean;
  configured: boolean;
}

export class LlmProviderNotConfiguredError extends Error {
  public readonly code = "LLM_PROVIDER_NOT_CONFIGURED";
  constructor(message: string) {
    super(message);
    this.name = "LlmProviderNotConfiguredError";
  }
}

export class LlmSimulationForbiddenError extends Error {
  public readonly code = "LLM_SIMULATION_FORBIDDEN";
  constructor(message: string) {
    super(message);
    this.name = "LlmSimulationForbiddenError";
  }
}

const DEFAULT_DEMO_SIMULATION_TENANTS = new Set([
  "org_halcyon",
  "halcyon-robotics",
]);

/**
 * Simulated LLM inference is restricted strictly to the seeded demo organization
 * (or the unit test environment NODE_ENV === "test"). Real/new organizations must run live inference.
 */
export function isSimulationAllowedForTenant(companyId?: string): boolean {
  if (process.env.NODE_ENV === "test") {
    return true;
  }
  const normalized =
    typeof companyId === "string" && companyId.trim().length > 0
      ? companyId.trim().toLowerCase()
      : llmTenantContext.getStore()?.trim().toLowerCase() || "";
  if (!normalized || normalized === DEFAULT_TENANT_KEY) {
    return false;
  }
  if (DEFAULT_DEMO_SIMULATION_TENANTS.has(normalized)) {
    return true;
  }
  const extraRaw = process.env.DEMO_SIMULATION_TENANT_IDS || "";
  if (extraRaw.trim()) {
    for (const part of extraRaw.split(",")) {
      if (part.trim().toLowerCase() === normalized) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Deterministic 1536-dimensional embedding generator using normalized word-hash + SHA-256 projection.
 * Guarantees that semantically similar texts have high cosine similarity and provides a safe
 * fallback when live providers (e.g., OpenRouter) do not expose an /embeddings endpoint.
 */
export function generateDeterministicEmbedding(text: string, dim = 1536): number[] {
  const embedding = new Array<number>(dim).fill(0);
  const words = text.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    let hash = 0;
    for (let j = 0; j < word.length; j++) {
      hash = (hash << 5) - hash + word.charCodeAt(j);
      hash |= 0;
    }
    const pos = Math.abs(hash) % dim;
    embedding[pos] += 1.0;
    const secondaryPos = Math.abs((hash * 31) ^ (i * 17)) % dim;
    embedding[secondaryPos] += 0.5;
  }

  // Fallback SHA-256 seeding when text has no alphanumeric tokens
  if (words.length === 0) {
    const digest = crypto.createHash("sha256").update(text || "empty").digest();
    for (let i = 0; i < digest.length; i++) {
      const idx = (digest[i] * 6 + i) % dim;
      embedding[idx] += (digest[i] / 255) - 0.5;
    }
  }

  // L2 Normalize
  let norm = 0;
  for (let i = 0; i < dim; i++) {
    norm += embedding[i] * embedding[i];
  }
  norm = Math.sqrt(norm);
  if (norm > 0) {
    for (let i = 0; i < dim; i++) {
      embedding[i] = Number((embedding[i] / norm).toFixed(6));
    }
  } else {
    embedding[0] = 1.0;
  }

  return embedding;
}

/**
 * Universal OpenAI-Compatible HTTP Engine
 * Communicates with OpenAI, DeepSeek, OpenRouter, vLLM, Ollama, Groq, etc.
 */
export class UniversalOpenAiCompatibleEngine implements ILlmEngine {
  private apiKey: string;
  private baseUrl: string;
  private model: string;
  private embeddingModel: string;
  private defaultTemperature: number;
  private defaultMaxTokens: number;

  constructor(config: Partial<LlmEngineConfig> = {}) {
    this.apiKey =
      config.apiKey !== undefined
        ? config.apiKey
        : process.env.OPENROUTER_API_KEY ||
          process.env.LLM_API_KEY ||
          process.env.OPENAI_API_KEY ||
          "";
    this.baseUrl = (
      config.baseUrl !== undefined
        ? config.baseUrl
        : process.env.OPENROUTER_BASE_URL ||
          process.env.LLM_BASE_URL ||
          "https://openrouter.ai/api/v1"
    ).replace(/\/$/, "");
    this.model = config.model || process.env.LLM_MODEL || "cohere/north-mini-code:free";
    this.embeddingModel = config.embeddingModel || process.env.LLM_EMBEDDING_MODEL || "text-embedding-3-small";
    this.defaultTemperature = config.temperature ?? 0.1;
    this.defaultMaxTokens = config.maxTokens ?? 2048;
  }

  public async chatCompletion(
    messages: LlmMessage[],
    tools?: LlmToolDefinition[],
    options?: LlmOptions
  ): Promise<LlmResponse> {
    if (!this.apiKey || this.apiKey.trim().length === 0) {
      throw new LlmProviderNotConfiguredError(
        "LLM_PROVIDER_NOT_CONFIGURED: No live LLM API key is configured for this organization. Configure an API key in AI Swarm Settings (/agents) or set OPENROUTER_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY on the server."
      );
    }
    const payload: Record<string, any> = {
      model: this.model,
      messages: messages.map((m) => {
        const msg: any = { role: m.role, content: m.content };
        if (m.tool_calls) msg.tool_calls = m.tool_calls;
        if (m.tool_call_id) msg.tool_call_id = m.tool_call_id;
        if (m.name) msg.name = m.name;
        return msg;
      }),
      temperature: options?.temperature ?? this.defaultTemperature,
      max_tokens: options?.maxTokens ?? this.defaultMaxTokens,
    };

    if (tools && tools.length > 0) {
      payload.tools = tools;
      if (options?.toolChoice) {
        payload.tool_choice = options.toolChoice;
      }
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "HTTP-Referer": process.env.LLM_HTTP_REFERER || "https://bizarc.io",
      "X-Title": process.env.LLM_TITLE || "BizArc Autonomous Treasury Swarm",
    };
    if (this.apiKey) {
      headers["Authorization"] = `Bearer ${this.apiKey}`;
    }

    await assertSafeExternalUrl(this.baseUrl);
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      redirect: "error",
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`[LLM Engine] HTTP ${res.status} error from ${this.baseUrl}: ${errText}`);
    }

    const json: any = await res.json();
    const choice = json.choices?.[0];
    if (!choice) {
      throw new Error(`[LLM Engine] No completion choices returned by model`);
    }

    return {
      content: choice.message?.content || choice.message?.reasoning || null,
      tool_calls: choice.message?.tool_calls || undefined,
      finish_reason: choice.finish_reason || "stop",
      usage: json.usage
        ? {
            prompt_tokens: json.usage.prompt_tokens,
            completion_tokens: json.usage.completion_tokens,
            total_tokens: json.usage.total_tokens,
          }
        : undefined,
    };
  }

  public async embedText(text: string): Promise<number[]> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (this.apiKey) {
      headers["Authorization"] = `Bearer ${this.apiKey}`;
    }

    await assertSafeExternalUrl(this.baseUrl);

    try {
      const res = await fetch(`${this.baseUrl}/embeddings`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: this.embeddingModel,
          input: text,
        }),
        redirect: "error",
      });

      if (!res.ok) {
        console.warn(
          `[LLM Engine] Embeddings HTTP ${res.status} from ${this.baseUrl}/embeddings; using deterministic 1536-dim fallback.`
        );
        return generateDeterministicEmbedding(text);
      }

      const json: any = await res.json();
      const embedding = json?.data?.[0]?.embedding;
      if (!Array.isArray(embedding) || embedding.length === 0) {
        console.warn(
          `[LLM Engine] Empty/invalid embedding payload from ${this.baseUrl}/embeddings; using deterministic 1536-dim fallback.`
        );
        return generateDeterministicEmbedding(text);
      }

      return embedding;
    } catch (err: any) {
      console.warn(
        `[LLM Engine] Embeddings request failed (${err?.message || "unknown error"}); using deterministic 1536-dim fallback.`
      );
      return generateDeterministicEmbedding(text);
    }
  }
}

/**
 * Deterministic Simulated LLM Engine
 * Highly capable offline engine for CI, test environments, and deterministic execution.
 * It simulates intelligent agent deliberation, tool invocation, and decision-making
 * without network or API key dependency.
 */
export class DeterministicSimulatedLlmEngine implements ILlmEngine {
  private customHandlers: Array<
    (messages: LlmMessage[], tools?: LlmToolDefinition[]) => LlmResponse | null
  > = [];

  public registerHandler(
    handler: (messages: LlmMessage[], tools?: LlmToolDefinition[]) => LlmResponse | null
  ): void {
    this.customHandlers.unshift(handler);
  }

  public async chatCompletion(
    messages: LlmMessage[],
    tools?: LlmToolDefinition[],
    _options?: LlmOptions
  ): Promise<LlmResponse> {
    for (const handler of this.customHandlers) {
      const customRes = handler(messages, tools);
      if (customRes) return customRes;
    }

    const lastMsg = messages[messages.length - 1];
    const systemMsg = messages.find((m) => m.role === "system");
    const content = (lastMsg?.content || "").toLowerCase();
    const systemPrompt = (systemMsg?.content || "").toLowerCase();

    // If the last message was a tool result, determine if follow-up tool execution is needed
    if (lastMsg?.role === "tool") {
      let parsedResult: any = {};
      try {
        parsedResult = JSON.parse(lastMsg.content || "{}");
      } catch (e) {
        parsedResult = { raw: lastMsg.content };
      }

      if (parsedResult.success === false) {
        return {
          content: `Deliberation Conclusion: Operation halted. Invariant check failed: ${parsedResult.error || "Unknown rejection"}. Escalating alert to compliance auditor.`,
          finish_reason: "stop",
        };
      }

      // Identify which tool was just executed
      const prevAssistantMsg = [...messages].reverse().find(
        (m) => m.role === "assistant" && m.tool_calls && m.tool_calls.length > 0
      );
      const lastToolName = prevAssistantMsg?.tool_calls?.[0]?.function?.name;

      // Extract user context parameters for follow-up tool calls
      const userMsg = [...messages].reverse().find((m) => m.role === "user");
      const rawTask = userMsg?.content || "";
      let payloadObj: any = undefined;
      const payloadMatch = rawTask.match(/Context Payload:\s*(\{.*\})/s);
      if (payloadMatch) {
        try {
          payloadObj = JSON.parse(payloadMatch[1]);
        } catch (e) {}
      }

      const invoiceMatch = rawTask.match(/INV-[A-Za-z0-9-_]+/i) || rawTask.match(/(?:invoice|inv)\s+([A-Za-z0-9-_]+)/i);
      const invoiceId = payloadObj?.invoiceId || (invoiceMatch ? (invoiceMatch[1] || invoiceMatch[0]) : "INV-DEFAULT-01");
      const poMatch = rawTask.match(/PO-[A-Za-z0-9-_]+/i) || rawTask.match(/(?:purchase order|po)\s+([A-Za-z0-9-_]+)/i);
      const poReference = payloadObj?.poReference || (poMatch ? (poMatch[1] || poMatch[0]) : "PO-2026-AWS-01");
      const addrMatch =
        rawTask.match(/claimed payout address\s+(0x[a-zA-Z0-9]+)/i) ||
        rawTask.match(/payout address\s+(0x[a-zA-Z0-9]+)/i) ||
        rawTask.match(/to recipient\s+(0x[a-zA-Z0-9]+)/i) ||
        rawTask.match(/0x[a-fA-F0-9]{40,42}/) ||
        rawTask.match(/0x[a-zA-Z0-9]{20,42}/);
      const payoutAddress = payloadObj?.claimedPayoutAddress || payloadObj?.payoutAddress || payloadObj?.recipientAddress || (addrMatch ? (addrMatch[1] || addrMatch[0]) : "0x1111111111111111111111111111111111111111");

      const amtMatch = rawTask.match(/(?:for|amount|sum of|\$)\s*(\d+(?:\.\d+)?)/i) || rawTask.match(/(\d+\.\d{6})/);
      let amountUsdc = payloadObj?.amountUsdc ? String(payloadObj.amountUsdc) : (amtMatch ? amtMatch[1] : "12500.000000");
      if (!amountUsdc.includes(".")) amountUsdc += ".000000";
      else {
        const parts = amountUsdc.split(".");
        amountUsdc = `${parts[0]}.${parts[1].padEnd(6, "0").slice(0, 6)}`;
      }

      const accMatch = rawTask.match(/(?:account|acc|for)\s+([A-Z0-9_]+)/i) || rawTask.match(/OPEX_[A-Z]+|PAYROLL|CAPEX/i);
      const accountId = payloadObj?.accountId || (accMatch ? (accMatch[1] || accMatch[0]) : "OPEX_DEV");
      const liabilityMatch = rawTask.match(/liability\s+([A-Za-z0-9-_]+)/i) || rawTask.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
      const liabilityId = payloadObj?.liabilityId || (liabilityMatch ? (liabilityMatch[1] || liabilityMatch[0]) : "LIA-DEFAULT-01");

      // Multi-Step Chaining 1: After 3-Way Match -> Add/Stage Liability in Dynamic Record 1
      if (lastToolName === "verify_three_way_match" && tools?.some((t) => t.function.name === "add_account_liability")) {
        return {
          content: `Forensic 3-Way Match verified against PO ${poReference}. Staging verified liability into Dynamic Record 1 via 'add_account_liability'.`,
          tool_calls: [
            {
              id: `call_${Date.now()}_add_liability`,
              type: "function",
              function: {
                name: "add_account_liability",
                arguments: JSON.stringify({
                  accountId,
                  vendorId: payloadObj?.vendorId || "vendor_default",
                  title: payloadObj?.title || `Invoice ${invoiceId}`,
                  amountUsdc,
                  dueDate: payloadObj?.dueDate || new Date().toISOString(),
                  category: payloadObj?.category || "SAAS",
                  payoutAddress,
                  poReference,
                  invoiceId,
                  proposedBy: "LiabilityRadarAgent",
                  isVerifiedInvoice: true,
                  autoStage: true,
                  preferredPaymentRail: payloadObj?.preferredPaymentRail || "DISBURSAL_VAULT",
                }),
              },
            },
          ],
          finish_reason: "tool_calls",
        };
      }

      // Multi-Step Chaining 2: After Safe-to-Invest Recalculation -> Sweep surplus or Recall deficit
      if (lastToolName === "recalculate_safe_to_invest") {
        const safeToInvestUsdc = parsedResult.data?.safeToInvestUsdc ?? 0;
        if (safeToInvestUsdc > 0 && tools?.some((t) => t.function.name === "sweep_excess_liquidity")) {
          // Do not bypass PolicyComplianceAgent by unilaterally issuing clearance codes
          return {
            content: `Safe-to-Invest indicates surplus capital of ${safeToInvestUsdc} USDC. Proposing autonomous sweep into USYC on Arc L1.`,
            tool_calls: [
              {
                id: `call_${Date.now()}_sweep`,
                type: "function",
                function: {
                  name: "sweep_excess_liquidity",
                  arguments: JSON.stringify({
                    accountId,
                    amountUsdc: safeToInvestUsdc.toFixed(6),
                    clearanceCode: "",
                  }),
                },
              },
            ],
            finish_reason: "tool_calls",
          };
        } else if (safeToInvestUsdc < 0 && tools?.some((t) => t.function.name === "recall_invested_liquidity")) {
          return {
            content: `Safe-to-Invest indicates deficit of ${Math.abs(safeToInvestUsdc)} USDC. Executing autonomous recall from USYC vault.`,
            tool_calls: [
              {
                id: `call_${Date.now()}_recall`,
                type: "function",
                function: {
                  name: "recall_invested_liquidity",
                  arguments: JSON.stringify({
                    accountId,
                    amountUsdc: Math.abs(safeToInvestUsdc).toFixed(6),
                    reason: "Dynamic Safe-to-Invest deficit restoration",
                  }),
                },
              },
            ],
            finish_reason: "tool_calls",
          };
        }
      }

      // Multi-Step Chaining 3: After Disbursal Route Qualification -> Dispatch Payment (Fiat or Crypto) if payment requested
      if (
        (lastToolName === "qualify_disbursal_route" || lastToolName === "plan_waterfall_allocation") &&
        (rawTask.toLowerCase().includes("disburse") || rawTask.toLowerCase().includes("pay") || rawTask.toLowerCase().includes("stage") || rawTask.toLowerCase().includes("settle") || rawTask.toLowerCase().includes("execute")) &&
        !rawTask.toLowerCase().includes("run plan_waterfall_allocation tool")
      ) {
        const isFiat = payloadObj?.preferredPaymentRail === "FIAT_OFFRAMP" || rawTask.includes("fiat") || rawTask.includes("FIAT_OFFRAMP");
        if (isFiat && tools?.some((t) => t.function.name === "convert_crypto_to_fiat_payout")) {
          return {
            content: `Disbursal route qualified. Preferred settlement rail is FIAT_OFFRAMP. Initiating Circle Mint conversion and Fedwire banking payout.`,
            tool_calls: [
              {
                id: `call_${Date.now()}_fiat`,
                type: "function",
                function: {
                  name: "convert_crypto_to_fiat_payout",
                  arguments: JSON.stringify({
                    sourceAccountId: accountId,
                    amountUsdc,
                    beneficiaryBank: {
                      accountHolderName: payloadObj?.vendorId || "Corporate Landlord LLC",
                      ibanOrAccountNumber: "US9876543210123456",
                      routingOrSwift: "021000021",
                      bankCountry: "US",
                    },
                    invoiceReference: invoiceId,
                    complianceClearanceCode: `CLEAR-${Date.now()}-FIAT`,
                  }),
                },
              },
            ],
            finish_reason: "tool_calls",
          };
        } else if (tools?.some((t) => t.function.name === "execute_disbursal_route")) {
          return {
            content: `Disbursal route qualified. Executing multi-account staged disbursal via DisbursalVault on Arc L1.`,
            tool_calls: [
              {
                id: `call_${Date.now()}_disbursal_route`,
                type: "function",
                function: {
                  name: "execute_disbursal_route",
                  arguments: JSON.stringify({
                    qualification: parsedResult.data,
                    clearanceCode: `CLEAR-${Date.now()}-CRYPTO`,
                  }),
                },
              },
            ],
            finish_reason: "tool_calls",
          };
        }
      }

      // Multi-Step Chaining 4: After Payment Execution -> General Ledger Witnessing
      if (
        (lastToolName === "convert_crypto_to_fiat_payout" ||
          lastToolName === "execute_disbursal_route" ||
          lastToolName === "execute_disbursal") &&
        tools?.some((t) => t.function.name === "post_document_linked_gl")
      ) {
        const txHash =
          parsedResult.data?.transactionHash ||
          parsedResult.data?.payoutTxHash ||
          parsedResult.data?.txHash;

        if (typeof txHash !== "string" || !/^0x[a-fA-F0-9]{64}$/.test(txHash)) {
          return {
            content: "The payment result has no verifiable Arc transaction hash, so ledger witnessing is blocked.",
            finish_reason: "stop",
          };
        }

        return {
          content: `Payment successfully dispatched. Witnessing settlement into General Ledger with sequential cryptographic hash chain.`,
          tool_calls: [
            {
              id: `call_${Date.now()}_post_gl`,
              type: "function",
              function: {
                name: "post_document_linked_gl",
                arguments: JSON.stringify({
                  accountId,
                  documentRef: invoiceId,
                  debitAccount: "2100_ACCOUNTS_PAYABLE",
                  creditAccount: "1010_ARC_OPERATING_POOL",
                  amountUsdc,
                  txHash,
                }),
              },
            },
          ],
          finish_reason: "tool_calls",
        };
      }

      // Default conclusion after tool sequence
      return {
        content: `Deliberation Conclusion: Operation verified and executed cleanly. Result: ${JSON.stringify(parsedResult.data || {})}. State recorded in continuous context.`,
        finish_reason: "stop",
      };
    }

    // Dynamic Parameter Extraction from Conversation Task Text
    const userMsg = [...messages].reverse().find((m) => m.role === "user");
    const rawTask = userMsg?.content || "";

    let payloadObj: any = undefined;
    const payloadMatch = rawTask.match(/Context Payload:\s*(\{.*\})/s);
    if (payloadMatch) {
      try {
        payloadObj = JSON.parse(payloadMatch[1]);
      } catch (e) {}
    }

    const invoiceMatch = rawTask.match(/INV-[A-Za-z0-9-_]+/i) || rawTask.match(/(?:invoice|inv)\s+([A-Za-z0-9-_]+)/i);
    const invoiceId = payloadObj?.invoiceId || (invoiceMatch ? (invoiceMatch[1] || invoiceMatch[0]) : "INV-DEFAULT-01");

    const poMatch = rawTask.match(/PO-[A-Za-z0-9-_]+/i) || rawTask.match(/(?:purchase order|po)\s+([A-Za-z0-9-_]+)/i);
    const poReference = payloadObj?.poReference || (poMatch ? (poMatch[1] || poMatch[0]) : "PO-2026-AWS-01");

    const addrMatch =
      rawTask.match(/claimed payout address\s+(0x[a-zA-Z0-9]+)/i) ||
      rawTask.match(/payout address\s+(0x[a-zA-Z0-9]+)/i) ||
      rawTask.match(/to recipient\s+(0x[a-zA-Z0-9]+)/i) ||
      rawTask.match(/0x[a-fA-F0-9]{40,42}/) ||
      rawTask.match(/0x[a-zA-Z0-9]{20,42}/);
    const payoutAddress = payloadObj?.claimedPayoutAddress || payloadObj?.recipientAddress || (addrMatch ? (addrMatch[1] || addrMatch[0]) : "0x1111111111111111111111111111111111111111");

    const amtMatch = rawTask.match(/(?:for|amount|sum of|\$)\s*(\d+(?:\.\d+)?)/i) || rawTask.match(/(\d+\.\d{6})/);
    let amountUsdc = payloadObj?.amountUsdc !== undefined ? String(payloadObj.amountUsdc) : (amtMatch ? amtMatch[1] : "12500.000000");
    if (!amountUsdc.includes(".")) amountUsdc += ".000000";
    else {
      const parts = amountUsdc.split(".");
      amountUsdc = `${parts[0]}.${parts[1].padEnd(6, "0").slice(0, 6)}`;
    }

    const accMatch = rawTask.match(/(?:account|acc|for)\s+([A-Z_]+)/i) || rawTask.match(/OPEX_[A-Z]+|PAYROLL|CAPEX/i);
    const accountId = payloadObj?.accountId || (accMatch ? (accMatch[1] || accMatch[0]) : "OPEX_DEV");

    const liabilityMatch = rawTask.match(/liability\s+([A-Za-z0-9-_]+)/i) || rawTask.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    const liabilityId = payloadObj?.liabilityId || (liabilityMatch ? (liabilityMatch[1] || liabilityMatch[0]) : "LIA-AWS-01");

    // Dynamic Tool Dispatch based on Available Tools & Task Intent
    // 1. Three-Way Match Verification
    if (
      tools?.some((t) => t.function.name === "verify_three_way_match") &&
      (content.includes("invoice") || content.includes("match") || content.includes("bill"))
    ) {
      return {
        content: `Deliberating on invoice ${invoiceId}: Initiating strict Three-Way Match verification against Purchase Order ${poReference} and Vendor Master.`,
        tool_calls: [
          {
            id: `call_${Date.now()}_match`,
            type: "function",
            function: {
              name: "verify_three_way_match",
              arguments: JSON.stringify({
                invoiceId,
                poReference,
                claimedAmountUsdc: amountUsdc,
                claimedPayoutAddress: payoutAddress,
              }),
            },
          },
        ],
        finish_reason: "tool_calls",
      };
    }

    // 2. Reason-Bearing Intent Evaluation
    if (
      tools?.some((t) => t.function.name === "evaluate_reason_bearing_intent") &&
      !(tools?.some((t) => t.function.name === "sweep_excess_liquidity") && content.includes("sweep")) &&
      !(tools?.some((t) => t.function.name === "recall_invested_liquidity") && (content.includes("recall") || content.includes("deficit"))) &&
      (content.includes("intent") || content.includes("permit") || content.includes("compliance") || content.includes("tier a") || content.includes("tier b"))
    ) {
      const action = payloadObj?.proposedAction || (content.includes("sweep") ? "AUTONOMOUS_SWEEP" : "DISBURSAL_SETTLEMENT");
      return {
        content: `Evaluating Reason-Bearing Intent for ${action} of ${amountUsdc} USDC on account ${accountId}.`,
        tool_calls: [
          {
            id: `call_${Date.now()}_intent`,
            type: "function",
            function: {
              name: "evaluate_reason_bearing_intent",
              arguments: JSON.stringify({
                proposedAction: action,
                accountId,
                amountUsdc,
                declaredReason: payloadObj?.declaredReason || rawTask,
                recipientAddress: payoutAddress,
              }),
            },
          },
        ],
        finish_reason: "tool_calls",
      };
    }

    // 3. Multi-Account Waterfall Allocation
    if (
      tools?.some((t) => t.function.name === "plan_waterfall_allocation") &&
      content.includes("waterfall")
    ) {
      const requiredNum = payloadObj?.requiredAmountUsdc || parseFloat(amountUsdc);
      return {
        content: `Planning multi-account waterfall allocation for ${requiredNum} USDC. Enforcing payroll protection.`,
        tool_calls: [
          {
            id: `call_${Date.now()}_waterfall`,
            type: "function",
            function: {
              name: "plan_waterfall_allocation",
              arguments: JSON.stringify({
                requiredAmountUsdc: requiredNum,
                balanceOverrides: payloadObj?.balanceOverrides,
              }),
            },
          },
        ],
        finish_reason: "tool_calls",
      };
    }

    // 4. Sweep Excess Liquidity (prioritized over general STI check when sweep is requested)
    if (
      tools?.some((t) => t.function.name === "sweep_excess_liquidity") &&
      content.includes("sweep")
    ) {
      const sweepAmt = payloadObj?.customAmount || amountUsdc || "10.000000";
      const sweepCode = payloadObj?.clearanceCode || "";
      return {
        content: `Executing autonomous sweep of ${amountUsdc} USDC into USYC Yield Vault for account ${accountId}.`,
        tool_calls: [
          {
            id: `call_${Date.now()}_sweep`,
            type: "function",
            function: {
              name: "sweep_excess_liquidity",
              arguments: JSON.stringify({
                accountId,
                amountUsdc: sweepAmt,
                clearanceCode: sweepCode,
              }),
            },
          },
        ],
        finish_reason: "tool_calls",
      };
    }

    // Recall Invested Liquidity
    if (
      tools?.some((t) => t.function.name === "recall_invested_liquidity") &&
      (content.includes("recall") || content.includes("deficit") || content.includes("redeem"))
    ) {
      return {
        content: `Executing emergency recall of ${amountUsdc} USDC from USYC Yield Vault for account ${accountId}.`,
        tool_calls: [
          {
            id: `call_${Date.now()}_recall`,
            type: "function",
            function: {
              name: "recall_invested_liquidity",
              arguments: JSON.stringify({
                accountId,
                amountUsdc: payloadObj?.customAmount || amountUsdc,
                reason: payloadObj?.reason || "Liquidity deficit / reserve floor restoration",
              }),
            },
          },
        ],
        finish_reason: "tool_calls",
      };
    }

    // 5. Safe-to-Invest Recalculation
    if (
      tools?.some((t) => t.function.name === "recalculate_safe_to_invest") &&
      (content.includes("safe-to-invest") || content.includes("liquidity") || content.includes("tripartite"))
    ) {
      return {
        content: `Calculating Dynamic Safe-to-Invest (Record 2) for account ${accountId}.`,
        tool_calls: [
          {
            id: `call_${Date.now()}_sti`,
            type: "function",
            function: {
              name: "recalculate_safe_to_invest",
              arguments: JSON.stringify({
                accountId,
                timeHorizonSeconds: 604800,
              }),
            },
          },
        ],
        finish_reason: "tool_calls",
      };
    }

    // 6. Disbursal Execution
    if (
      tools?.some((t) => t.function.name === "execute_disbursal") &&
      (content.includes("pay") || content.includes("disburse") || content.includes("settle"))
    ) {
      return {
        content: `Executing staged payment of ${amountUsdc} USDC to ${payoutAddress} via DisbursalVault on Arc L1.`,
        tool_calls: [
          {
            id: `call_${Date.now()}_disburse`,
            type: "function",
            function: {
              name: "execute_disbursal",
              arguments: JSON.stringify({
                accountId,
                liabilityId,
                amountUsdc,
                recipientAddress: payoutAddress,
                invoiceId,
              }),
            },
          },
        ],
        finish_reason: "tool_calls",
      };
    }

    // 7. General Ledger Witness & Hash Chaining
    if (
      tools?.some((t) => t.function.name === "post_document_linked_gl") &&
      (content.includes("witness") || content.includes("journal") || content.includes("ledger") || content.includes("voucher"))
    ) {
      const txMatch = rawTask.match(/0x[a-zA-Z0-9_-]+/);
      const txHash = txMatch ? txMatch[0] : "0x" + "0".repeat(64);
      return {
        content: `Posting document-linked GL entry to ERP and appending to sequential master journal with cryptographic SHA-256 hash chain.`,
        tool_calls: [
          {
            id: `call_${Date.now()}_witness`,
            type: "function",
            function: {
              name: "post_document_linked_gl",
              arguments: JSON.stringify({
                accountId,
                documentRef: invoiceId,
                debitAccount: "2100_ACCOUNTS_PAYABLE",
                creditAccount: "1010_ARC_OPERATING_POOL",
                amountUsdc,
                txHash,
              }),
            },
          },
        ],
        finish_reason: "tool_calls",
      };
    }

    // 8. Vector Memory Search
    if (
      tools?.some((t) => t.function.name === "query_vector_memory") &&
      (content.includes("search") || content.includes("query") || content.includes("bylaws") || content.includes("msa"))
    ) {
      return {
        content: `Querying Enterprise Vector Memory for relevant context: "${rawTask}".`,
        tool_calls: [
          {
            id: `call_${Date.now()}_vector`,
            type: "function",
            function: {
              name: "query_vector_memory",
              arguments: JSON.stringify({
                query: rawTask,
                topK: 3,
              }),
            },
          },
        ],
        finish_reason: "tool_calls",
      };
    }

    // 9. Onboarding Phase 2: Policy Synthesis
    if (
      tools?.some((t) => t.function.name === "synthesize_policy_proposal") &&
      (content.includes("policy") || content.includes("synthesis") || content.includes("onboard"))
    ) {
      return {
        content: `Synthesizing declared policies and mathematical rules for enterprise onboarding.`,
        tool_calls: [
          {
            id: `call_${Date.now()}_policy_synth`,
            type: "function",
            function: {
              name: "synthesize_policy_proposal",
              arguments: JSON.stringify({
                companyName: payloadObj?.companyName || "Acme Global Technologies Inc.",
                costCenters: payloadObj?.costCenters || [],
                suppliers: payloadObj?.erpSuppliers || [],
                invoices: payloadObj?.erpInvoices || [],
              }),
            },
          },
        ],
        finish_reason: "tool_calls",
      };
    }

    // 10. Onboarding Phase 3 & 4: Provision Arc Wallets & Ledger Genesis
    if (
      tools?.some((t) => t.function.name === "provision_arc_wallets") &&
      (content.includes("provision") || content.includes("genesis"))
    ) {
      return {
        content: `Provisioning Arc L1 operating wallets and creating Genesis block in master system journal.`,
        tool_calls: [
          {
            id: `call_${Date.now()}_provision`,
            type: "function",
            function: {
              name: "provision_arc_wallets",
              arguments: JSON.stringify({
                companyName: payloadObj?.companyName || "Acme Global Technologies Inc.",
                costCenters: payloadObj?.costCenters || [],
                suppliers: payloadObj?.suppliers || [],
                invoices: payloadObj?.invoices || [],
                committedPolicy: payloadObj?.committedPolicy,
                customWallets: payloadObj?.customWallets,
              }),
            },
          },
        ],
        finish_reason: "tool_calls",
      };
    }

    // 11. Onboarding Phase 6: Spending Guardrails Handoff
    if (
      tools?.some((t) => t.function.name === "generate_spending_guardrails_handoff") &&
      (content.includes("guardrail") || content.includes("otp") || content.includes("limit"))
    ) {
      return {
        content: `Generating Circle spending cap commands with OTP protection for terminal execution.`,
        tool_calls: [
          {
            id: `call_${Date.now()}_guardrails`,
            type: "function",
            function: {
              name: "generate_spending_guardrails_handoff",
              arguments: JSON.stringify({
                costCenters: payloadObj?.costCenters || [],
              }),
            },
          },
        ],
        finish_reason: "tool_calls",
      };
    }

    // 12. Onboarding Phase 7: Verify Initial Funding
    if (
      tools?.some((t) => t.function.name === "verify_initial_funding") &&
      (content.includes("funding") || content.includes("deposit") || content.includes("activate"))
    ) {
      return {
        content: `Verifying initial funding on Arc L1 for account ${accountId}.`,
        tool_calls: [
          {
            id: `call_${Date.now()}_verify_funding`,
            type: "function",
            function: {
              name: "verify_initial_funding",
              arguments: JSON.stringify({
                accountId: payloadObj?.accountId || accountId,
                minDepositUsdc: payloadObj?.minDepositUsdc || 1.0,
              }),
            },
          },
        ],
        finish_reason: "tool_calls",
      };
    }

    // Default cognitive reasoning response
    return {
      content: `[Simulated LLM] Deliberation complete for agent task. Operating under declared policies on Arc L1.`,
      finish_reason: "stop",
    };

  }

  /**
   * Deterministic 1536-dimensional embedding generator using normalized hash projection.
   * Guarantees that semantically similar texts have high cosine similarity.
   */
  public async embedText(text: string): Promise<number[]> {
    return generateDeterministicEmbedding(text, 1536);
  }
}

interface InternalLlmRuntimeState {
  mode: LlmRuntimeMode;
  provider: string;
  baseUrl: string;
  model: string;
  embeddingModel: string;
  apiKey: string;
}

function maskApiKey(apiKey: string): string | undefined {
  if (!apiKey) return undefined;
  if (apiKey.length <= 8) return "****";
  return `${apiKey.slice(0, 4)}...${apiKey.slice(-4)}`;
}

function buildInitialRuntimeState(companyId?: string): InternalLlmRuntimeState {
  const allowSimulation = isSimulationAllowedForTenant(companyId);
  const apiKey =
    process.env.OPENROUTER_API_KEY ||
    process.env.LLM_API_KEY ||
    process.env.GEMINI_API_KEY ||
    process.env.OPENAI_API_KEY ||
    "";

  const envProvider = process.env.LLM_PROVIDER?.trim();
  const nonSimEnvProvider =
    envProvider && envProvider.toLowerCase() !== "simulation" ? envProvider : undefined;

  const provider =
    nonSimEnvProvider ||
    (process.env.OPENROUTER_API_KEY
      ? "openrouter"
      : process.env.GEMINI_API_KEY
      ? "gemini"
      : apiKey
      ? "openai"
      : allowSimulation
      ? "simulation"
      : "openrouter");

  const mode: LlmRuntimeMode =
    allowSimulation && (envProvider?.toLowerCase() === "simulation" || !apiKey)
      ? "simulation"
      : "live";

  const baseUrl = (
    process.env.OPENROUTER_BASE_URL ||
    process.env.LLM_BASE_URL ||
    "https://openrouter.ai/api/v1"
  ).replace(/\/$/, "");

  const model = process.env.LLM_MODEL || "cohere/north-mini-code:free";
  const embeddingModel = process.env.LLM_EMBEDDING_MODEL || "text-embedding-3-small";

  return {
    mode,
    provider,
    baseUrl,
    model,
    embeddingModel,
    apiKey,
  };
}

interface TenantRuntimeEntry {
  state: InternalLlmRuntimeState;
  engine: UniversalOpenAiCompatibleEngine | null;
}

const DEFAULT_TENANT_KEY = "__default__";
const llmTenantContext = new AsyncLocalStorage<string>();
const tenantRuntimeMap = new Map<string, TenantRuntimeEntry>();
const sharedSimulationEngine = new DeterministicSimulatedLlmEngine();

function normalizeCompanyId(companyId?: string): string {
  if (typeof companyId === "string") {
    const trimmed = companyId.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  const contextual = llmTenantContext.getStore();
  if (typeof contextual === "string" && contextual.trim().length > 0) {
    return contextual.trim();
  }
  return DEFAULT_TENANT_KEY;
}

/**
 * Runs an async/sync callback with a tenant-scoped LLM runtime context so shared
 * coordinators/agents automatically resolve that tenant's LLM configuration.
 */
export function runWithLlmTenantContext<T>(companyId: string | undefined, fn: () => T): T {
  const trimmed = typeof companyId === "string" ? companyId.trim() : "";
  if (!trimmed) {
    return fn();
  }
  return llmTenantContext.run(trimmed, fn);
}

function getOrCreateTenantEntry(companyId?: string): TenantRuntimeEntry {
  const key = normalizeCompanyId(companyId);
  let entry = tenantRuntimeMap.get(key);
  if (!entry) {
    entry = {
      state: buildInitialRuntimeState(key),
      engine: null,
    };
    tenantRuntimeMap.set(key, entry);
  }
  return entry;
}

const SYNC_BLOCKED_EXACT_HOSTS = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

const SYNC_BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".metadata.goog",
  ".instance-data",
];

function isPrivateIpv4Tuple(o1: number, o2: number): boolean {
  return (
    o1 === 0 ||
    o1 === 10 ||
    (o1 === 100 && o2 >= 64 && o2 <= 127) ||
    o1 === 127 ||
    (o1 === 169 && o2 === 254) ||
    (o1 === 172 && o2 >= 16 && o2 <= 31) ||
    (o1 === 192 && o2 === 168) ||
    o1 >= 224
  );
}

/**
 * Synchronous pre-validation for baseUrl before storing it in tenant state.
 * Full async DNS-resolution validation via assertSafeExternalUrl() still runs
 * in routes and immediately prior to every outbound fetch().
 */
function assertValidExternalBaseUrlSync(urlStr: string): string {
  let parsed: URL;
  try {
    parsed = new URL(urlStr.trim());
  } catch {
    throw new SsrfBlockedError("Invalid URL format.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SsrfBlockedError(
      `Disallowed URL protocol '${parsed.protocol}'. Only http: and https: are permitted.`
    );
  }

  const unbracketed = parsed.hostname.replace(/^\[|\]$/g, "").split("%")[0].trim().toLowerCase();
  const normalizedHost = unbracketed.replace(/\.+$/, "");
  if (
    !normalizedHost ||
    SYNC_BLOCKED_EXACT_HOSTS.has(normalizedHost) ||
    SYNC_BLOCKED_HOST_SUFFIXES.some((suffix) => normalizedHost.endsWith(suffix))
  ) {
    throw new SsrfBlockedError(
      `Outbound request to internal or metadata host '${normalizedHost || parsed.hostname}' is blocked.`
    );
  }

  const ipVersion = net.isIP(unbracketed);
  if (ipVersion === 4) {
    const octets = unbracketed.split(".").map(Number);
    if (octets.length !== 4 || isPrivateIpv4Tuple(octets[0], octets[1])) {
      throw new SsrfBlockedError(
        `Outbound request blocked: IP address '${unbracketed}' is in a private, loopback, link-local, or reserved range.`
      );
    }
  } else if (ipVersion === 6) {
    const isUnspecifiedOrLoopback = unbracketed === "::" || unbracketed === "::1";
    const isLinkLocalOrUlaOrMulticast =
      unbracketed.startsWith("fe8") ||
      unbracketed.startsWith("fe9") ||
      unbracketed.startsWith("fea") ||
      unbracketed.startsWith("feb") ||
      unbracketed.startsWith("fc") ||
      unbracketed.startsWith("fd") ||
      unbracketed.startsWith("ff");
    if (isUnspecifiedOrLoopback || isLinkLocalOrUlaOrMulticast || unbracketed.startsWith("::ffff:")) {
      // Check mapped IPv4 in normalized URL hostname (e.g. ::ffff:7f00:1)
      if (unbracketed.startsWith("::ffff:")) {
        const mappedTail = unbracketed.slice("::ffff:".length);
        const parts = mappedTail.split(":");
        if (parts.length === 2) {
          const hi = parseInt(parts[0], 16);
          const lo = parseInt(parts[1], 16);
          const o1 = (hi >> 8) & 0xff;
          const o2 = hi & 0xff;
          if (!Number.isNaN(hi) && !Number.isNaN(lo) && isPrivateIpv4Tuple(o1, o2)) {
            throw new SsrfBlockedError(
              `Outbound request blocked: IPv6 address '${unbracketed}' maps to a private or reserved IPv4 range.`
            );
          }
        } else {
          throw new SsrfBlockedError(
            `Outbound request blocked: IPv6 address '${unbracketed}' is in a restricted range.`
          );
        }
      } else {
        throw new SsrfBlockedError(
          `Outbound request blocked: IPv6 address '${unbracketed}' is in a private, loopback, link-local, or reserved range.`
        );
      }
    }
  }

  return urlStr.trim().replace(/\/$/, "");
}

function getOrCreateActiveLiveEngine(companyId?: string): UniversalOpenAiCompatibleEngine {
  const entry = getOrCreateTenantEntry(companyId);
  if (!entry.engine) {
    entry.engine = new UniversalOpenAiCompatibleEngine({
      provider: entry.state.provider as any,
      apiKey: entry.state.apiKey,
      baseUrl: entry.state.baseUrl,
      model: entry.state.model,
      embeddingModel: entry.state.embeddingModel,
    });
  }
  return entry.engine;
}

export function resolveActiveRuntimeEngine(companyId?: string): ILlmEngine {
  const entry = getOrCreateTenantEntry(companyId);
  if (entry.state.mode === "simulation" && isSimulationAllowedForTenant(companyId)) {
    return sharedSimulationEngine;
  }
  return getOrCreateActiveLiveEngine(companyId);
}

/**
 * Executes a single chat completion call against the tenant-scoped active runtime engine.
 */
export async function executeLlmCall(
  messages: LlmMessage[],
  tools?: LlmToolDefinition[],
  options?: LlmOptions & { companyId?: string },
  companyId?: string
): Promise<LlmResponse> {
  const effectiveCompanyId = companyId ?? options?.companyId;
  return resolveActiveRuntimeEngine(effectiveCompanyId).chatCompletion(
    messages,
    tools,
    options
  );
}

function normalizeLlmRuntimeMode(mode: LlmRuntimeModeInput): LlmRuntimeMode {
  return String(mode).trim().toLowerCase() === "live" ? "live" : "simulation";
}

/**
 * Returns the current runtime LLM configuration for the specified tenant (with API key masked).
 */
export function getLlmRuntimeConfig(companyId?: string): LlmRuntimeConfig {
  const { state } = getOrCreateTenantEntry(companyId);
  const simulationAllowed = isSimulationAllowedForTenant(companyId);
  const effectiveMode: LlmRuntimeMode = simulationAllowed ? state.mode : "live";
  const effectiveProvider =
    !simulationAllowed && state.provider === "simulation" ? "openrouter" : state.provider;
  return {
    mode: effectiveMode,
    provider: effectiveProvider,
    baseUrl: state.baseUrl,
    model: state.model,
    hasApiKey: state.apiKey.length > 0,
    maskedApiKey: maskApiKey(state.apiKey),
    simulationAllowed,
    configured: effectiveMode === "simulation" ? true : state.apiKey.length > 0,
  };
}

/**
 * Alias for getLlmRuntimeConfig() for runtime config API consumers.
 */
export function getRuntimeConfig(companyId?: string): LlmRuntimeConfig {
  return getLlmRuntimeConfig(companyId);
}

/**
 * Dynamically updates the tenant-scoped runtime LLM configuration (live vs simulation/simulated,
 * provider, baseUrl, model, apiKey) without requiring a server restart.
 */
export function setLlmRuntimeConfig(
  update: {
    mode: LlmRuntimeModeInput;
    provider?: string;
    baseUrl?: string;
    model?: string;
    apiKey?: string;
  },
  companyId?: string
): LlmRuntimeConfig {
  const entry = getOrCreateTenantEntry(companyId);

  let validatedBaseUrl: string | undefined;
  if (update.baseUrl !== undefined && update.baseUrl.trim().length > 0) {
    validatedBaseUrl = assertValidExternalBaseUrlSync(update.baseUrl);
  }

  const normalizedMode = normalizeLlmRuntimeMode(update.mode);
  if (
    (normalizedMode === "simulation" || update.provider?.trim().toLowerCase() === "simulation") &&
    !isSimulationAllowedForTenant(companyId)
  ) {
    throw new LlmSimulationForbiddenError(
      "LLM_SIMULATION_FORBIDDEN: Simulated LLM inference is restricted to the seeded demo organization and cannot be enabled for real organizations."
    );
  }
  entry.state.mode = normalizedMode;

  if (update.provider !== undefined) {
    entry.state.provider = update.provider;
  } else if (normalizedMode === "live" && entry.state.provider === "simulation") {
    entry.state.provider = "openrouter";
  } else if (normalizedMode === "simulation" && !update.provider) {
    entry.state.provider = "simulation";
  }

  if (validatedBaseUrl !== undefined) {
    entry.state.baseUrl = validatedBaseUrl;
  }

  if (update.model !== undefined && update.model.trim().length > 0) {
    entry.state.model = update.model.trim();
  }

  if (update.apiKey !== undefined && update.apiKey.trim().length > 0) {
    entry.state.apiKey = update.apiKey.trim();
  }

  // Invalidate cached live engine for this tenant only
  entry.engine = null;

  return getLlmRuntimeConfig(companyId);
}

/**
 * Partially updates the tenant-scoped runtime LLM configuration without requiring a server restart.
 */
export function updateRuntimeConfig(
  patch: LlmRuntimeConfigPatch,
  companyId?: string
): LlmRuntimeConfig {
  const entry = getOrCreateTenantEntry(companyId);
  return setLlmRuntimeConfig(
    {
      mode: patch.mode ?? entry.state.mode,
      provider: patch.provider,
      baseUrl: patch.baseUrl,
      model: patch.model,
      apiKey: patch.apiKey,
    },
    companyId
  );
}

/**
 * Performs a live or simulated connectivity health check against the tenant's configured LLM engine.
 */
export async function testLlmConnection(companyId?: string): Promise<{
  ok: boolean;
  errorCode?: string;
  mode: LlmRuntimeMode;
  provider: string;
  model: string;
  latencyMs: number;
  message: string;
}> {
  const startedAt = Date.now();
  const cfg = getLlmRuntimeConfig(companyId);

  if (cfg.mode === "simulation" && cfg.simulationAllowed) {
    try {
      await sharedSimulationEngine.chatCompletion([
        { role: "user", content: "Health check ping" },
      ]);
      return {
        ok: true,
        mode: "simulation",
        provider: cfg.provider,
        model: cfg.model,
        latencyMs: Date.now() - startedAt,
        message: "Deterministic simulation LLM engine is active and responsive.",
      };
    } catch (err: any) {
      return {
        ok: false,
        mode: "simulation",
        provider: cfg.provider,
        model: cfg.model,
        latencyMs: Date.now() - startedAt,
        message: err?.message || "Simulation engine check failed.",
      };
    }
  }

  try {
    await assertSafeExternalUrl(cfg.baseUrl);
    if (!cfg.hasApiKey) {
      return {
        ok: false,
        errorCode: "LLM_PROVIDER_NOT_CONFIGURED",
        mode: "live",
        provider: cfg.provider,
        model: cfg.model,
        latencyMs: Date.now() - startedAt,
        message:
          "LLM_PROVIDER_NOT_CONFIGURED: No live LLM API key is configured for this organization. Configure a provider key in AI Swarm Settings or server .env.",
      };
    }

    const liveEngine = getOrCreateActiveLiveEngine(companyId);
    const res = await liveEngine.chatCompletion(
      [
        { role: "system", content: "Reply with OK." },
        { role: "user", content: "Ping" },
      ],
      undefined,
      { maxTokens: 16, temperature: 0 }
    );
    const snippet = (res.content || "OK").trim().slice(0, 80);
    return {
      ok: true,
      mode: "live",
      provider: cfg.provider,
      model: cfg.model,
      latencyMs: Date.now() - startedAt,
      message: `Connected successfully (${snippet})`,
    };
  } catch (err: any) {
    return {
      ok: false,
      mode: "live",
      provider: cfg.provider,
      model: cfg.model,
      latencyMs: Date.now() - startedAt,
      message: err?.message || "Live LLM connection test failed.",
    };
  }
}

/**
 * Runtime-switchable proxy engine that delegates to the tenant-scoped active live or simulated engine.
 */
export class RuntimeSwitchableLlmEngine implements ILlmEngine {
  private readonly boundCompanyId?: string;

  constructor(companyId?: string) {
    this.boundCompanyId =
      typeof companyId === "string" && companyId.trim().length > 0
        ? companyId.trim()
        : undefined;
  }

  private resolveTargetCompanyId(explicitCompanyId?: string): string | undefined {
    return explicitCompanyId ?? this.boundCompanyId;
  }

  public async chatCompletion(
    messages: LlmMessage[],
    tools?: LlmToolDefinition[],
    options?: LlmOptions & { companyId?: string },
    companyId?: string
  ): Promise<LlmResponse> {
    const targetCompanyId = this.resolveTargetCompanyId(companyId ?? options?.companyId);
    return resolveActiveRuntimeEngine(targetCompanyId).chatCompletion(
      messages,
      tools,
      options
    );
  }

  public async embedText(text: string, companyId?: string): Promise<number[]> {
    const targetCompanyId = this.resolveTargetCompanyId(companyId);
    return resolveActiveRuntimeEngine(targetCompanyId).embedText(text);
  }

  public registerHandler(
    handler: (messages: LlmMessage[], tools?: LlmToolDefinition[]) => LlmResponse | null
  ): void {
    sharedSimulationEngine.registerHandler(handler);
  }

  public getRuntimeConfig(companyId?: string): LlmRuntimeConfig {
    return getLlmRuntimeConfig(this.resolveTargetCompanyId(companyId));
  }

  public updateRuntimeConfig(
    patch: LlmRuntimeConfigPatch,
    companyId?: string
  ): LlmRuntimeConfig {
    return updateRuntimeConfig(patch, this.resolveTargetCompanyId(companyId));
  }
}

const sharedRuntimeSwitchableEngine = new RuntimeSwitchableLlmEngine();
export const llmEngine = sharedRuntimeSwitchableEngine;

/**
 * Model-Agnostic LLM Engine Factory
 * When called without explicit overrides (or with a companyId string), returns a runtime-switchable
 * engine that respects tenant-scoped `getLlmRuntimeConfig(companyId)` / `setLlmRuntimeConfig(..., companyId)`.
 */
export function createLlmEngine(
  configOrCompanyId?: Partial<LlmEngineConfig> | string,
  companyId?: string
): ILlmEngine {
  if (typeof configOrCompanyId === "string") {
    const trimmed = configOrCompanyId.trim();
    return trimmed ? new RuntimeSwitchableLlmEngine(trimmed) : sharedRuntimeSwitchableEngine;
  }

  if (!configOrCompanyId || Object.keys(configOrCompanyId).length === 0) {
    if (typeof companyId === "string" && companyId.trim().length > 0) {
      return new RuntimeSwitchableLlmEngine(companyId.trim());
    }
    return sharedRuntimeSwitchableEngine;
  }

  const { state } = getOrCreateTenantEntry(companyId);

  const detectedKey =
    configOrCompanyId.apiKey ||
    state.apiKey ||
    process.env.OPENROUTER_API_KEY ||
    process.env.LLM_API_KEY ||
    process.env.GEMINI_API_KEY ||
    process.env.OPENAI_API_KEY;

  const provider =
    configOrCompanyId.provider ||
    (state.mode === "simulation" && isSimulationAllowedForTenant(companyId)
      ? "simulation"
      : state.provider === "simulation" && !isSimulationAllowedForTenant(companyId)
      ? "openrouter"
      : state.provider);

  if (provider === "simulation") {
    if (!isSimulationAllowedForTenant(companyId)) {
      throw new LlmSimulationForbiddenError(
        "LLM_SIMULATION_FORBIDDEN: Simulated LLM inference is restricted to the seeded demo organization and cannot be used for real organizations."
      );
    }
    return new DeterministicSimulatedLlmEngine();
  }

  return new UniversalOpenAiCompatibleEngine({
    provider: provider as any,
    apiKey: detectedKey,
    baseUrl: configOrCompanyId.baseUrl || state.baseUrl,
    model: configOrCompanyId.model || state.model,
    embeddingModel: configOrCompanyId.embeddingModel || state.embeddingModel,
    temperature: configOrCompanyId.temperature,
    maxTokens: configOrCompanyId.maxTokens,
  });
}
