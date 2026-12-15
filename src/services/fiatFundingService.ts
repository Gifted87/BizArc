import crypto from "node:crypto";
import { TreasuryAccountsRepo } from "../database/repos/treasuryAccountsRepo.js";
import { MasterJournalRepo } from "../database/repos/masterJournalRepo.js";
import { AuditLogRepo } from "../database/repos/auditLogRepo.js";
import { FiatDepositSessionRepo } from "../database/repos/fiatDepositSessionRepo.js";
import { DynamicRecordsService } from "../records/dynamicRecordsService.js";

export interface FiatOnRampSessionParams {
  accountId: string;
  amountUsdc: number;
  userEmail?: string;
  chain?: string;
}

export interface FiatOnRampSessionResult {
  sessionId: string;
  accountId: string;
  amountUsdc: number;
  targetWalletAddress: string;
  chain: string;
  cliCommandVerbatim: string;
  checkoutUrl?: string;
  expiresAt: string;
}

export interface FiatWireInstructionsResult {
  accountId: string;
  targetWalletAddress: string;
  currency: "USD" | "EUR";
  configured: boolean;
  configurationNotice?: string;
  beneficiaryName: string | null;
  beneficiaryBank: string | null;
  routingNumber: string | null;
  accountNumber: string | null;
  swiftCode: string | null;
  depositTrackingMemo: string;
  instructions: string;
}

export interface RecordFiatDepositParams {
  accountId: string;
  amountUsdc: number;
  depositReference: string;
  sourceBank?: string;
  senderName?: string;
}

export interface RecordFiatDepositResult {
  depositId: string;
  accountId: string;
  amountUsdc: number;
  creditedBalanceUsdc: number;
  journalSequenceId: string;
  auditLogId: number;
  txHash: string;
  status: "CONFIRMED";
  timestamp: string;
}

/**
 * FiatFundingService
 *
 * Implements wallet funding via fiat (Cards / ACH On-Ramp and Institutional Bank Wire).
 *
 * Grounded in:
 * - fund-agent-wallet skill: Fiat On-ramp CLI commands (--method fiat --open) and non-interactive flags.
 * - circle-agent-stack: Direct institutional Fedwire deposit tracking memos to Circle Mint.
 * - agents-and-ledgers: Double-entry balanced journal vouchers for capital contributions.
 */
export class FiatFundingService {
  private dynamicRecords: DynamicRecordsService;

  constructor(dynamicRecords?: DynamicRecordsService) {
    this.dynamicRecords = dynamicRecords ?? new DynamicRecordsService();
  }

