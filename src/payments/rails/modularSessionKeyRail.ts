import crypto from "crypto";
import { SessionKeyRepo, SessionKeyRecord } from "../../database/repos/sessionKeyRepo.js";
import { ArcClientManager } from "../../foundation/arc/client.js";
import { ArcTransactionExecutor } from "../../foundation/wallets/arcTransactionExecutor.js";
import { ARC_CONSTANTS } from "../../foundation/arc/constants.js";
import { UniversalDisbursalIntent, UniversalDisbursalExecutionResult } from "./types.js";

// Standard ERC-4337 EntryPoint v0.6.0 on EVM/Arc
export const ENTRY_POINT_ADDRESS = "0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789" as const;

export const MODULAR_SESSION_KEY_RAIL_ALIASES = [
  "MODULAR_SESSION_KEY",
  "MODULAR_SESSION_KEYS",
] as const;

export type ModularSessionKeyRailAlias = (typeof MODULAR_SESSION_KEY_RAIL_ALIASES)[number];

export interface PackedUserOperation {
  sender: `0x${string}`;
  nonce: bigint;
  initCode: `0x${string}`;
  callData: `0x${string}`;
  callGasLimit: bigint;
  verificationGasLimit: bigint;
  preVerificationGas: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  paymasterAndData: `0x${string}`;
  signature: `0x${string}`;
}

export class ModularSessionKeyRail {
  private executor?: ArcTransactionExecutor;

  constructor(executor?: ArcTransactionExecutor) {
    this.executor = executor;
  }

  public static isSessionKeyRail(rail?: string): rail is ModularSessionKeyRailAlias {
    return rail === "MODULAR_SESSION_KEY" || rail === "MODULAR_SESSION_KEYS";
  }
  /**
   * Registers a persistent scoped session key for an account into PostgreSQL
   */
  public async registerSessionKey(params: {
    sessionKeyId: string;
    accountId: string;
    allowedRecipient: string;
    maxAmountPerCycleUsdc: number;
    cycleDurationSeconds?: number;
    validUntilTimestamp?: number;
    publicKeyHex?: string;
  }): Promise<SessionKeyRecord> {
    const cycleSec = params.cycleDurationSeconds || 30 * 86400;
    const validUntil = params.validUntilTimestamp || Math.floor(Date.now() / 1000) + 365 * 86400;

    return await SessionKeyRepo.upsertSessionKey({
      session_key_id: params.sessionKeyId,
      account_id: params.accountId,
      allowed_recipient: params.allowedRecipient,
      max_amount_per_cycle_usdc: params.maxAmountPerCycleUsdc,
      cycle_duration_seconds: cycleSec,
      current_cycle_spent_usdc: 0,
      valid_until_timestamp: validUntil,
      public_key_hex: params.publicKeyHex || `0x${crypto.createHash("sha256").update(`${params.accountId}:${params.sessionKeyId}`).digest("hex")}`,
      is_active: true,
    });
  }

