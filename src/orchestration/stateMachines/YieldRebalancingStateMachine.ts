/**
 * Machine 3: Automated Treasury Yield Engine & Dynamic Records State Machine.
 * ===========================================================================
 * Governs the real-time evaluation of Dynamic Record 1 (Liabilities) and
 * Dynamic Record 2 (Safe-to-Invest), maintains the parallel tripartite balance,
 * and executes autonomous USYC sweeps and deficit recalls inside policy envelopes.
 */

import { TreasurySentinelService, BalanceMutationEvent, SentinelEvaluationResult } from "../../services/treasurySentinelService.js";
import { DynamicRecordsService } from "../../records/dynamicRecordsService.js";
import { TreasurySentinelLlmAgent } from "../../agents/treasurySentinelLlmAgent.js";
import { TokenSwapService } from "../../services/tokenSwapService.js";
import { PredictiveRefunderService } from "../../services/predictiveRefunderService.js";
import { TreasuryAccountsRepo } from "../../database/repos/treasuryAccountsRepo.js";
import { AuthorizationGate } from "../../security/authorizationGate.js";
import { CentralTreasuryYieldVaultService } from "../../contracts/centralTreasuryYieldVaultService.js";
import { CentralTreasuryYieldVaultABI } from "../../contracts/artifacts.js";
import { ArcTransactionExecutor } from "../../foundation/wallets/arcTransactionExecutor.js";
import { LedgerWitnessService } from "../../services/ledgerWitnessService.js";
import { PolicyLoader } from "../../config/policyLoader.js";
import { StateMachineExecutionResult, StateMachineTransitionRecord } from "./types.js";

export type YieldRebalancingState =
  | "MUTATION_DETECTED"
  | "TOKEN_SWAP_CONVERTED"
  | "INTERNAL_FILTERED"
  | "DEBOUNCED"
  | "RECORD_2_RECALCULATED"
  | "SURPLUS_SWEEP_EXECUTED"
  | "DEFICIT_RECALL_EXECUTED"
  | "HYSTERESIS_SUPPRESSED"
  | "PROTECTED_ACCOUNT_IGNORED"
  | "FAILED";

export class YieldRebalancingStateMachine {
  private sentinelService: TreasurySentinelService;
  private dynamicRecords: DynamicRecordsService;
  private sentinelAgent: TreasurySentinelLlmAgent;
  private swapService: TokenSwapService;
  private predictiveRefunder: PredictiveRefunderService;
  private transitionLog: StateMachineTransitionRecord[] = [];

  constructor(
    sentinelService?: TreasurySentinelService,
    dynamicRecords?: DynamicRecordsService,
    sentinelAgent?: TreasurySentinelLlmAgent,
    swapService?: TokenSwapService,
    predictiveRefunder?: PredictiveRefunderService
  ) {
    this.sentinelService = sentinelService ?? new TreasurySentinelService();
    this.dynamicRecords = dynamicRecords ?? new DynamicRecordsService();
    this.sentinelAgent = sentinelAgent ?? new TreasurySentinelLlmAgent();
    this.swapService = swapService ?? new TokenSwapService();
    this.predictiveRefunder =
      predictiveRefunder ?? new PredictiveRefunderService({ dynamicRecords: this.dynamicRecords });
  }

  private logTransition(instanceId: string, from: string, to: string, trigger: string, details?: any) {
    this.transitionLog.push({
      machineName: "YIELD_REBALANCING_STATE_MACHINE",
      instanceId,
      fromState: from,
      toState: to,
      trigger,
      actorAgentId: 101,
      actorAgentName: "TreasurySentinelAgent",
      timestamp: new Date(),
      details,
    });
  }

