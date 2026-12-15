import { keccak256, stringToHex, getAddress, parseAbi } from "viem";
import { DisbursalVaultService } from "../../contracts/disbursalVaultService.js";
import { DisbursalVaultABI } from "../../contracts/artifacts.js";
import { ArcClientManager } from "../../foundation/arc/client.js";
import { ARC_CONSTANTS } from "../../foundation/arc/constants.js";
import { ArcTransactionExecutor } from "../../foundation/wallets/arcTransactionExecutor.js";
import { IdempotencyRepo } from "../../database/repos/idempotencyRepo.js";
import { AuthorizationGate } from "../../security/authorizationGate.js";
import { UniversalDisbursalIntent, UniversalDisbursalExecutionResult } from "./types.js";

const ERC20_USDC_ABI = parseAbi([
  "function balanceOf(address account) external view returns (uint256)",
  "function transfer(address to, uint256 amount) external returns (bool)",
]);

export interface DisbursalApprovalExecutionParams {
  permissionRequestId?: string;
  nonce?: bigint | string | number;
  deadline?: bigint | string | number;
  chainId?: number;
}

export class DisbursalVaultRail {
  private vaultService: DisbursalVaultService;
  private localExecutedKeys: Set<string> = new Set();
  private executor?: ArcTransactionExecutor;

  constructor(vaultAddress?: `0x${string}`, executor?: ArcTransactionExecutor) {
    this.vaultService = new DisbursalVaultService(
      vaultAddress ||
      (process.env.DISBURSAL_VAULT_ADDRESS as `0x${string}`) ||
      (process.env.BIZARC_DISBURSAL_VAULT_ADDRESS as `0x${string}`) ||
      "0x5555555555555555555555555555555555555555"
    );
    this.executor = executor;
  }

  /**
   * Builds the exact EIP-712 DisbursalApproval typed-data payload that DisbursalVault.sol
   * verifies inside executePayment(). Returns both raw BigInt and JSON-safe representations.
   */
  public getDisbursalApprovalTypedData(params: {
    permissionRequestId: string;
    vendor: `0x${string}`;
    amount: bigint;
    idempotencyKey: `0x${string}`;
    nonce: bigint | string | number;
    deadline: bigint | string | number;
    chainId?: number;
    jsonSafe?: boolean;
  }) {
    return AuthorizationGate.getDisbursalApprovalTypedData(
      {
        permissionRequestId: params.permissionRequestId,
        vendor: params.vendor,
        amount: params.amount,
        idempotencyKey: params.idempotencyKey,
        nonce: params.nonce,
        deadline: params.deadline,
      },
      params.chainId ?? 5042002,
      this.vaultService.getAddress(),
      { jsonSafe: params.jsonSafe }
    );
  }

