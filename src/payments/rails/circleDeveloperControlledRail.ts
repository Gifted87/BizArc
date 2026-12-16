import { createHash } from "node:crypto";
import { TreasuryAccountsRepo } from "../../database/repos/treasuryAccountsRepo.js";
import { CircleWalletService } from "../../foundation/wallets/circleWalletService.js";
import { ARC_CONSTANTS } from "../../foundation/arc/constants.js";
import { UniversalDisbursalIntent, UniversalDisbursalExecutionResult } from "./types.js";

function keyFor(value: string): string {
  const hex = createHash("sha256").update(value).digest("hex").slice(0, 32).split("");
  hex[12] = "5";
  hex[16] = ((parseInt(hex[16], 16) & 3) | 8).toString(16);
  const raw = hex.join("");
  return `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20)}`;
}

export class CircleDeveloperControlledRail {
  private readonly circle = new CircleWalletService();

  async execute(
    intent: UniversalDisbursalIntent,
    allocations: Array<{ accountId: string; amountUsdc: number; isPrimary: boolean }>
  ): Promise<UniversalDisbursalExecutionResult> {
    const resultBase = {
      intentId: intent.intentId,
      rail: "CIRCLE_DEVELOPER_CONTROLLED" as const,
      totalAmountUsdc: intent.amountUsdc,
      allocations,
      executionTimestamp: new Date().toISOString(),
    };
    if (!this.circle.isConfigured()) throw new Error("CIRCLE_NOT_CONFIGURED: Circle payouts require server CIRCLE_API_KEY and CIRCLE_ENTITY_SECRET.");
    if (!intent.payoutAddress || !/^0x[a-fA-F0-9]{40}$/.test(intent.payoutAddress)) {
      return { ...resultBase, success: false, status: "REJECTED_BY_POLICY", error: "A verified vendor Arc wallet address is required for Circle USDC payout." };
    }
    if (intent.beneficiaryBank || intent.serviceUrl || intent.x402Payment) {
      return { ...resultBase, success: false, status: "REJECTED_BY_POLICY", error: "Only Circle Developer-Controlled Wallets can execute outgoing payments. Bank and x402 details are inflow or unsupported payout methods." };
    }

    const companyId = intent.companyId;
    const getAccount = (id: string) => companyId
      ? TreasuryAccountsRepo.getAccountByIdAndCompany(id, companyId)
      : TreasuryAccountsRepo.getAccountById(id);
    const primary = await getAccount(intent.primaryAccountId);
    if (!primary?.circle_wallet_id) {
      return { ...resultBase, success: false, status: "REJECTED_BY_POLICY", error: `CIRCLE_WALLET_NOT_CONFIGURED: Treasury account ${intent.primaryAccountId} has no Circle Developer-Controlled Wallet.` };
    }
    const blockchain = Number(primary.chain_id) === ARC_CONSTANTS.MAINNET.chainId ? "ARC" : "ARC-TESTNET";

    // Fund the paying account from waterfall accounts first. Each movement is a real Circle wallet transfer.
    for (const allocation of allocations.filter((entry) => !entry.isPrimary && entry.amountUsdc > 0)) {
      const source = await getAccount(allocation.accountId);
      if (!source?.circle_wallet_id) {
        return { ...resultBase, success: false, status: "REJECTED_BY_POLICY", error: `CIRCLE_WALLET_NOT_CONFIGURED: Waterfall account ${allocation.accountId} has no Circle wallet.` };
      }
      const transfer = await this.circle.createTransferTransaction({
        walletAddress: source.wallet_address,
        blockchain,
        destinationAddress: primary.wallet_address,
        tokenAddress: ARC_CONSTANTS.USDC_PREDEPLOY,
        amount: allocation.amountUsdc.toFixed(6),
        idempotencyKey: keyFor(`${intent.intentId}:waterfall:${allocation.accountId}:${allocation.amountUsdc.toFixed(6)}`),
      });
      await this.circle.waitForTransaction(transfer.transactionId);
    }

    const payout = await this.circle.createTransferTransaction({
      walletAddress: primary.wallet_address,
      blockchain,
      destinationAddress: intent.payoutAddress,
      tokenAddress: ARC_CONSTANTS.USDC_PREDEPLOY,
      amount: intent.amountUsdc.toFixed(6),
      idempotencyKey: keyFor(`${intent.intentId}:vendor:${primary.account_id}:${intent.payoutAddress.toLowerCase()}:${intent.amountUsdc.toFixed(6)}`),
    });
    const settled = await this.circle.waitForTransaction(payout.transactionId);
    return {
      ...resultBase,
      success: true,
      status: "EXECUTED",
      txHash: settled.txHash,
      idempotencyKey: keyFor(`${intent.intentId}:vendor:${primary.account_id}:${intent.payoutAddress.toLowerCase()}:${intent.amountUsdc.toFixed(6)}`),
    };
  }
}