  /**
   * Primary Entry Point: Invoked by Arc L1 event listener or post-settlement balance changes.
   */
  public async handleBalanceMutation(
    event: BalanceMutationEvent
  ): Promise<StateMachineExecutionResult<SentinelEvaluationResult>> {
    const instanceId = `YIELD-${event.accountId}-${Date.now()}`;
    this.logTransition(instanceId, "INITIAL", "MUTATION_DETECTED", "BALANCE_MUTATION_EVENT", {
      origin: event.origin,
      amountUsdc: event.amountUsdc,
    });

    try {
      // 0. Explicit Operator Recall: Execute directly via PredictiveRefunderService before internal-settlement loop filter
      const isExplicitOperatorRecall =
        (event.origin === "USYC_RECALL" ||
          event.origin === "OPERATOR_RECALL" ||
          event.origin === "MANUAL_RECALL") &&
        Boolean(event.forceImmediate) &&
        Math.abs(Number(event.amountUsdc || 0)) > 0;

      if (isExplicitOperatorRecall) {
        const recallAmountUsdc = Math.abs(Number(event.amountUsdc));
        return this.executeOperatorRecall({
          accountId: event.accountId,
          amountUsdc: recallAmountUsdc,
          reason: `Operator-initiated USYC recall of ${recallAmountUsdc.toFixed(6)} USDC for account ${event.accountId}.`,
          instanceId,
        });
      }

      // 1. Loop Protection: Filter internal settlements
      if (this.sentinelService.isInternalSettlement(event)) {
        this.logTransition(instanceId, "MUTATION_DETECTED", "INTERNAL_FILTERED", "INTERNAL_SETTLEMENT_SUPPRESSED", {
          origin: event.origin,
        });

        return {
          success: true,
          machineName: "YIELD_REBALANCING_STATE_MACHINE",
          instanceId,
          currentState: "INTERNAL_FILTERED",
          data: {
            accountId: event.accountId,
            liquidBalanceUsdc: event.currentLiquidBalanceUsdc,
            targetReserveUsdc: 0,
            safeToInvestUsdc: 0,
            action: "NONE",
            actionAmountUsdc: 0,
            branch: "FILTERED_INTERNAL",
            reason: `Filtered internal settlement event from origin '${event.origin}' to prevent feedback loop.`,
          },
          unbrokenChainLog: [...this.transitionLog],
        };
      }

      // 1.5 Non-USDC Token Auto-Conversion: Swap non-USDC token inflows into USDC before yield sweep
      const incomingToken = (event as any).incomingToken;
      if (incomingToken && incomingToken.toUpperCase() !== "USDC" && incomingToken.toUpperCase() !== "NATIVE") {
        const swapResult = await this.swapService.executeSwap({
          accountId: event.accountId,
          fromChain: (event as any).chain || "Ethereum",
          fromToken: incomingToken,
          toChain: "Arc",
          toToken: "USDC",
          amount: ((event as any).incomingAmount || event.amountUsdc).toString(),
          declaredReason: `Auto-conversion of incoming ${incomingToken} to USDC for treasury yield optimization`,
        });

        if (swapResult.success) {
          const convertedUsdc = parseFloat(swapResult.toAmount);
          event.amountUsdc = convertedUsdc;
          event.currentLiquidBalanceUsdc += convertedUsdc;

          this.logTransition(instanceId, "MUTATION_DETECTED", "TOKEN_SWAP_CONVERTED", "TOKEN_SWAPPED_TO_USDC", {
            swapId: swapResult.swapId,
            fromToken: incomingToken,
            toAmountUsdc: convertedUsdc,
            realizedRate: swapResult.realizedRate,
          });
        }
      }

      // 2. State: Debounced & Recalculate Dynamic Record 2
      this.logTransition(instanceId, "MUTATION_DETECTED", "DEBOUNCED", "DEBOUNCE_PASSED");
      const safeToInvestCalc = await this.dynamicRecords.calculateSafeToInvest(event.accountId);

      this.logTransition(instanceId, "DEBOUNCED", "RECORD_2_RECALCULATED", "SAFE_TO_INVEST_COMPUTED", {
        safeToInvestUsdc: safeToInvestCalc.safeToInvestUsdc,
        timeHorizonSeconds: safeToInvestCalc.timeHorizonSeconds,
        targetReserveUsdc: safeToInvestCalc.targetReserveUsdc,
      });

      // 3. State: Single Authoritative Vault Sweep / Recall Evaluation
      const evalResult = await this.sentinelService.onBalanceMutation(event);

      let finalState: YieldRebalancingState = "HYSTERESIS_SUPPRESSED";
      if (evalResult.action === "SWEEP") {
        finalState = "SURPLUS_SWEEP_EXECUTED";
      } else if (evalResult.action === "RECALL") {
        finalState = "DEFICIT_RECALL_EXECUTED";
      } else if (evalResult.branch === "PROTECTED_ACCOUNT") {
        finalState = "PROTECTED_ACCOUNT_IGNORED";
      }

      this.logTransition(instanceId, "RECORD_2_RECALCULATED", finalState, evalResult.action, {
        actionAmountUsdc: evalResult.actionAmountUsdc,
        clearanceCode: evalResult.clearanceCode,
        branch: evalResult.branch,
      });

      return {
        success: true,
        machineName: "YIELD_REBALANCING_STATE_MACHINE",
        instanceId,
        currentState: finalState,
        data: evalResult,
        unbrokenChainLog: [...this.transitionLog],
      };
    } catch (err: any) {
      this.logTransition(instanceId, "MUTATION_DETECTED", "FAILED", "ERROR", { error: err.message });
      return {
        success: false,
        machineName: "YIELD_REBALANCING_STATE_MACHINE",
        instanceId,
        currentState: "FAILED",
        error: err.message,
        unbrokenChainLog: [...this.transitionLog],
      };
    }
  }