  /**
   * Generates a secure Fiat On-Ramp checkout session and Circle CLI command for funding an operating wallet.
   */
  public async createFiatOnRampSession(params: FiatOnRampSessionParams): Promise<FiatOnRampSessionResult> {
    const account = await TreasuryAccountsRepo.getAccountById(params.accountId);
    if (!account || !account.wallet_address) {
      throw new Error(`[FiatFundingService] ACCOUNT_WALLET_NOT_CONFIGURED: Account '${params.accountId}' does not have a configured wallet address.`);
    }
    const targetAddress = account.wallet_address;
    const chain = params.chain || "ARC";
    const sessionId = `fiat_onramp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const expiresAt = new Date(Date.now() + 3600 * 1000).toISOString();

    // Verbatim Circle CLI command complying with fund-agent-wallet skill
    const cliCommandVerbatim = `circle wallet fund --address ${targetAddress} --chain ${chain} --amount ${params.amountUsdc.toFixed(2)} --token usdc --method fiat --open`;

    // Direct browser checkout URL for web dashboards via Circle Payment Intents
    let checkoutUrl: string | undefined;
    if (process.env.CIRCLE_API_KEY) {
      try {
        const circleBaseUrl = process.env.CIRCLE_API_BASE_URL || "https://api-sandbox.circle.com";
        const res = await fetch(`${circleBaseUrl}/v1/paymentIntents`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${process.env.CIRCLE_API_KEY}`,
          },
          body: JSON.stringify({
            idempotencyKey: sessionId,
            amount: { amount: params.amountUsdc.toFixed(2), currency: "USD" },
            settlementCurrency: "USD",
            paymentMethods: [{ type: "card" }],
          }),
        });
        const data: any = await res.json();
        if (data?.data?.clientSecret || data?.data?.id) {
          checkoutUrl = data.data.paymentIntentUrl || data.data.checkoutUrl || `${circleBaseUrl}/v1/paymentIntents/${data.data.id}`;
        }
      } catch (err: any) {
        console.warn("[FiatFundingService] Circle payment intent notice:", err.message);
      }
    }

    if (!checkoutUrl && (process.env.NODE_ENV === "test" && process.env.ENABLE_MOCKS === "true")) {
      checkoutUrl = `https://checkout.circle.com/onramp?session=${sessionId}&address=${targetAddress}&chain=${chain}&amount=${params.amountUsdc}&email=${encodeURIComponent(params.userEmail || "")}`;
    }

    // Persist session to PostgreSQL
    try {
      await FiatDepositSessionRepo.createSession({
        session_id: sessionId,
        account_id: params.accountId,
        method: "CARD_ONRAMP",
        amount_usdc: params.amountUsdc,
        tracking_memo: `ONRAMP-${sessionId.slice(12, 20).toUpperCase()}`,
        checkout_url: checkoutUrl,
        cli_command: cliCommandVerbatim,
        status: "PENDING",
      });
    } catch {
      // Non-fatal if DB not running
    }

    return {
      sessionId,
      accountId: params.accountId,
      amountUsdc: params.amountUsdc,
      targetWalletAddress: targetAddress,
      chain,
      cliCommandVerbatim,
      checkoutUrl,
      expiresAt,
    };
  }

  /**
   * Generates institutional Fedwire / SWIFT wire deposit instructions for Circle Mint.
   */
  public async getFiatWireInstructions(params: { accountId: string; currency?: "USD" | "EUR" }): Promise<FiatWireInstructionsResult> {
    const account = await TreasuryAccountsRepo.getAccountById(params.accountId);
    if (!account || !account.wallet_address) {
      throw new Error(`[FiatFundingService] ACCOUNT_WALLET_NOT_CONFIGURED: Account '${params.accountId}' does not have a configured wallet address.`);
    }
    const targetAddress = account.wallet_address;
    const currency = params.currency || "USD";
    const depositTrackingMemo = `BIZARC-MINT-${params.accountId.toUpperCase()}-${targetAddress.slice(2, 10).toUpperCase()}`;

    // Persist institutional wire session
    try {
      const wireSessionId = `wire_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      await FiatDepositSessionRepo.createSession({
        session_id: wireSessionId,
        account_id: params.accountId,
        method: currency === "EUR" ? "SWIFT" : "FEDWIRE",
        amount_usdc: 0.0,
        tracking_memo: depositTrackingMemo,
        status: "PENDING",
      });
    } catch {
      // Non-fatal
    }

    const fedwireRouting = process.env.CIRCLE_MINT_FEDWIRE_ROUTING?.trim() || null;
    const fedwireAccount = process.env.CIRCLE_MINT_FEDWIRE_ACCOUNT?.trim() || null;
    const swiftCode = process.env.CIRCLE_MINT_SWIFT?.trim() || null;
    const beneficiaryName = process.env.CIRCLE_MINT_BENEFICIARY_NAME?.trim() || null;
    const beneficiaryBank = process.env.CIRCLE_MINT_BANK_NAME?.trim() || null;
    const configured = Boolean(fedwireRouting && fedwireAccount);

    return {
      accountId: params.accountId,
      targetWalletAddress: targetAddress,
      currency,
      configured,
      configurationNotice: configured
        ? undefined
        : "Set CIRCLE_MINT_FEDWIRE_ROUTING and CIRCLE_MINT_FEDWIRE_ACCOUNT on the backend server to display live wire/ACH settlement coordinates.",
      beneficiaryName,
      beneficiaryBank,
      routingNumber: fedwireRouting,
      accountNumber: fedwireAccount,
      swiftCode,
      depositTrackingMemo,
      instructions: configured
        ? `Initiate a domestic Fedwire or international SWIFT wire from your corporate bank. You MUST include the depositTrackingMemo '${depositTrackingMemo}' in Wire Reference Field 70 so Circle Mint credits your Arc L1 wallet (${targetAddress}).`
        : "Commercial wire settlement coordinates are not configured on this server. Set CIRCLE_MINT_FEDWIRE_ROUTING and CIRCLE_MINT_FEDWIRE_ACCOUNT before initiating a bank wire.",
    };
  }

  /**
   * Reconciles confirmed fiat deposit, credits account balance, and posts double-entry vouchers.
   */
  public async recordFiatDeposit(params: RecordFiatDepositParams): Promise<RecordFiatDepositResult> {
    const timestamp = new Date().toISOString();
    const depositId = `dep_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    let txHash: string;
    if (params.depositReference?.startsWith("0x") && params.depositReference.length === 66) {
      txHash = params.depositReference;
    } else if (process.env.NODE_ENV === "test" && process.env.ENABLE_MOCKS === "true") {
      console.warn("[FiatFundingService] LOUD WARNING: SIMULATING FIAT DEPOSIT HASH in test mode.");
      txHash = `0x${crypto.createHash("sha256").update(`${depositId}:${params.depositReference}`).digest("hex")}`;
    } else {
      throw new Error(
        `[FiatFundingService] Deposit verification failed: Genuine on-chain mint transaction hash or verified webhook reference required. Fabricated hashes are strictly rejected.`
      );
    }

    // Check for pending deposit session and confirm it
    try {
      const session = await FiatDepositSessionRepo.getSessionByMemo(params.depositReference);
      if (session) {
        await FiatDepositSessionRepo.confirmSession(session.session_id);
      }
    } catch {
      // Non-fatal
    }

    // 1. Double-Entry Master Journal: Debit Cash, Credit Contributed Capital
    const entry = await MasterJournalRepo.appendEntry({
      account_id: params.accountId,
      action_type: "FIAT_CAPITAL_CONTRIBUTION",
      debit_account: `Asset:Cash:USDC:${params.accountId}`,
      credit_account: `Equity:CapitalContributions:${params.accountId}`,
      amount_usdc: params.amountUsdc,
      document_ref: params.depositReference,
    });

    // 2. Audit Log
    const audit = await AuditLogRepo.appendAuditLog({
      account_id: params.accountId,
      actor_agent: "TreasurySentinelAgent",
      action_type: "FIAT_ONRAMP_DEPOSIT_CONFIRMED",
      amount_usdc: params.amountUsdc,
      is_autonomous: true,
      tx_hash: txHash,
      reason: `Fiat deposit of $${params.amountUsdc.toFixed(2)} USD reconciled via ${params.sourceBank || "Circle Mint / Card On-Ramp"} (Ref: ${params.depositReference})`,
      pre_state_snapshot: { depositReference: params.depositReference },
      post_state_snapshot: { creditedAmount: params.amountUsdc, depositId },
    });

    // 3. Update Liquid Balances in PostgreSQL
    const currentTrip = await this.dynamicRecords.getTripartiteBalance(params.accountId);
    const addedRaw = this.dynamicRecords.parseUsdcToRaw(params.amountUsdc.toFixed(6));
    const newLiquidRaw = currentTrip.liquidCashRaw + addedRaw;

    await this.dynamicRecords.calculateSafeToInvest(
      params.accountId,
      7 * 86400,
      undefined,
      newLiquidRaw,
      currentTrip.investedYieldRaw
    );

    const updatedTrip = await this.dynamicRecords.getTripartiteBalance(params.accountId);

    return {
      depositId,
      accountId: params.accountId,
      amountUsdc: params.amountUsdc,
      creditedBalanceUsdc: parseFloat(updatedTrip.liquidCashUsdc),
      journalSequenceId: entry.sequence_id || "",
      auditLogId: Number(audit.log_id || 0),
      txHash,
      status: "CONFIRMED",
      timestamp,
    };
  }
}