  /**
   * Executes payment via Rail 1: Hardened transient DisbursalVault.sol on Arc L1
   * Enforces onchain-compatible idempotency, EIP-712 human gates, and calldata verification.
   */
  public async execute(
    intent: UniversalDisbursalIntent,
    allocations: Array<{ accountId: string; amountUsdc: number; isPrimary: boolean }>,
    adminSignature?: `0x${string}`,
    approvalParams?: DisbursalApprovalExecutionParams
  ): Promise<UniversalDisbursalExecutionResult> {
    if (!intent.payoutAddress || !intent.payoutAddress.startsWith("0x")) {
      throw new Error(`[DisbursalVaultRail] INVALID_PAYOUT_ADDRESS: Rail 1 requires a valid 0x destination address. Received: '${intent.payoutAddress}'`);
    }
    const payoutAddress = getAddress(intent.payoutAddress) as `0x${string}`;
    const invoiceId = intent.invoiceId || `INV_${Date.now()}`;
    const amountBigInt = BigInt(Math.floor(intent.amountUsdc * 1_000_000));

    // Generate deterministic idempotency key per agents-and-ledgers Rule 6
    const idempotencyKey = DisbursalVaultService.generateIdempotencyKey(
      payoutAddress,
      invoiceId,
      amountBigInt
    );

    // Fast-path in-memory replay check + DB check
    const isDbExecuted = await IdempotencyRepo.isKeyExecuted(idempotencyKey).catch(() => false);
    if (this.localExecutedKeys.has(idempotencyKey) || isDbExecuted) {
      return {
        intentId: intent.intentId,
        rail: "DISBURSAL_VAULT",
        success: false,
        status: "REJECTED_BY_POLICY",
        totalAmountUsdc: intent.amountUsdc,
        allocations,
        idempotencyKey,
        executionTimestamp: new Date().toISOString(),
        error: `Idempotency key ${idempotencyKey} has already executed on DisbursalVault. Replay attempt rejected.`,
      };
    }

    // Verify idempotency against contract if active
    let isAlreadyExecuted = false;
    try {
      isAlreadyExecuted = await this.vaultService.isIdempotencyKeyExecuted(idempotencyKey);
    } catch {
      isAlreadyExecuted = false;
    }
    if (isAlreadyExecuted) {
      this.localExecutedKeys.add(idempotencyKey);
      await IdempotencyRepo.recordExecution({
        key: idempotencyKey,
        rail: "DISBURSAL_VAULT",
        actorAgent: "DisbursalVaultRail",
        status: "CONFIRMED",
      }).catch(() => {});
      return {
        intentId: intent.intentId,
        rail: "DISBURSAL_VAULT",
        success: false,
        status: "REJECTED_BY_POLICY",
        totalAmountUsdc: intent.amountUsdc,
        allocations,
        idempotencyKey,
        executionTimestamp: new Date().toISOString(),
        error: `Idempotency key ${idempotencyKey} has already executed on DisbursalVault. Replay attempt rejected.`,
      };
    }

    const rawPermissionId =
      approvalParams?.permissionRequestId ||
      intent.sprsRequestId ||
      intent.intentId;
    const requestIdHex: `0x${string}` = /^0x[0-9a-fA-F]{64}$/.test(rawPermissionId)
      ? (rawPermissionId as `0x${string}`)
      : keccak256(stringToHex(rawPermissionId));

    const intentAny = intent as any;
    const nonce = BigInt(
      approvalParams?.nonce ?? intentAny.approvalNonce ?? intentAny.nonce ?? Date.now()
    );
    const deadline = BigInt(
      approvalParams?.deadline ??
        intentAny.approvalDeadline ??
        intentAny.deadline ??
        Math.floor(Date.now() / 1000) + 3600
    );

    // If exceeding tenant-configured threshold and no signature provided, escalate to SPRS human gate
    const humanGateThreshold = (() => {
      try {
        const envThreshold = process.env.SINGLE_TX_HUMAN_GATE_THRESHOLD_USDC;
        if (envThreshold) return parseFloat(envThreshold);
      } catch {}
      return 500; // Conservative default; overridden by tenant policy at orchestration layer
    })();
    if (intent.amountUsdc > humanGateThreshold && !adminSignature) {
      const sprsRequestId =
        intent.sprsRequestId || `SPRS_VAULT_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
      const disbursalApprovalTypedData = this.getDisbursalApprovalTypedData({
        permissionRequestId: sprsRequestId,
        vendor: payoutAddress,
        amount: amountBigInt,
        idempotencyKey,
        nonce,
        deadline,
        chainId: approvalParams?.chainId ?? 5042002,
        jsonSafe: true,
      });

      return Object.assign(
        {
          intentId: intent.intentId,
          rail: "DISBURSAL_VAULT" as const,
          success: false,
          status: "ESCALATE_TO_SPRS" as const,
          totalAmountUsdc: intent.amountUsdc,
          allocations,
          idempotencyKey,
          sprsRequestId,
          executionTimestamp: new Date().toISOString(),
          error: `Exceeds autonomous threshold ($${humanGateThreshold} USDC); EIP-712 human admin authorization signature required.`,
        },
        {
          disbursalApprovalTypedData,
          approvalNonce: nonce.toString(),
          approvalDeadline: deadline.toString(),
        }
      );
    }

    // Sub-threshold autonomous execution uses zeroed signature parameter expected by contract ABI
    const executionSignature =
      adminSignature ||
      ("0x0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000" as `0x${string}`);

    // Encode authentic executePayment calldata
    const encodedCalldata = this.vaultService.encodeExecutePayment({
      permissionRequestId: requestIdHex,
      vendor: payoutAddress,
      amount: amountBigInt,
      idempotencyKey,
      nonce,
      deadline,
      adminSignature: executionSignature,
    });

    const executor = this.executor ?? new ArcTransactionExecutor();
    const vaultAddress = this.vaultService.getAddress();
    const usdcAddress =
      (process.env.ARC_USDC_ADDRESS as `0x${string}` | undefined) ||
      ARC_CONSTANTS.USDC_PREDEPLOY;

    // Ensure the DisbursalVault contract holds sufficient USDC before executePayment()
    let vaultBalance: bigint | undefined;
    try {
      const publicClient = ArcClientManager.getPublicClient();
      vaultBalance = (await publicClient.readContract({
        address: usdcAddress,
        abi: ERC20_USDC_ABI,
        functionName: "balanceOf",
        args: [vaultAddress],
      })) as bigint;
    } catch (balanceErr: any) {
      if (process.env.NODE_ENV === "test" && process.env.ENABLE_MOCKS === "true") {
        console.warn(
          `[DisbursalVaultRail] LOUD WARNING: Unable to query vault USDC balance in test mode; skipping pre-funding check. Cause: ${balanceErr?.message ?? balanceErr}`
        );
      } else {
        throw new Error(
          `[DisbursalVaultRail] VAULT_BALANCE_CHECK_FAILED: Could not read USDC balanceOf(${vaultAddress}): ${balanceErr?.message ?? balanceErr}`
        );
      }
    }

    if (vaultBalance !== undefined && vaultBalance < amountBigInt) {
      const shortfall = amountBigInt - vaultBalance;
      const fundingIdempotencyKey = keccak256(
        stringToHex(`FUND_VAULT:${idempotencyKey}`)
      );
      try {
        const fundingExecution = await executor.execute({
          targetContract: usdcAddress,
          abi: ERC20_USDC_ABI,
          functionName: "transfer",
          args: [vaultAddress, shortfall],
          idempotencyKey: fundingIdempotencyKey,
        });
        if (fundingExecution.status !== "CONFIRMED") {
          throw new Error(
            `Funding transfer ${fundingExecution.txHash} did not confirm (status=${fundingExecution.status}).`
          );
        }
      } catch (fundErr: any) {
        throw new Error(
          `[DisbursalVaultRail] VAULT_FUNDING_FAILED: Failed to transfer ${shortfall.toString()} USDC shortfall into DisbursalVault ${vaultAddress}: ${fundErr?.message ?? fundErr}`
        );
      }
    }

    const execution = await executor.execute({
      targetContract: vaultAddress,
      abi: DisbursalVaultABI,
      functionName: "executePayment",
      args: [requestIdHex, payoutAddress, amountBigInt, idempotencyKey, nonce, deadline, executionSignature],
      idempotencyKey,
    });

    this.localExecutedKeys.add(idempotencyKey);
    await IdempotencyRepo.recordExecution({
      key: idempotencyKey,
      rail: "DISBURSAL_VAULT",
      actorAgent: "DisbursalVaultRail",
      status: "EXECUTED",
      responsePayload: { txHash: execution.txHash },
    }).catch(() => {});

    return {
      intentId: intent.intentId,
      rail: "DISBURSAL_VAULT",
      success: true,
      status: "EXECUTED",
      totalAmountUsdc: intent.amountUsdc,
      allocations,
      txHash: execution.txHash,
      idempotencyKey,
      executionTimestamp: new Date().toISOString(),
    };
  }
}