  /**
   * Executes an explicit operator-initiated USYC recall via PredictiveRefunderService
   * without being suppressed by internal-settlement feedback-loop filtering.
   */
  public async executeOperatorRecall(params: {
    accountId: string;
    amountUsdc: number;
    reason?: string;
    clearanceCode?: string;
    sprsRequestId?: string;
    adminSignature?: string;
    instanceId?: string;
  }): Promise<StateMachineExecutionResult<SentinelEvaluationResult>> {
    const instanceId = params.instanceId || `YIELD-RECALL-${params.accountId}-${Date.now()}`;
    const recallAmountUsdc = Math.abs(Number(params.amountUsdc || 0));

    if (recallAmountUsdc <= 0) {
      this.logTransition(instanceId, "MUTATION_DETECTED", "FAILED", "INVALID_RECALL_AMOUNT", {
        amountUsdc: params.amountUsdc,
      });
      return {
        success: false,
        machineName: "YIELD_REBALANCING_STATE_MACHINE",
        instanceId,
        currentState: "FAILED",
        error: `Recall amount must be greater than 0 USDC. Received: ${params.amountUsdc}`,
        unbrokenChainLog: [...this.transitionLog],
      };
    }

    const shortfallRaw = BigInt(Math.round(recallAmountUsdc * 1_000_000));
    const recallRes = await this.predictiveRefunder.executePredictiveRecall({
      accountId: params.accountId,
      shortfallRaw,
      reason:
        params.reason ||
        `Operator-initiated USYC recall of ${recallAmountUsdc.toFixed(6)} USDC for account ${params.accountId}.`,
      clearanceCode: params.clearanceCode,
      sprsRequestId: params.sprsRequestId,
      adminSignature: params.adminSignature,
    });

    if (recallRes.status === "EXECUTED") {
      this.logTransition(instanceId, "MUTATION_DETECTED", "DEFICIT_RECALL_EXECUTED", "OPERATOR_RECALL_EXECUTED", {
        actionAmountUsdc: recallAmountUsdc,
        txHash: recallRes.txHash,
        clearanceCode: recallRes.clearanceCode,
        journalSequenceId: recallRes.journalSequenceId,
      });

      return {
        success: true,
        machineName: "YIELD_REBALANCING_STATE_MACHINE",
        instanceId,
        currentState: "DEFICIT_RECALL_EXECUTED",
        data: {
          accountId: params.accountId,
          liquidBalanceUsdc: parseFloat(recallRes.postBalance.liquidCashUsdc),
          targetReserveUsdc: 0,
          safeToInvestUsdc: 0,
          action: "RECALL",
          actionAmountUsdc: recallAmountUsdc,
          branch: "INSIDE_RULES",
          reason: recallRes.message,
          txHash: recallRes.txHash,
          encodedTx: recallRes.encodedTx,
          clearanceCode: recallRes.clearanceCode,
          witnessed: true,
        },
        unbrokenChainLog: [...this.transitionLog],
      };
    }

    const isSprs = recallRes.status === "ESCALATE_TO_SPRS";
    this.logTransition(instanceId, "MUTATION_DETECTED", "FAILED", recallRes.status, {
      reason: recallRes.message,
      sprsRequestId: recallRes.sprsRequestId,
    });

    return {
      success: false,
      machineName: "YIELD_REBALANCING_STATE_MACHINE",
      instanceId,
      currentState: "FAILED",
      error: recallRes.message,
      data: {
        accountId: params.accountId,
        liquidBalanceUsdc: parseFloat(recallRes.postBalance.liquidCashUsdc),
        targetReserveUsdc: 0,
        safeToInvestUsdc: 0,
        action: isSprs ? "SPRS_REQUIRED" : "NONE",
        actionAmountUsdc: recallAmountUsdc,
        branch: "OUTSIDE_RULES",
        reason: recallRes.message,
      },
      unbrokenChainLog: [...this.transitionLog],
    };
  }

