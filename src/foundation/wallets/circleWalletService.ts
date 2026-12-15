import * as circleWalletsPkg from "@circle-fin/developer-controlled-wallets";
const { initiateDeveloperControlledWalletsClient } = (circleWalletsPkg as any).default ?? circleWalletsPkg;
import { WalletExecutionRequest, WalletExecutionResult } from "./types.js";

export interface CircleWalletConfig {
  apiKey?: string;
  entitySecret?: string;
  walletSetId?: string;
}

export class CircleWalletService {
  private client: ReturnType<typeof initiateDeveloperControlledWalletsClient> | null = null;
  private walletSetId?: string;

  constructor(config?: CircleWalletConfig) {
    const apiKey = config?.apiKey ?? process.env.CIRCLE_API_KEY;
    const entitySecret = config?.entitySecret ?? process.env.CIRCLE_ENTITY_SECRET;
    this.walletSetId = config?.walletSetId ?? process.env.CIRCLE_WALLET_SET_ID;

    if (apiKey && entitySecret) {
      try {
        this.client = initiateDeveloperControlledWalletsClient({
          apiKey,
          entitySecret,
        });
      } catch (err) {
        console.warn("[CircleWalletService] Could not initialize Circle SDK client:", err);
      }
    }
  }

  public isConfigured(): boolean {
    return this.client !== null;
  }

  /**
   * Provisions a real Circle Developer-Controlled Wallet on Arc (or specified blockchain).
   * Auto-creates a wallet set if CIRCLE_WALLET_SET_ID is not yet populated.
   */
  public async createWallet(params?: {
    name?: string;
    refId?: string;
    blockchain?: string;
  }): Promise<{
    walletId: string;
    address: `0x${string}`;
    blockchain: string;
    walletSetId: string;
  }> {
    if (!this.client) {
      throw new Error(
        "CIRCLE_NOT_CONFIGURED: Configure CIRCLE_API_KEY and CIRCLE_ENTITY_SECRET to auto-provision Circle Programmable Wallets."
      );
    }

    let targetWalletSetId = this.walletSetId;
    if (!targetWalletSetId) {
      const wsRes = await this.client.createWalletSet({
        name: params?.name ? `${params.name} Wallet Set` : "BizArc Treasury Wallet Set",
      });
      targetWalletSetId = wsRes.data?.walletSet?.id;
      if (!targetWalletSetId) {
        throw new Error("CIRCLE_WALLET_SET_FAILED: Circle API did not return a walletSet ID.");
      }
      this.walletSetId = targetWalletSetId;
    }

    const blockchain = params?.blockchain || process.env.CIRCLE_BLOCKCHAIN || "ARC-TESTNET";
    const walletRes = await this.client.createWallets({
      blockchains: [blockchain as any],
      count: 1,
      walletSetId: targetWalletSetId,
      ...(params?.name || params?.refId
        ? {
            metadata: [
              {
                name: params.name,
                refId: params.refId,
              },
            ],
          }
        : {}),
    });

    const created = walletRes.data?.wallets?.[0];
    if (!created?.id || !created?.address) {
      throw new Error("CIRCLE_WALLET_CREATION_FAILED: Circle API did not return a created wallet address.");
    }

    return {
      walletId: created.id,
      address: created.address as `0x${string}`,
      blockchain: created.blockchain || blockchain,
      walletSetId: created.walletSetId || targetWalletSetId,
    };
  }

  /**
   * Retrieves or queries developer controlled wallets from Circle.
   */
  public async listWallets(params?: { address?: string }) {
    if (!this.client) {
      throw new Error("Circle SDK client is not configured with CIRCLE_API_KEY and CIRCLE_ENTITY_SECRET.");
    }
    const response = await this.client.listWallets({
      walletSetId: this.walletSetId,
      address: params?.address,
    });
    return response.data?.wallets ?? [];
  }

  /**
   * Triggers a contract execution transaction via Circle Developer Controlled Wallets.
   */
  public async executeContractTransaction(params: {
    walletId: string;
    contractAddress: string;
    abiFunctionSignature: string;
    abiParameters: unknown[];
    idempotencyKey: string;
    feeLevel?: "LOW" | "MEDIUM" | "HIGH";
  }): Promise<{ transactionId: string; state: string }> {
    if (!this.client) {
      throw new Error("Circle SDK client is not configured.");
    }

    const response = await this.client.createContractExecutionTransaction({
      walletId: params.walletId,
      contractAddress: params.contractAddress,
      abiFunctionSignature: params.abiFunctionSignature,
      abiParameters: params.abiParameters,
      idempotencyKey: params.idempotencyKey,
      fee: {
        type: "level",
        config: {
          feeLevel: params.feeLevel ?? "MEDIUM",
        },
      },
    });

    const tx = response.data;
    return {
      transactionId: tx?.id ?? "",
      state: tx?.state ?? "INITIATED",
    };
  }

  /**
   * Retrieves transaction status from Circle Developer Controlled Wallets.
   */
  public async getTransaction(id: string): Promise<any> {
    if (!this.client) {
      throw new Error("Circle SDK client is not configured.");
    }
    const response = await (this.client as any).getTransaction({ id });
    return response.data?.transaction ?? response.data;
  }
}