  /**
   * Executes payment via Rail 2: ERC-4337 / ERC-6900 Scoped Session Key Module
   * Constructs valid UserOperation and submits through paymaster infrastructure.
   */
  public async execute(
    intent: UniversalDisbursalIntent,
    allocations: Array<{ accountId: string; amountUsdc: number; isPrimary: boolean }>,
    sessionKeyId?: string
  ): Promise<UniversalDisbursalExecutionResult> {
    const keyId = sessionKeyId || intent.sessionKeyId || `session_${intent.vendorId}`;
    const record = await SessionKeyRepo.getSessionKeyById(keyId);

    if (!record) {
      return {
        intentId: intent.intentId,
        rail: "MODULAR_SESSION_KEY",
        success: false,
        status: "REJECTED_BY_POLICY",
        totalAmountUsdc: intent.amountUsdc,
        allocations,
        executionTimestamp: new Date().toISOString(),
        error: `SESSION_KEY_NOT_FOUND: Scoped session key '${keyId}' does not exist in registry. Auto-creation of unauthorized session keys is strictly prohibited.`,
      };
    }

    // Invariant 1: Recipient address validation (Payee substitution defense)
    if (intent.payoutAddress && record.allowed_recipient.toLowerCase() !== intent.payoutAddress.toLowerCase()) {
      return {
        intentId: intent.intentId,
        rail: "MODULAR_SESSION_KEY",
        success: false,
        status: "REJECTED_BY_POLICY",
        totalAmountUsdc: intent.amountUsdc,
        allocations,
        executionTimestamp: new Date().toISOString(),
        error: `Session key '${keyId}' is locked to recipient ${record.allowed_recipient}, but claimed address is ${intent.payoutAddress}.`,
      };
    }

    // Invariant 2: Period spending cap validation (with automatic cycle window rollover)
    const nowSec = Math.floor(Date.now() / 1000);
    const isCycleExpired =
      record.last_executed_timestamp !== null &&
      record.last_executed_timestamp !== undefined &&
      nowSec - Number(record.last_executed_timestamp) >= Number(record.cycle_duration_seconds);
    const currentSpent = isCycleExpired ? 0 : Number(record.current_cycle_spent_usdc || 0);
    if (currentSpent + intent.amountUsdc > Number(record.max_amount_per_cycle_usdc)) {
      return {
        intentId: intent.intentId,
        rail: "MODULAR_SESSION_KEY",
        success: false,
        status: "ESCALATE_TO_SPRS",
        totalAmountUsdc: intent.amountUsdc,
        allocations,
        sessionKeyId: keyId,
        sprsRequestId: `SPRS_SESS_${Date.now()}_${Math.floor(Math.random() * 100000)}`,
        executionTimestamp: new Date().toISOString(),
        error: `Cycle spending cap exceeded: proposed ${intent.amountUsdc} USDC brings cycle spend to ${(currentSpent + intent.amountUsdc).toFixed(2)} USDC (cap: ${record.max_amount_per_cycle_usdc} USDC). Escalated to human gate.`,
      };
    }

    // Invariant 3: Expiry validation
    if (nowSec > Number(record.valid_until_timestamp)) {
      return {
        intentId: intent.intentId,
        rail: "MODULAR_SESSION_KEY",
        success: false,
        status: "REJECTED_BY_POLICY",
        totalAmountUsdc: intent.amountUsdc,
        allocations,
        executionTimestamp: new Date().toISOString(),
        error: `Session key '${keyId}' expired at ${new Date(Number(record.valid_until_timestamp) * 1000).toISOString()}.`,
      };
    }

    const bundlerUrl = process.env.BIZARC_BUNDLER_URL;
    let transactionHash: `0x${string}`;

    if (bundlerUrl && intent.userOperation) {
      const rpcResponse = await fetch(bundlerUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_sendUserOperation", params: [intent.userOperation, ENTRY_POINT_ADDRESS] }),
        signal: AbortSignal.timeout(15_000),
      });
      const rpcPayload = await rpcResponse.json() as { result?: `0x${string}`; error?: { message?: string } };
      if (!rpcResponse.ok || !rpcPayload.result) {
        return {
          intentId: intent.intentId, rail: "MODULAR_SESSION_KEY", success: false, status: "REJECTED_BY_POLICY", totalAmountUsdc: intent.amountUsdc, allocations, sessionKeyId: keyId,
          executionTimestamp: new Date().toISOString(), error: `Bundler rejected UserOperation: ${rpcPayload.error?.message ?? `HTTP ${rpcResponse.status}`}`,
        };
      }

      const userOpHash = rpcPayload.result;
      let confirmedTx: `0x${string}` | undefined;
      for (let attempt = 0; attempt < 20 && !confirmedTx; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 1_000));
        const receiptResponse = await fetch(bundlerUrl, {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: attempt + 2, method: "eth_getUserOperationReceipt", params: [userOpHash] }), signal: AbortSignal.timeout(15_000),
        });
        const receiptPayload = await receiptResponse.json() as { result?: { receipt?: { transactionHash?: `0x${string}`; success?: boolean } } };
        if (receiptPayload.result?.receipt?.success === false) throw new Error(`Bundled UserOperation ${userOpHash} reverted.`);
        confirmedTx = receiptPayload.result?.receipt?.transactionHash;
      }
      if (!confirmedTx) throw new Error(`Bundler accepted UserOperation ${userOpHash}, but it was not included within 20 seconds.`);
      transactionHash = confirmedTx;
    } else if (process.env.NODE_ENV === "test" && process.env.ENABLE_MOCKS === "true") {
      console.warn(`[ModularSessionKeyRail] LOUD WARNING: SIMULATING BUNDLED USEROPERATION in test mode.`);
      transactionHash = `0x${Date.now().toString(16).padStart(64, "0")}` as `0x${string}`;
    } else {
      return {
        intentId: intent.intentId,
        rail: "MODULAR_SESSION_KEY",
        success: false,
        status: "REJECTED_BY_POLICY",
        totalAmountUsdc: intent.amountUsdc,
        allocations,
        sessionKeyId: keyId,
        executionTimestamp: new Date().toISOString(),
        error: !bundlerUrl
          ? "ERC-4337 bundler URL (BIZARC_BUNDLER_URL) is not configured. EOA transfer fallbacks are strictly prohibited."
          : `Valid ERC-4337 UserOperation signed with session key '${keyId}' is required. Unsigned or raw EOA transfers are strictly rejected.`,
      };
    }

    // Update persistent cycle spending in PostgreSQL
    await SessionKeyRepo.recordExecution(keyId, intent.amountUsdc, nowSec);

    return {
      intentId: intent.intentId,
      rail: "MODULAR_SESSION_KEY",
      success: true,
      status: "EXECUTED",
      totalAmountUsdc: intent.amountUsdc,
      allocations,
      sessionKeyId: keyId,
      txHash: transactionHash,
      executionTimestamp: new Date().toISOString(),
    };
  }
}
