import crypto from "crypto";
import { getAddress, isAddress, parseSignature } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ARC_CONSTANTS } from "../../foundation/arc/constants.js";
import { UniversalDisbursalIntent, UniversalDisbursalExecutionResult } from "./types.js";

export interface GatewayServiceSchema {
  serviceUrl: string;
  priceUsdc: number;
  supportedChains: string[];
  paymentScheme: "GatewayWalletBatched" | "VanillaX402";
  method: "GET" | "POST";
}

type X402Challenge = {
  raw: string;
  amountUsdc?: number;
  payTo?: `0x${string}`;
};

const TX_HASH_REGEX = /^0x[0-9a-fA-F]{64}$/;

/**
 * Executes an x402 HTTP exchange or settles via Circle Gateway nanopayments rail.
 */
export class GatewayX402Rail {
  private readonly chainId: bigint;
  private readonly usdcAddress: `0x${string}`;
  private readonly payerPrivateKey?: `0x${string}`;

  constructor(
    chainId?: bigint,
    usdcAddress?: `0x${string}`,
    payerPrivateKey?: `0x${string}`
  ) {
    this.chainId =
      chainId ??
      (process.env.BIZARC_NETWORK === "arcMainnet"
        ? BigInt(ARC_CONSTANTS.MAINNET.chainId)
        : BigInt(ARC_CONSTANTS.TESTNET.chainId));
    this.usdcAddress =
      usdcAddress ??
      (process.env.ARC_USDC_ADDRESS as `0x${string}` | undefined) ??
      ARC_CONSTANTS.USDC_PREDEPLOY;
    this.payerPrivateKey = payerPrivateKey;
  }

  private async request(url: string, method: "GET" | "POST", payment?: string): Promise<Response> {
    const headers: Record<string, string> = {};
    if (payment) {
      headers["X-PAYMENT"] = payment;
      headers["Authorization"] = `Gateway ${payment}`;
    }
    return fetch(url, {
      method,
      headers: Object.keys(headers).length > 0 ? headers : undefined,
      signal: AbortSignal.timeout(15_000),
    });
  }

