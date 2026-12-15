import { PublicClient, parseAbiItem, Log } from "viem";
import { ARC_CONSTANTS } from "../arc/constants.js";
import { ArcClientManager } from "../arc/client.js";
import { DebounceEngine, BalanceMutationEvent } from "./debounceEngine.js";
import { TreasuryAccountsRepo } from "../../database/repos/treasuryAccountsRepo.js";

export class ArcEventListener {
  private client: PublicClient;
  private debounceEngine: DebounceEngine;
  private unwatchList: Array<() => void> = [];
  private accountAddressToIdMap: Map<string, string> = new Map();
  private isListening = false;

  constructor(debounceEngine?: DebounceEngine, client?: PublicClient) {
    this.client = client ?? ArcClientManager.getPublicClient();
    this.debounceEngine = debounceEngine ?? new DebounceEngine(5000);
  }

  public getDebounceEngine(): DebounceEngine {
    return this.debounceEngine;
  }

  public isActive(): boolean {
    return this.isListening;
  }

  /**
   * Queries TreasuryAccountsRepo (or accepts an optional accounts list), rebuilds the watched
   * address-to-accountId map, and registers all internal wallet addresses on the DebounceEngine.
   */
  public async refreshAccounts(
    accountsOverride?: Array<{ account_id: string; wallet_address?: string | null }>
  ): Promise<{ accountCount: number; watchedAddresses: string[] }> {
    const accounts = accountsOverride ?? (await TreasuryAccountsRepo.getAllAccounts());
    const nextMap = new Map<string, string>();
    const watchedAddresses: string[] = [];

    for (const acc of accounts) {
      if (acc.wallet_address) {
        const normalized = acc.wallet_address.toLowerCase();
        nextMap.set(normalized, acc.account_id);
        watchedAddresses.push(normalized);
        this.debounceEngine.registerInternalAddress(normalized);
      }
    }

    this.accountAddressToIdMap = nextMap;
    return {
      accountCount: accounts.length,
      watchedAddresses,
    };
  }

  /**
   * Starts listening to USDC ERC-20 transfers and System Emitter events on Arc L1.
   */
  public async startListening(
    onMutation: (accountId: string, events: BalanceMutationEvent[]) => Promise<void> | void,
    accountAddressToIdMap: Map<string, string>
  ): Promise<void> {
    this.accountAddressToIdMap = new Map();
    for (const [addr, accId] of accountAddressToIdMap.entries()) {
      const normalized = addr.toLowerCase();
      this.accountAddressToIdMap.set(normalized, accId);
      this.debounceEngine.registerInternalAddress(normalized);
    }

    if (this.isListening) return;
    this.isListening = true;

    const transferEvent = parseAbiItem(
      "event Transfer(address indexed from, address indexed to, uint256 value)"
    );

    // 1. Watch USDC Predeploy Transfer Events
    const unwatchUsdc = (this.client as any).watchEvent({
      address: ARC_CONSTANTS.USDC_PREDEPLOY,
      event: transferEvent as any,
      onLogs: (logs: Log[]) => {
        this.processLogs(logs, this.accountAddressToIdMap, onMutation);
      },
      onError: (err: unknown) => {
        console.error("[ArcEventListener] USDC watch error:", err);
      },
    });
    this.unwatchList.push(unwatchUsdc);

    // 2. Watch System Emitter Predeploy Transfer Events (for native transfers)
    const unwatchEmitter = (this.client as any).watchEvent({
      address: ARC_CONSTANTS.SYSTEM_EMITTER,
      event: transferEvent as any,
      onLogs: (logs: Log[]) => {
        this.processLogs(logs, this.accountAddressToIdMap, onMutation);
      },
      onError: (err: unknown) => {
        console.error("[ArcEventListener] System Emitter watch error:", err);
      },
    });
    this.unwatchList.push(unwatchEmitter);
  }

  private processLogs(
    logs: Log[],
    accountMap: Map<string, string>,
    onMutation: (accountId: string, events: BalanceMutationEvent[]) => Promise<void> | void
  ): void {
    for (const log of logs) {
      const args = (log as any).args as {
        from?: `0x${string}`;
        to?: `0x${string}`;
        value?: bigint;
      };

      if (!args || !args.from || !args.to || args.value === undefined) continue;

      const fromAddr = args.from.toLowerCase();
      const toAddr = args.to.toLowerCase();

      // Determine which internal account was affected (sender or receiver)
      const affectedAccountId = accountMap.get(fromAddr) ?? accountMap.get(toAddr);
      if (!affectedAccountId) {
        continue; // Unrelated transfer
      }

      this.debounceEngine.ingestEvent(
        {
          accountId: affectedAccountId,
          from: args.from,
          to: args.to,
          amount: args.value,
          txHash: log.transactionHash ?? "0x0",
          blockNumber: log.blockNumber ?? 0n,
        },
        onMutation,
        (internalEvent) => {
          console.log(
            `[ArcEventListener] Filtered INTERNAL_SETTLEMENT event on '${internalEvent.accountId}': ${internalEvent.amount} USDC (tx: ${internalEvent.txHash})`
          );
        }
      );
    }
  }

  public stop(): void {
    for (const unwatch of this.unwatchList) {
      try {
        unwatch();
      } catch {
        // clean up silently
      }
    }
    this.unwatchList = [];
    this.debounceEngine.flushAll();
    this.isListening = false;
  }
}