  /**
   * Executes an explicit operator-initiated USYC sweep for a specific USDC amount,
   * strictly enforcing that the requested amount does not exceed the account's Safe-to-Invest cap.
   */
  public async executeOperatorSweep(params: {
    accountId: string;
    amountUsdc: number;
    reason?: string;
    instanceId?: string;
  }): Promise<StateMachineExecutionResult<SentinelEvaluationResult>> {
    const instanceId = params.instanceId || `YIELD-SWEEP-${params.accountId}-${Date.now()}`;
    const amountUsdc = Number(params.amountUsdc);

    this.logTransition(instanceId, "INITIAL", "MUTATION_DETECTED", "OPERATOR_SWEEP_REQUESTED", {
      accountId: params.accountId,
      amountUsdc: params.amountUsdc,
    });

    if (!Number.isFinite(amountUsdc) || amountUsdc <= 0) {
      const errMsg = `Sweep amount must be a finite number greater than 0 USDC. Received: ${params.amountUsdc}`;
      this.logTransition(instanceId, "MUTATION_DETECTED", "FAILED", "INVALID_SWEEP_AMOUNT", {
        amountUsdc: params.amountUsdc,
      });
      return {
        success: false,
        machineName: "YIELD_REBALANCING_STATE_MACHINE",
        instanceId,
        currentState: "FAILED",
        error: errMsg,
        unbrokenChainLog: [...this.transitionLog],
      };
    }

    try {
      const safeToInvestCalc = await this.dynamicRecords.calculateSafeToInvest(params.accountId);
      const safeToInvestUsdc = parseFloat(safeToInvestCalc.safeToInvestUsdc);
      const targetReserveUsdc = parseFloat(safeToInvestCalc.targetReserveUsdc);
      const liquidBalanceUsdc = parseFloat(safeToInvestCalc.tripartiteBalance.liquidCashUsdc);
      const amountRaw = BigInt(Math.round(amountUsdc * 1_000_000));

      this.logTransition(instanceId, "MUTATION_DETECTED", "RECORD_2_RECALCULATED", "SAFE_TO_INVEST_COMPUTED", {
        safeToInvestUsdc: safeToInvestCalc.safeToInvestUsdc,
        targetReserveUsdc: safeToInvestCalc.targetReserveUsdc,
      });

      if (amountRaw > safeToInvestCalc.safeToInvestRaw) {
        const errMsg = `Requested sweep (${amountUsdc.toFixed(6)} USDC) exceeds Safe-to-Invest cap (${safeToInvestCalc.safeToInvestUsdc} USDC) for account ${params.accountId}.`;
        this.logTransition(instanceId, "RECORD_2_RECALCULATED", "FAILED", "EXCEEDS_SAFE_TO_INVEST_CAP", {
          requestedUsdc: amountUsdc,
          safeToInvestUsdc,
        });
        return {
          success: false,
          machineName: "YIELD_REBALANCING_STATE_MACHINE",
          instanceId,
          currentState: "FAILED",
          error: errMsg,
          data: {
            accountId: params.accountId,
            liquidBalanceUsdc,
            targetReserveUsdc,
            safeToInvestUsdc,
            action: "NONE",
            actionAmountUsdc: 0,
            branch: "OUTSIDE_RULES",
            reason: errMsg,
          },
          unbrokenChainLog: [...this.transitionLog],
        };
      }

      const accountRecord = await TreasuryAccountsRepo.getAccountById(params.accountId);
      if (!accountRecord) {
        const errMsg = `Account '${params.accountId}' not found in treasury registry.`;
        this.logTransition(instanceId, "RECORD_2_RECALCULATED", "FAILED", "ACCOUNT_NOT_FOUND", {
          accountId: params.accountId,
        });
        return {
          success: false,
          machineName: "YIELD_REBALANCING_STATE_MACHINE",
          instanceId,
          currentState: "FAILED",
          error: errMsg,
          unbrokenChainLog: [...this.transitionLog],
        };
      }

      const declaredReason =
        params.reason ||
        `Operator-initiated USYC sweep of ${amountUsdc.toFixed(6)} USDC for account ${params.accountId} within Safe-to-Invest cap (${safeToInvestCalc.safeToInvestUsdc} USDC).`;

      const authResult = await AuthorizationGate.requestAuthorization({
        actionType: "AUTONOMOUS_SWEEP",
        accountId: params.accountId,
        amountUsdc: amountUsdc.toFixed(6),
        declaredReason,
      });

      if (!authResult.isAuthorized) {
        const isSprs = Boolean(authResult.sprsRequestId);
        this.logTransition(instanceId, "RECORD_2_RECALCULATED", "FAILED", isSprs ? "SPRS_REQUIRED" : "UNAUTHORIZED", {
          reason: authResult.reason,
          sprsRequestId: authResult.sprsRequestId,
        });
        return {
          success: false,
          machineName: "YIELD_REBALANCING_STATE_MACHINE",
          instanceId,
          currentState: "FAILED",
          error: authResult.reason || "Operator sweep requires authorization.",
          data: {
            accountId: params.accountId,
            liquidBalanceUsdc,
            targetReserveUsdc,
            safeToInvestUsdc,
            action: isSprs ? "SPRS_REQUIRED" : "NONE",
            actionAmountUsdc: amountUsdc,
            branch: "OUTSIDE_RULES",
            reason: authResult.reason || "Operator sweep requires authorization.",
          },
          unbrokenChainLog: [...this.transitionLog],
        };
      }

      let vaultAddr: `0x${string}` = "0x5555555555555555555555555555555555555555";
      try {
        const { profile } = PolicyLoader.getActiveProfile();
        if (profile.investment_rules?.target_vault) {
          vaultAddr = profile.investment_rules.target_vault as `0x${string}`;
        }
      } catch {}

      const vaultService = new CentralTreasuryYieldVaultService(vaultAddr);
      const execution = await new ArcTransactionExecutor().execute({
        targetContract: vaultService.getAddress(),
        abi: CentralTreasuryYieldVaultABI,
        functionName: "sweepFromAccount",
        args: [
          CentralTreasuryYieldVaultService.formatAccountId(params.accountId),
          accountRecord.wallet_address,
          amountRaw,
        ],
        idempotencyKey: `operator-sweep:${params.accountId}:${amountRaw}:${Date.now()}`,
      });

      const witnessService = new LedgerWitnessService();
      const docRef = `OPERATOR_SWEEP_${params.accountId}_${Date.now()}`;

      await witnessService.witnessTransaction({
        accountId: params.accountId,
        actionType: "AUTONOMOUS_SWEEP",
        amountUsdc,
        documentRef: docRef,
        txHash: execution.txHash,
        counterpartyAddress: vaultService.getAddress(),
        isAutonomous: false,
        reason: `Confirmed operator Arc sweep to USYC Yield Vault (Clearance: ${authResult.clearanceCode})`,
      });

      const newLiquidRaw = safeToInvestCalc.tripartiteBalance.liquidCashRaw - amountRaw;
      const newInvestedRaw = safeToInvestCalc.tripartiteBalance.investedYieldRaw + amountRaw;
      const newLiquidUsdc = parseFloat(this.dynamicRecords.formatRawToUsdc(newLiquidRaw));

      await witnessService.recordAccountAuditLog({
        accountId: params.accountId,
        actionType: "AUTONOMOUS_SWEEP",
        amountUsdc,
        isAutonomous: false,
        txHash: execution.txHash,
        reason: `Operator-initiated surplus sweep of $${amountUsdc.toFixed(6)} USDC to USYC Yield Vault (Clearance: ${authResult.clearanceCode})`,
        preStateSnapshot: {
          liquidCashUsdc: safeToInvestCalc.tripartiteBalance.liquidCashUsdc,
          investedYieldUsdc: safeToInvestCalc.tripartiteBalance.investedYieldUsdc,
        },
        postStateSnapshot: {
          liquidCashUsdc: this.dynamicRecords.formatRawToUsdc(newLiquidRaw),
          investedYieldUsdc: this.dynamicRecords.formatRawToUsdc(newInvestedRaw),
          sweptUsdc: amountUsdc,
          targetReserveUsdc,
          clearanceCode: authResult.clearanceCode,
        },
      });

      await this.dynamicRecords.calculateSafeToInvest(
        params.accountId,
        safeToInvestCalc.timeHorizonSeconds,
        undefined,
        newLiquidRaw,
        newInvestedRaw
      );

      const encodedTx = vaultService.encodeSweepFromAccount(
        params.accountId,
        accountRecord.wallet_address,
        amountRaw
      );

      this.logTransition(instanceId, "RECORD_2_RECALCULATED", "SURPLUS_SWEEP_EXECUTED", "OPERATOR_SWEEP_EXECUTED", {
        actionAmountUsdc: amountUsdc,
        txHash: execution.txHash,
        clearanceCode: authResult.clearanceCode,
      });

      return {
        success: true,
        machineName: "YIELD_REBALANCING_STATE_MACHINE",
        instanceId,
        currentState: "SURPLUS_SWEEP_EXECUTED",
        data: {
          accountId: params.accountId,
          liquidBalanceUsdc: newLiquidUsdc,
          targetReserveUsdc,
          safeToInvestUsdc: Math.max(0, Number((safeToInvestUsdc - amountUsdc).toFixed(6))),
          action: "SWEEP",
          actionAmountUsdc: amountUsdc,
          branch: "INSIDE_RULES",
          reason: `Operator sweep of $${amountUsdc.toFixed(6)} USDC to USYC Yield Vault executed. Clearance: ${authResult.clearanceCode}`,
          txHash: execution.txHash,
          encodedTx,
          clearanceCode: authResult.clearanceCode,
          witnessed: true,
        },
        unbrokenChainLog: [...this.transitionLog],
      };
    } catch (err: any) {
      this.logTransition(instanceId, "MUTATION_DETECTED", "FAILED", "ERROR", { error: err?.message });
      return {
        success: false,
        machineName: "YIELD_REBALANCING_STATE_MACHINE",
        instanceId,
        currentState: "FAILED",
        error: err?.message || "Operator sweep failed.",
        unbrokenChainLog: [...this.transitionLog],
      };
    }
  }

  /**
   * Recalculates Safe-to-Invest explicitly when liabilities are added or edited.
   */
  public async recalculateForAccount(accountId: string): Promise<StateMachineExecutionResult<any>> {
    const tripartite = await this.dynamicRecords.getTripartiteBalance(accountId);
    return this.handleBalanceMutation({
      accountId,
      amountUsdc: 0,
      currentLiquidBalanceUsdc: parseFloat(tripartite.liquidCashUsdc),
      origin: "LIABILITY_RECALCULATION",
      forceImmediate: true,
    });
  }
}