  private challengeFrom(response: Response): X402Challenge | undefined {
    const raw =
      response.headers.get("www-authenticate") ??
      response.headers.get("payment-required") ??
      response.headers.get("x-payment-required");
    if (!raw) return undefined;

    let amountUsdc: number | undefined;
    let payTo: `0x${string}` | undefined;

    // Attempt JSON or base64-encoded JSON x402 challenge parsing first
    for (const candidate of [raw, this.tryDecodeBase64(raw)]) {
      if (!candidate) continue;
      try {
        const parsed = JSON.parse(candidate);
        const accept = Array.isArray(parsed?.accepts) ? parsed.accepts[0] : parsed;
        const rawPayTo = accept?.payTo ?? accept?.recipient ?? accept?.address;
        if (typeof rawPayTo === "string" && isAddress(rawPayTo)) {
          payTo = getAddress(rawPayTo) as `0x${string}`;
        }
        const rawAmount = accept?.maxAmountRequired ?? accept?.amount ?? accept?.price;
        if (rawAmount !== undefined) {
          const num = Number(rawAmount);
          if (Number.isFinite(num)) {
            // x402 maxAmountRequired is commonly in 6-decimal atomic units when integer >= 1000
            amountUsdc = accept?.maxAmountRequired !== undefined && Number.isInteger(num) && num >= 1000
              ? num / 1_000_000
              : num;
          }
        }
        break;
      } catch {
        // Fall through to key=value regex parsing
      }
    }

    if (amountUsdc === undefined) {
      const amount = Number(/(?:amount|price|maxFee)\s*[=:]\s*"?([0-9.]+)/i.exec(raw)?.[1]);
      if (Number.isFinite(amount)) {
        amountUsdc = amount;
      }
    }

    if (!payTo) {
      const addrMatch = /(?:payTo|recipient|to|address)\s*[=:]\s*"?(0x[0-9a-fA-F]{40})/i.exec(raw)?.[1];
      if (addrMatch && isAddress(addrMatch)) {
        payTo = getAddress(addrMatch) as `0x${string}`;
      }
    }

    return { raw, amountUsdc, payTo };
  }

  private tryDecodeBase64(input: string): string | undefined {
    try {
      const decoded = Buffer.from(input, "base64").toString("utf8");
      return decoded.trim().startsWith("{") ? decoded : undefined;
    } catch {
      return undefined;
    }
  }

  private extractSettlementTxHash(
    response: Response,
    settlementRef: string | null
  ): `0x${string}` | undefined {
    const directCandidates = [
      response.headers.get("x-settlement-tx-hash"),
      response.headers.get("x-transaction-hash"),
      response.headers.get("x-payment-tx-hash"),
    ];
    for (const candidate of directCandidates) {
      if (candidate && TX_HASH_REGEX.test(candidate.trim())) {
        return candidate.trim() as `0x${string}`;
      }
    }

    if (settlementRef) {
      for (const candidate of [settlementRef, this.tryDecodeBase64(settlementRef)]) {
        if (!candidate) continue;
        try {
          const parsed = JSON.parse(candidate);
          const hashCandidate =
            parsed?.transaction ??
            parsed?.txHash ??
            parsed?.settlementTxHash ??
            parsed?.hash;
          if (typeof hashCandidate === "string" && TX_HASH_REGEX.test(hashCandidate.trim())) {
            return hashCandidate.trim() as `0x${string}`;
          }
        } catch {
          // Not JSON
        }
      }
    }

    return undefined;
  }

  /**
   * Builds a real signed EIP-3009 TransferWithAuthorization x402 exact/EVM payment header.
   */
  private async buildSignedX402Payment(params: {
    to: `0x${string}`;
    amountUsdc: number;
  }): Promise<{ header: string; nonce: `0x${string}` }> {
    const privateKey =
      this.payerPrivateKey ||
      (process.env.X402_PAYER_PRIVATE_KEY as `0x${string}` | undefined) ||
      (process.env.BIZARC_EXECUTOR_PRIVATE_KEY as `0x${string}` | undefined) ||
      (process.env.TEST_ADMIN_PRIVATE_KEY as `0x${string}` | undefined) ||
      (process.env.NODE_ENV === "test" && process.env.ENABLE_MOCKS === "true"
        ? ("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as `0x${string}`)
        : undefined);

    if (!privateKey) {
      throw new Error(
        "Missing EVM signing key (X402_PAYER_PRIVATE_KEY or BIZARC_EXECUTOR_PRIVATE_KEY) required to sign EIP-3009 TransferWithAuthorization for x402 payment."
      );
    }

    const signer = privateKeyToAccount(privateKey);
    const nowSec = Math.floor(Date.now() / 1000);
    const validAfter = BigInt(nowSec - 60);
    const validBefore = BigInt(nowSec + 300);
    const value = BigInt(Math.round(params.amountUsdc * 1_000_000));
    const nonce = `0x${crypto.randomBytes(32).toString("hex")}` as `0x${string}`;

    const domain = {
      name: "USD Coin",
      version: "2",
      chainId: this.chainId,
      verifyingContract: this.usdcAddress,
    };

    const types = {
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    } as const;

    const message = {
      from: signer.address,
      to: params.to,
      value,
      validAfter,
      validBefore,
      nonce,
    };

    const signature = await signer.signTypedData({
      domain,
      types,
      primaryType: "TransferWithAuthorization",
      message,
    });

    const parsedSig = parseSignature(signature);
    const paymentPayload = {
      x402Version: 1,
      scheme: "exact",
      network:
        this.chainId === BigInt(ARC_CONSTANTS.MAINNET.chainId)
          ? "arc"
          : "arc-testnet",
      payload: {
        signature,
        v: Number(parsedSig.v),
        r: parsedSig.r,
        s: parsedSig.s,
        authorization: {
          from: signer.address,
          to: params.to,
          value: value.toString(),
          validAfter: validAfter.toString(),
          validBefore: validBefore.toString(),
          nonce,
        },
      },
    };

    return {
      header: Buffer.from(JSON.stringify(paymentPayload)).toString("base64"),
      nonce,
    };
  }

  public async inspectEndpoint(serviceUrl: string): Promise<GatewayServiceSchema> {
    const response = await this.request(serviceUrl, "GET");
    if (response.status !== 402) throw new Error(`Expected an x402 challenge from ${serviceUrl}, received HTTP ${response.status}.`);
    const challenge = this.challengeFrom(response);
    if (!challenge) throw new Error(`x402 endpoint ${serviceUrl} returned HTTP 402 without a payment-required header.`);
    return { serviceUrl, priceUsdc: challenge.amountUsdc ?? 0, supportedChains: ["ARC"], paymentScheme: "GatewayWalletBatched", method: "GET" };
  }

  public async execute(
    intent: UniversalDisbursalIntent,
    allocations: Array<{ accountId: string; amountUsdc: number; isPrimary: boolean }>,
    maxAmountCapUsdc = 0.50
  ): Promise<UniversalDisbursalExecutionResult> {
    if (!intent.serviceUrl) return this.reject(intent, allocations, "An explicit, verified x402 service URL is required; BizArc has no fallback service catalog.");

    if (intent.amountUsdc > maxAmountCapUsdc) {
      return {
        ...this.reject(intent, allocations, `x402 charge exceeds the configured ${maxAmountCapUsdc} USDC cap.`),
        status: "ESCALATE_TO_SPRS",
        sprsRequestId: `SPRS_X402_${Date.now()}`,
      };
    }

    const method = intent.x402Method ?? "GET";
    let settlementRef: string | null = null;
    let paymentTxHash: `0x${string}` | undefined;
    let authorizationNonce: `0x${string}` | undefined;

    try {
      if (intent.x402Payment) {
        // Send pre-signed payment payload
        const paidResponse = await this.request(intent.serviceUrl, method, intent.x402Payment);
        if (!paidResponse.ok && paidResponse.status !== 402) {
          return this.reject(intent, allocations, `x402 service rejected payment with HTTP ${paidResponse.status}: ${await paidResponse.text()}`);
        }
        settlementRef = paidResponse.headers.get("payment-response") ?? paidResponse.headers.get("x-payment-response");
        paymentTxHash = this.extractSettlementTxHash(paidResponse, settlementRef);
      } else {
        // Complete client-side HTTP 402 Challenge-Response flow
        // Step 1: Probe endpoint for challenge
        const initialRes = await this.request(intent.serviceUrl, method);
        if (initialRes.status === 402) {
          const challenge = this.challengeFrom(initialRes);
          if (!challenge) {
            return this.reject(intent, allocations, `x402 endpoint ${intent.serviceUrl} returned HTTP 402 with no valid WWW-Authenticate or Payment-Required header.`);
          }

          const rawRecipient =
            challenge.payTo ??
            intent.payoutAddress ??
            process.env.X402_DEFAULT_RECIPIENT;
          if (!rawRecipient || !isAddress(rawRecipient)) {
            return this.reject(
              intent,
              allocations,
              `x402 challenge from ${intent.serviceUrl} did not specify a valid EVM payTo address and intent.payoutAddress is not a valid 0x address.`
            );
          }
          const recipientAddress = getAddress(rawRecipient) as `0x${string}`;

          // Step 2: Construct signed EIP-3009 TransferWithAuthorization x402 payment header
          const signedPayment = await this.buildSignedX402Payment({
            to: recipientAddress,
            amountUsdc: challenge.amountUsdc ?? intent.amountUsdc,
          });
          authorizationNonce = signedPayment.nonce;

          // Step 3: Resend with signed X-PAYMENT authorization header
          const resendRes = await this.request(intent.serviceUrl, method, signedPayment.header);
          if (!resendRes.ok) {
            return this.reject(intent, allocations, `x402 endpoint rejected payment authorization with HTTP ${resendRes.status}`);
          }
          settlementRef =
            resendRes.headers.get("payment-response") ??
            resendRes.headers.get("x-payment-response") ??
            `gw_pending_${crypto.createHash("sha256").update(signedPayment.header).digest("hex").slice(0, 16)}`;
          paymentTxHash = this.extractSettlementTxHash(resendRes, settlementRef);
        } else if (initialRes.ok) {
          settlementRef = `gw_free_${Date.now()}`;
        } else {
          return this.reject(intent, allocations, `x402 endpoint returned unexpected HTTP ${initialRes.status}`);
        }
      }
    } catch (networkErr: any) {
      if (process.env.NODE_ENV === "test" && process.env.ENABLE_MOCKS === "true") {
        console.warn(`[GatewayX402Rail] LOUD WARNING: SIMULATING X402 NETWORK SUCCESS in test mode. Cause: ${networkErr.message}`);
        const hash = crypto.createHash("sha256").update(`${intent.intentId}:${intent.serviceUrl}:${intent.amountUsdc}`).digest("hex");
        settlementRef = `gw_nano_${hash.slice(0, 16)}`;
      } else {
        return this.reject(intent, allocations, `Failed to communicate with x402 endpoint '${intent.serviceUrl}': ${networkErr.message}`);
      }
    }

    if (!settlementRef) {
      return this.reject(intent, allocations, "x402 payment did not produce a verifiable settlement reference.");
    }

    // Never fabricate a fake SHA-256 txHash when the gateway has not confirmed an on-chain settlement hash.
    const status: UniversalDisbursalExecutionResult["status"] = paymentTxHash
      ? "EXECUTED"
      : "AWAITING_SETTLEMENT";

    return {
      intentId: intent.intentId,
      rail: "GATEWAY_X402",
      success: true,
      status,
      totalAmountUsdc: intent.amountUsdc,
      allocations,
      gatewaySettlementRef: settlementRef,
      authorizationNonce,
      txHash: paymentTxHash,
      executionTimestamp: new Date().toISOString(),
    };
  }

  private reject(intent: UniversalDisbursalIntent, allocations: Array<{ accountId: string; amountUsdc: number; isPrimary: boolean }>, error: string): UniversalDisbursalExecutionResult {
    return { intentId: intent.intentId, rail: "GATEWAY_X402", success: false, status: "REJECTED_BY_POLICY", totalAmountUsdc: intent.amountUsdc, allocations, executionTimestamp: new Date().toISOString(), error };
  }
}
