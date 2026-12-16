import crypto from "node:crypto";
import {
  createWalletClient,
  defineChain,
  getAddress,
  http,
  keccak256,
  parseAbi,
  parseUnits,
  toBytes,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { DomainRouter, RouteContext } from "./types.js";
import { GovernanceRepo } from "../../database/repos/governanceRepo.js";
import { AuditLogRepo } from "../../database/repos/auditLogRepo.js";
import { TreasuryAccountsRepo } from "../../database/repos/treasuryAccountsRepo.js";
import { PolicyLoader } from "../../config/policyLoader.js";
import { ARC_CONSTANTS } from "../../foundation/arc/constants.js";

const BLOCKED_ROLES = new Set(["VIEWER", "AUDITOR", "AUDITOR_VIEWER", ""]);
const ADMIN_ONLY_ROLES = new Set(["OWNER", "ADMIN", "MASTER_ADMIN"]);
const EVM_ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;
const PRIVATE_KEY_REGEX = /^0x[a-fA-F0-9]{64}$/;
const BYTES32_REGEX = /^0x[a-fA-F0-9]{64}$/;
const DEFAULT_ADMIN_ROLE_HASH: Hex =
  "0x0000000000000000000000000000000000000000000000000000000000000000";

const ARC_TESTNET_CHAIN_ID = 5042002;
const ARC_TESTNET_NETWORK = "Arc Network Testnet";
const ARC_TESTNET_EXPLORER_URL = "https://explorer.testnet.arc.io";
const DEFAULT_ARC_RPC_URL = "https://rpc.testnet.arc.io";

const DISBURSAL_VAULT_ABI = parseAbi([
  "function updateCaps(uint256 _perTxCap, uint256 _dailyCap, uint256 _threshold) external",
  "function setAdminApprover(address _newAdmin) external",
  "function refundExcess(address recipient, uint256 amount) external",
  "function grantRole(bytes32 role, address account) external",
  "function revokeRole(bytes32 role, address account) external",
  "function setVendorApproval(address vendor, bool approved) external",
]);

export type ContractExecutionMode = "ONCHAIN" | "GOVERNANCE_POLICY_LOCK";

interface WhitelistEntry {
  address: string;
  label?: string;
  addedBy: string;
  addedAt: string;
}

interface ContractsCaps {
  dailyCapUsdc: number;
  perTxCapUsdc: number;
  monthlyCapUsdc: number;
  eip712ApprovalThresholdUsdc: number;
  updatedAt: string | null;
  updatedBy: string | null;
}

interface ContractRoleAssignment {
  role: string;
  account: string;
  grantedBy: string;
  grantedAt: string;
}

interface VendorApprovalEntry {
  vendorKey: string;
  vendorAddress: string | null;
  vendorId: string | null;
  approved: boolean;
  maxAmountUsdc: number | null;
  notes: string | null;
  updatedBy: string;
  updatedAt: string;
}

interface RefundExcessRecord {
  refundId: string;
  recipient: string;
  amountUsdc: number;
  reason: string;
  requestedBy: string;
  requestedAt: string;
  executionMode: ContractExecutionMode;
  txHash: string | null;
}

interface ContractsAdminState {
  vaultPaused: boolean;
  pausedReason: string | null;
  pausedAt: string | null;
  whitelist: WhitelistEntry[];
  caps: ContractsCaps;
  adminApprover: string | null;
  roles: ContractRoleAssignment[];
  vendorApprovals: VendorApprovalEntry[];
  refundHistory: RefundExcessRecord[];
}

const DEFAULT_CAPS: ContractsCaps = {
  dailyCapUsdc: 25000,
  perTxCapUsdc: 5000,
  monthlyCapUsdc: 250000,
  eip712ApprovalThresholdUsdc: 5000,
  updatedAt: null,
  updatedBy: null,
};

function getContractsStateKey(tenantId: string): string {
  return `contracts:${tenantId}`;
}

function getDisbursalVaultAddress(): `0x${string}` | null {
  const raw = (
    process.env.DISBURSAL_VAULT_ADDRESS ||
    process.env.BIZARC_DISBURSAL_VAULT_ADDRESS ||
    ""
  ).trim();
  if (!raw || !EVM_ADDRESS_REGEX.test(raw)) return null;
  return getAddress(raw);
}

function getSignerPrivateKey(): Hex | null {
  const raw = (
    process.env.DISBURSAL_VAULT_SIGNER_KEY ||
    process.env.ARC_PRIVATE_KEY ||
    process.env.PRIVATE_KEY ||
    ""
  ).trim();
  if (!raw) return null;
  const prefixed = raw.startsWith("0x") ? raw : `0x${raw}`;
  if (!PRIVATE_KEY_REGEX.test(prefixed)) return null;
  return prefixed as Hex;
}

function resolveRoleHash(role: string): Hex {
  const trimmed = role.trim();
  if (BYTES32_REGEX.test(trimmed)) {
    return trimmed as Hex;
  }
  const upper = trimmed.toUpperCase();
  if (upper === "DEFAULT_ADMIN_ROLE") {
    return DEFAULT_ADMIN_ROLE_HASH;
  }
  return keccak256(toBytes(upper));
}

async function tryOnchainDisbursalVaultWrite(params: {
  functionName:
    | "updateCaps"
    | "setAdminApprover"
    | "refundExcess"
    | "grantRole"
    | "revokeRole"
    | "setVendorApproval";
  args: readonly unknown[];
}): Promise<{
  executionMode: ContractExecutionMode;
  txHash: string | null;
  onchainNote?: string;
}> {
  const vaultAddress = getDisbursalVaultAddress();
  const signerKey = getSignerPrivateKey();
  const rpcUrl = (process.env.ARC_RPC_URL || DEFAULT_ARC_RPC_URL).trim();

  if (!vaultAddress || !signerKey || !rpcUrl) {
    return {
      executionMode: "GOVERNANCE_POLICY_LOCK",
      txHash: null,
    };
  }

  try {
    const chainId = Number(process.env.ARC_CHAIN_ID || ARC_TESTNET_CHAIN_ID);
    const arcChain = defineChain({
      id: Number.isFinite(chainId) ? chainId : ARC_TESTNET_CHAIN_ID,
      name: ARC_TESTNET_NETWORK,
      nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
      rpcUrls: {
        default: { http: [rpcUrl] },
      },
    });
    const account = privateKeyToAccount(signerKey);
    const walletClient = createWalletClient({
      account,
      chain: arcChain,
      transport: http(rpcUrl, { timeout: 8000 }),
    });

    const txHash = await walletClient.writeContract({
      address: vaultAddress,
      abi: DISBURSAL_VAULT_ABI,
      functionName: params.functionName,
      args: params.args as any,
      account,
      chain: arcChain,
    });

    return {
      executionMode: "ONCHAIN",
      txHash,
    };
  } catch (err: any) {
    return {
      executionMode: "GOVERNANCE_POLICY_LOCK",
      txHash: null,
      onchainNote: err?.shortMessage || err?.message || "On-chain write unavailable; enforced via governance policy lock.",
    };
  }
}

function enforceAdminRbac(ctx: RouteContext, actionDescription: string): boolean {
  const role = (ctx.auth.role || "").toUpperCase();
  if (BLOCKED_ROLES.has(role) || !ADMIN_ONLY_ROLES.has(role)) {
    ctx.sendJson(403, {
      success: false,
      error: "FORBIDDEN",
      message: `OWNER or ADMIN role is required to ${actionDescription}.`,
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
    "ADMIN"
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

async function loadContractsState(tenantId: string): Promise<ContractsAdminState> {
  const stored = await GovernanceRepo.getDynamicPolicy(getContractsStateKey(tenantId));
  const profile = stored?.profile as Partial<ContractsAdminState> | undefined;
  const rawCaps = profile?.caps;
  return {
    vaultPaused: Boolean(profile?.vaultPaused ?? false),
    pausedReason: typeof profile?.pausedReason === "string" ? profile.pausedReason : null,
    pausedAt: typeof profile?.pausedAt === "string" ? profile.pausedAt : null,
    whitelist: Array.isArray(profile?.whitelist) ? profile.whitelist : [],
    caps: {
      dailyCapUsdc: Number.isFinite(Number(rawCaps?.dailyCapUsdc))
        ? Number(rawCaps?.dailyCapUsdc)
        : DEFAULT_CAPS.dailyCapUsdc,
      perTxCapUsdc: Number.isFinite(Number(rawCaps?.perTxCapUsdc))
        ? Number(rawCaps?.perTxCapUsdc)
        : DEFAULT_CAPS.perTxCapUsdc,
      monthlyCapUsdc: Number.isFinite(Number(rawCaps?.monthlyCapUsdc))
        ? Number(rawCaps?.monthlyCapUsdc)
        : DEFAULT_CAPS.monthlyCapUsdc,
      eip712ApprovalThresholdUsdc: Number.isFinite(Number(rawCaps?.eip712ApprovalThresholdUsdc))
        ? Number(rawCaps?.eip712ApprovalThresholdUsdc)
        : DEFAULT_CAPS.eip712ApprovalThresholdUsdc,
      updatedAt: typeof rawCaps?.updatedAt === "string" ? rawCaps.updatedAt : null,
      updatedBy: typeof rawCaps?.updatedBy === "string" ? rawCaps.updatedBy : null,
    },
    adminApprover: typeof profile?.adminApprover === "string" ? profile.adminApprover : null,
    roles: Array.isArray(profile?.roles) ? profile.roles : [],
    vendorApprovals: Array.isArray(profile?.vendorApprovals) ? profile.vendorApprovals : [],
    refundHistory: Array.isArray(profile?.refundHistory) ? profile.refundHistory : [],
  };
}

async function saveContractsState(
  tenantId: string,
  state: ContractsAdminState
): Promise<void> {
  await GovernanceRepo.setDynamicPolicy(
    "CONTRACTS_STATE",
    state,
    getContractsStateKey(tenantId)
  );
}

async function safeAppendAuditLog(
  tenantId: string,
  entry: {
    action_type: string;
    reason: string;
    actor_agent: string;
    pre_state_snapshot: Record<string, any>;
    post_state_snapshot: Record<string, any>;
    counterparty_address?: string | null;
    amount_usdc?: number;
    tx_hash?: string | null;
  }
): Promise<void> {
  try {
    const accounts = await TreasuryAccountsRepo.getAccountsByCompany(tenantId);
    const accountId =
      accounts.find((a) => a.is_active)?.account_id ||
      accounts[0]?.account_id ||
      "SYSTEM_CONTRACTS";
    await AuditLogRepo.appendAuditLog({
      account_id: accountId,
      company_id: tenantId,
      action_type: entry.action_type,
      amount_usdc: entry.amount_usdc ?? 0,
      is_autonomous: false,
      tx_hash: entry.tx_hash || null,
      counterparty_address: entry.counterparty_address || null,
      reason: entry.reason,
      pre_state_snapshot: entry.pre_state_snapshot,
      post_state_snapshot: entry.post_state_snapshot,
      actor_agent: entry.actor_agent,
    });
  } catch {
    // Non-blocking audit write if tenant has no seeded treasury account row
  }
}

async function probeArcRpcBlockNumber(rpcUrl: string): Promise<{
  rpcConnected: boolean;
  latestBlock: number | null;
}> {
  try {
    const res = await fetch(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "eth_blockNumber",
        params: [],
      }),
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) {
      return { rpcConnected: false, latestBlock: null };
    }
    const json = (await res.json()) as { result?: string };
    if (typeof json.result === "string" && json.result.startsWith("0x")) {
      return {
        rpcConnected: true,
        latestBlock: Number.parseInt(json.result, 16),
      };
    }
    return { rpcConnected: false, latestBlock: null };
  } catch {
    return { rpcConnected: false, latestBlock: null };
  }
}

export const contractsRoutes: DomainRouter = async (
  ctx: RouteContext
): Promise<boolean> => {
  const { pathname, method } = ctx;
  const tenantId =
    ctx.tenantId ||
    ctx.auth.tenant?.tenant_id ||
    ctx.auth.session?.companyId ||
    "default_org";

  // 1. GET /api/contracts/status
  if (pathname === "/api/contracts/status" && method === "GET") {
    try {
      const rpcUrl = process.env.ARC_RPC_URL || DEFAULT_ARC_RPC_URL;
      const [vaultOverride, contractsState, rpcProbe] = await Promise.all([
        GovernanceRepo.getVaultOverride(tenantId),
        loadContractsState(tenantId),
        probeArcRpcBlockNumber(rpcUrl),
      ]);

      let policyTargetVault: string | null = null;
      try {
        const dynamicPolicy = await GovernanceRepo.getDynamicPolicy(tenantId);
        const activePolicy =
          dynamicPolicy?.profile || PolicyLoader.getActiveProfile().profile;
        policyTargetVault = activePolicy?.investment_rules?.target_vault || null;
      } catch {
        policyTargetVault = null;
      }

      const usdcPredeploy = ARC_CONSTANTS.USDC_PREDEPLOY;
      const disbursalVault = getDisbursalVaultAddress();
      const yieldVault =
        vaultOverride.active_vault_override ||
        process.env.YIELD_VAULT_ADDRESS ||
        process.env.USYC_VAULT_ADDRESS ||
        policyTargetVault ||
        null;
      const mockUsycVault = process.env.MOCK_USYC_ADDRESS || null;

      const contracts = [
        {
          id: "usdc_predeploy",
          name: "Arc Native USDC Predeploy",
          role: "SETTLEMENT_TOKEN",
          address: usdcPredeploy,
          configured: true,
          status: "ACTIVE",
          explorerUrl: `${ARC_TESTNET_EXPLORER_URL}/address/${usdcPredeploy}`,
        },
        {
          id: "disbursal_vault",
          name: "BizArc Disbursal Vault",
          role: "DISBURSAL_VAULT",
          address: disbursalVault,
          configured: Boolean(disbursalVault),
          status: !disbursalVault
            ? "UNCONFIGURED"
            : contractsState.vaultPaused
              ? "PAUSED"
              : "ACTIVE",
          explorerUrl: disbursalVault
            ? `${ARC_TESTNET_EXPLORER_URL}/address/${disbursalVault}`
            : null,
        },
        {
          id: "yield_vault",
          name: "USYC Institutional Yield Vault",
          role: "YIELD_VAULT",
          address: yieldVault,
          configured: Boolean(yieldVault),
          status: !yieldVault
            ? "UNCONFIGURED"
            : contractsState.vaultPaused
              ? "PAUSED"
              : "ACTIVE",
          explorerUrl: yieldVault
            ? `${ARC_TESTNET_EXPLORER_URL}/address/${yieldVault}`
            : null,
        },
        {
          id: "mock_usyc_vault",
          name: "Mock USYC Testnet Vault",
          role: "TESTNET_MOCK_VAULT",
          address: mockUsycVault,
          configured: Boolean(mockUsycVault),
          status: mockUsycVault ? "ACTIVE" : "UNCONFIGURED",
          explorerUrl: mockUsycVault
            ? `${ARC_TESTNET_EXPLORER_URL}/address/${mockUsycVault}`
            : null,
        },
      ];

      ctx.sendJson(200, {
        success: true,
        data: {
          chainId: ARC_TESTNET_CHAIN_ID,
          network: ARC_TESTNET_NETWORK,
          rpcUrl,
          explorerUrl: ARC_TESTNET_EXPLORER_URL,
          rpcConnected: rpcProbe.rpcConnected,
          latestBlock: rpcProbe.latestBlock,
          onchainExecutionConfigured: Boolean(disbursalVault && getSignerPrivateKey()),
          addresses: {
            usdcPredeploy,
            disbursalVault,
            yieldVault,
            mockUsycVault,
          },
          contracts,
          vaultPaused: contractsState.vaultPaused,
          pausedReason: contractsState.pausedReason,
          pausedAt: contractsState.pausedAt,
          whitelist: contractsState.whitelist,
          caps: contractsState.caps,
          adminApprover: contractsState.adminApprover,
          roles: contractsState.roles,
          vendorApprovals: contractsState.vendorApprovals,
          refundHistory: contractsState.refundHistory,
        },
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "CONTRACTS_STATUS_FAILED",
        message: err?.message || "Failed to retrieve contract status.",
      });
    }
    return true;
  }

  // 1b. GET /api/contracts/disbursal-vault
  if (pathname === "/api/contracts/disbursal-vault" && method === "GET") {
    try {
      const disbursalVault = getDisbursalVaultAddress();
      const contractsState = await loadContractsState(tenantId);
      ctx.sendJson(200, {
        success: true,
        data: {
          address: disbursalVault,
          configured: Boolean(disbursalVault),
          onchainExecutionConfigured: Boolean(disbursalVault && getSignerPrivateKey()),
          status: !disbursalVault
            ? "UNCONFIGURED"
            : contractsState.vaultPaused
              ? "PAUSED"
              : "ACTIVE",
          vaultPaused: contractsState.vaultPaused,
          pausedReason: contractsState.pausedReason,
          pausedAt: contractsState.pausedAt,
          caps: contractsState.caps,
          adminApprover: contractsState.adminApprover,
          roles: contractsState.roles,
          vendorApprovals: contractsState.vendorApprovals,
          refundHistory: contractsState.refundHistory,
          whitelist: contractsState.whitelist,
        },
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "DISBURSAL_VAULT_STATUS_FAILED",
        message: err?.message || "Failed to retrieve DisbursalVault status.",
      });
    }
    return true;
  }

  // 2. POST /api/contracts/vault/pause
  if (pathname === "/api/contracts/vault/pause" && method === "POST") {
    if (!enforceAdminRbac(ctx, "pause treasury vault contracts")) return true;

    const body = await safeParseBody<{
      reason?: string;
      vaultAddress?: string;
    }>(ctx);
    if (!body) return true;

    try {
      const prevState = await loadContractsState(tenantId);
      const pausedAt = new Date().toISOString();
      const pausedReason =
        typeof body.reason === "string" && body.reason.trim().length > 0
          ? body.reason.trim()
          : "Emergency pause initiated by administrator";
      const updatedBy = getActorLabel(ctx);
      const executionMode: ContractExecutionMode = "GOVERNANCE_POLICY_LOCK";

      const nextState: ContractsAdminState = {
        ...prevState,
        vaultPaused: true,
        pausedReason,
        pausedAt,
      };

      await saveContractsState(tenantId, nextState);

      await safeAppendAuditLog(tenantId, {
        action_type: "VAULT_PAUSED",
        reason: pausedReason,
        actor_agent: updatedBy,
        counterparty_address: body.vaultAddress || null,
        pre_state_snapshot: prevState,
        post_state_snapshot: { ...nextState, executionMode },
      });

      ctx.sendJson(200, {
        success: true,
        data: {
          vaultPaused: true,
          pausedReason,
          pausedAt,
          updatedBy,
          executionMode,
        },
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "VAULT_PAUSE_FAILED",
        message: err?.message || "Failed to pause vault.",
      });
    }
    return true;
  }

  // 3. POST /api/contracts/vault/unpause
  if (pathname === "/api/contracts/vault/unpause" && method === "POST") {
    if (!enforceAdminRbac(ctx, "unpause treasury vault contracts")) return true;

    const body = await safeParseBody<{
      reason?: string;
      vaultAddress?: string;
    }>(ctx);
    if (!body) return true;

    try {
      const prevState = await loadContractsState(tenantId);
      const unpausedAt = new Date().toISOString();
      const updatedBy = getActorLabel(ctx);
      const reason =
        typeof body.reason === "string" && body.reason.trim().length > 0
          ? body.reason.trim()
          : "Vault operations resumed by administrator";
      const executionMode: ContractExecutionMode = "GOVERNANCE_POLICY_LOCK";

      const nextState: ContractsAdminState = {
        ...prevState,
        vaultPaused: false,
        pausedReason: null,
        pausedAt: null,
      };

      await saveContractsState(tenantId, nextState);

      await safeAppendAuditLog(tenantId, {
        action_type: "VAULT_UNPAUSED",
        reason,
        actor_agent: updatedBy,
        counterparty_address: body.vaultAddress || null,
        pre_state_snapshot: prevState,
        post_state_snapshot: { ...nextState, executionMode },
      });

      ctx.sendJson(200, {
        success: true,
        data: {
          vaultPaused: false,
          unpausedAt,
          updatedBy,
          executionMode,
        },
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "VAULT_UNPAUSE_FAILED",
        message: err?.message || "Failed to unpause vault.",
      });
    }
    return true;
  }

  // 4. POST /api/contracts/vault/whitelist
  if (pathname === "/api/contracts/vault/whitelist" && method === "POST") {
    if (!enforceAdminRbac(ctx, "modify vault whitelist")) return true;

    const body = await safeParseBody<{
      action?: string;
      address?: string;
      label?: string;
    }>(ctx);
    if (!body) return true;

    try {
      const action = typeof body.action === "string" ? body.action.toUpperCase() : "";
      const address = typeof body.address === "string" ? body.address.trim() : "";

      if (action !== "ADD" && action !== "REMOVE") {
        ctx.sendJson(400, {
          success: false,
          error: "INVALID_WHITELIST_ACTION",
          message: "action must be 'ADD' or 'REMOVE'.",
        });
        return true;
      }

      if (!address || !EVM_ADDRESS_REGEX.test(address)) {
        ctx.sendJson(400, {
          success: false,
          error: "INVALID_ADDRESS",
          message: "address must be a valid 0x 40-hex-character EVM address.",
        });
        return true;
      }

      const checksummedAddress = getAddress(address);
      const prevState = await loadContractsState(tenantId);
      const normalizedTarget = checksummedAddress.toLowerCase();
      const actor = getActorLabel(ctx);
      let nextWhitelist = [...prevState.whitelist];

      if (action === "ADD") {
        const existingIdx = nextWhitelist.findIndex(
          (entry) => entry.address.toLowerCase() === normalizedTarget
        );
        const newEntry: WhitelistEntry = {
          address: checksummedAddress,
          label: typeof body.label === "string" && body.label.trim() ? body.label.trim() : undefined,
          addedBy: actor,
          addedAt: new Date().toISOString(),
        };
        if (existingIdx >= 0) {
          nextWhitelist[existingIdx] = newEntry;
        } else {
          nextWhitelist.push(newEntry);
        }
      } else {
        nextWhitelist = nextWhitelist.filter(
          (entry) => entry.address.toLowerCase() !== normalizedTarget
        );
      }

      const execResult = await tryOnchainDisbursalVaultWrite({
        functionName: "setVendorApproval",
        args: [checksummedAddress, action === "ADD"],
      });

      const nextState: ContractsAdminState = {
        ...prevState,
        whitelist: nextWhitelist,
      };

      await saveContractsState(tenantId, nextState);

      await safeAppendAuditLog(tenantId, {
        action_type:
          action === "ADD" ? "VAULT_WHITELIST_ADDED" : "VAULT_WHITELIST_REMOVED",
        reason: `Whitelist ${action} for ${checksummedAddress} by ${actor} (${execResult.executionMode})`,
        actor_agent: actor,
        counterparty_address: checksummedAddress,
        tx_hash: execResult.txHash,
        pre_state_snapshot: { whitelistCount: prevState.whitelist.length },
        post_state_snapshot: {
          whitelistCount: nextWhitelist.length,
          action,
          address: checksummedAddress,
          executionMode: execResult.executionMode,
          txHash: execResult.txHash,
        },
      });

      ctx.sendJson(200, {
        success: true,
        data: {
          action,
          address: checksummedAddress,
          whitelist: nextWhitelist,
          executionMode: execResult.executionMode,
          txHash: execResult.txHash,
          ...(execResult.onchainNote ? { onchainNote: execResult.onchainNote } : {}),
        },
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "VAULT_WHITELIST_FAILED",
        message: err?.message || "Failed to update vault whitelist.",
      });
    }
    return true;
  }

  // 5. POST /api/contracts/disbursal-vault/caps
  if (pathname === "/api/contracts/disbursal-vault/caps" && method === "POST") {
    if (!enforceAdminRbac(ctx, "update DisbursalVault spending caps")) return true;

    const body = await safeParseBody<{
      dailyCapUsdc?: number | string;
      perTxCapUsdc?: number | string;
      monthlyCapUsdc?: number | string;
      eip712ApprovalThresholdUsdc?: number | string;
    }>(ctx);
    if (!body) return true;

    try {
      const prevState = await loadContractsState(tenantId);
      const hasAnyField =
        body.dailyCapUsdc !== undefined ||
        body.perTxCapUsdc !== undefined ||
        body.monthlyCapUsdc !== undefined ||
        body.eip712ApprovalThresholdUsdc !== undefined;

      if (!hasAnyField) {
        ctx.sendJson(400, {
          success: false,
          error: "INVALID_CAPS",
          message:
            "At least one of dailyCapUsdc, perTxCapUsdc, monthlyCapUsdc, or eip712ApprovalThresholdUsdc is required.",
        });
        return true;
      }

      const dailyCapUsdc =
        body.dailyCapUsdc !== undefined ? Number(body.dailyCapUsdc) : prevState.caps.dailyCapUsdc;
      const perTxCapUsdc =
        body.perTxCapUsdc !== undefined ? Number(body.perTxCapUsdc) : prevState.caps.perTxCapUsdc;
      const monthlyCapUsdc =
        body.monthlyCapUsdc !== undefined
          ? Number(body.monthlyCapUsdc)
          : prevState.caps.monthlyCapUsdc;
      const eip712ApprovalThresholdUsdc =
        body.eip712ApprovalThresholdUsdc !== undefined
          ? Number(body.eip712ApprovalThresholdUsdc)
          : prevState.caps.eip712ApprovalThresholdUsdc;

      if (
        !Number.isFinite(dailyCapUsdc) ||
        dailyCapUsdc <= 0 ||
        !Number.isFinite(perTxCapUsdc) ||
        perTxCapUsdc <= 0 ||
        !Number.isFinite(monthlyCapUsdc) ||
        monthlyCapUsdc <= 0 ||
        !Number.isFinite(eip712ApprovalThresholdUsdc) ||
        eip712ApprovalThresholdUsdc < 0
      ) {
        ctx.sendJson(400, {
          success: false,
          error: "INVALID_CAPS",
          message: "Vault caps must be positive finite numbers (eip712ApprovalThresholdUsdc >= 0).",
        });
        return true;
      }

      if (perTxCapUsdc > dailyCapUsdc) {
        ctx.sendJson(400, {
          success: false,
          error: "INVALID_CAPS",
          message: "perTxCapUsdc cannot exceed dailyCapUsdc.",
        });
        return true;
      }

      if (dailyCapUsdc > monthlyCapUsdc) {
        ctx.sendJson(400, {
          success: false,
          error: "INVALID_CAPS",
          message: "dailyCapUsdc cannot exceed monthlyCapUsdc.",
        });
        return true;
      }

      const actor = getActorLabel(ctx);
      const updatedAt = new Date().toISOString();
      const execResult = await tryOnchainDisbursalVaultWrite({
        functionName: "updateCaps",
        args: [
          parseUnits(perTxCapUsdc.toFixed(6), 6),
          parseUnits(dailyCapUsdc.toFixed(6), 6),
          parseUnits(eip712ApprovalThresholdUsdc.toFixed(6), 6),
        ],
      });

      const nextCaps: ContractsCaps = {
        dailyCapUsdc,
        perTxCapUsdc,
        monthlyCapUsdc,
        eip712ApprovalThresholdUsdc,
        updatedAt,
        updatedBy: actor,
      };
      const nextState: ContractsAdminState = {
        ...prevState,
        caps: nextCaps,
      };

      await saveContractsState(tenantId, nextState);

      await safeAppendAuditLog(tenantId, {
        action_type: "DISBURSAL_VAULT_CAPS_UPDATED",
        reason: `DisbursalVault caps updated by ${actor} (${execResult.executionMode})`,
        actor_agent: actor,
        tx_hash: execResult.txHash,
        pre_state_snapshot: prevState.caps,
        post_state_snapshot: {
          ...nextCaps,
          executionMode: execResult.executionMode,
          txHash: execResult.txHash,
        },
      });

      ctx.sendJson(200, {
        success: true,
        data: {
          caps: nextCaps,
          executionMode: execResult.executionMode,
          txHash: execResult.txHash,
          ...(execResult.onchainNote ? { onchainNote: execResult.onchainNote } : {}),
        },
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "DISBURSAL_VAULT_CAPS_FAILED",
        message: err?.message || "Failed to update DisbursalVault caps.",
      });
    }
    return true;
  }

  // 6. POST /api/contracts/disbursal-vault/admin-approver
  if (pathname === "/api/contracts/disbursal-vault/admin-approver" && method === "POST") {
    if (!enforceAdminRbac(ctx, "set DisbursalVault admin approver")) return true;

    const body = await safeParseBody<{
      address?: string;
      adminApprover?: string;
    }>(ctx);
    if (!body) return true;

    try {
      const rawAddress =
        typeof body.address === "string"
          ? body.address.trim()
          : typeof body.adminApprover === "string"
            ? body.adminApprover.trim()
            : "";

      if (!rawAddress || !EVM_ADDRESS_REGEX.test(rawAddress)) {
        ctx.sendJson(400, {
          success: false,
          error: "INVALID_ADDRESS",
          message: "address must be a valid 0x 40-hex-character EVM address.",
        });
        return true;
      }

      const checksummed = getAddress(rawAddress);
      const prevState = await loadContractsState(tenantId);
      const actor = getActorLabel(ctx);
      const updatedAt = new Date().toISOString();

      const execResult = await tryOnchainDisbursalVaultWrite({
        functionName: "setAdminApprover",
        args: [checksummed],
      });

      const nextState: ContractsAdminState = {
        ...prevState,
        adminApprover: checksummed,
      };

      await saveContractsState(tenantId, nextState);

      await safeAppendAuditLog(tenantId, {
        action_type: "DISBURSAL_VAULT_ADMIN_APPROVER_UPDATED",
        reason: `DisbursalVault admin approver set to ${checksummed} by ${actor} (${execResult.executionMode})`,
        actor_agent: actor,
        counterparty_address: checksummed,
        tx_hash: execResult.txHash,
        pre_state_snapshot: { adminApprover: prevState.adminApprover },
        post_state_snapshot: {
          adminApprover: checksummed,
          updatedAt,
          executionMode: execResult.executionMode,
          txHash: execResult.txHash,
        },
      });

      ctx.sendJson(200, {
        success: true,
        data: {
          adminApprover: checksummed,
          previousAdminApprover: prevState.adminApprover,
          updatedBy: actor,
          updatedAt,
          executionMode: execResult.executionMode,
          txHash: execResult.txHash,
          ...(execResult.onchainNote ? { onchainNote: execResult.onchainNote } : {}),
        },
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "DISBURSAL_VAULT_ADMIN_APPROVER_FAILED",
        message: err?.message || "Failed to update DisbursalVault admin approver.",
      });
    }
    return true;
  }

  // 7. POST /api/contracts/disbursal-vault/refund-excess
  if (pathname === "/api/contracts/disbursal-vault/refund-excess" && method === "POST") {
    if (!enforceAdminRbac(ctx, "refund excess DisbursalVault funds")) return true;

    const body = await safeParseBody<{
      recipient?: string;
      amountUsdc?: number | string;
      reason?: string;
    }>(ctx);
    if (!body) return true;

    try {
      const rawRecipient = typeof body.recipient === "string" ? body.recipient.trim() : "";
      const amountUsdc = Number(body.amountUsdc);
      const reason =
        typeof body.reason === "string" && body.reason.trim().length > 0
          ? body.reason.trim()
          : "";

      if (!rawRecipient || !EVM_ADDRESS_REGEX.test(rawRecipient)) {
        ctx.sendJson(400, {
          success: false,
          error: "INVALID_RECIPIENT",
          message: "recipient must be a valid 0x 40-hex-character EVM address.",
        });
        return true;
      }

      if (!Number.isFinite(amountUsdc) || amountUsdc <= 0) {
        ctx.sendJson(400, {
          success: false,
          error: "INVALID_AMOUNT",
          message: "amountUsdc must be a finite number greater than 0.",
        });
        return true;
      }

      if (!reason) {
        ctx.sendJson(400, {
          success: false,
          error: "MISSING_REASON",
          message: "A non-empty reason is required for audited excess refund requests.",
        });
        return true;
      }

      const recipient = getAddress(rawRecipient);
      const actor = getActorLabel(ctx);
      const requestedAt = new Date().toISOString();
      const prevState = await loadContractsState(tenantId);

      const execResult = await tryOnchainDisbursalVaultWrite({
        functionName: "refundExcess",
        args: [recipient, parseUnits(amountUsdc.toFixed(6), 6)],
      });

      const refundRecord: RefundExcessRecord = {
        refundId: `REFUND_${crypto.randomBytes(6).toString("hex").toUpperCase()}`,
        recipient,
        amountUsdc,
        reason,
        requestedBy: actor,
        requestedAt,
        executionMode: execResult.executionMode,
        txHash: execResult.txHash,
      };

      const nextState: ContractsAdminState = {
        ...prevState,
        refundHistory: [refundRecord, ...prevState.refundHistory].slice(0, 100),
      };

      await saveContractsState(tenantId, nextState);

      await safeAppendAuditLog(tenantId, {
        action_type: "DISBURSAL_VAULT_EXCESS_REFUNDED",
        reason: `${reason} (${execResult.executionMode})`,
        actor_agent: actor,
        counterparty_address: recipient,
        amount_usdc: amountUsdc,
        tx_hash: execResult.txHash,
        pre_state_snapshot: { refundCount: prevState.refundHistory.length },
        post_state_snapshot: refundRecord,
      });

      ctx.sendJson(200, {
        success: true,
        data: {
          refund: refundRecord,
          executionMode: execResult.executionMode,
          txHash: execResult.txHash,
          ...(execResult.onchainNote ? { onchainNote: execResult.onchainNote } : {}),
        },
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "DISBURSAL_VAULT_REFUND_FAILED",
        message: err?.message || "Failed to process DisbursalVault excess refund.",
      });
    }
    return true;
  }

  // 8. POST /api/contracts/disbursal-vault/grant-role
  if (pathname === "/api/contracts/disbursal-vault/grant-role" && method === "POST") {
    if (!enforceAdminRbac(ctx, "grant or revoke DisbursalVault roles")) return true;

    const body = await safeParseBody<{
      role?: string;
      account?: string;
      action?: string;
    }>(ctx);
    if (!body) return true;

    try {
      const role = typeof body.role === "string" ? body.role.trim().toUpperCase() : "";
      const rawAccount = typeof body.account === "string" ? body.account.trim() : "";
      const action =
        typeof body.action === "string" && body.action.trim().length > 0
          ? body.action.trim().toUpperCase()
          : "GRANT";

      if (!role || role.length > 64) {
        ctx.sendJson(400, {
          success: false,
          error: "INVALID_ROLE",
          message: "role must be a non-empty string (max 64 characters).",
        });
        return true;
      }

      if (!rawAccount || !EVM_ADDRESS_REGEX.test(rawAccount)) {
        ctx.sendJson(400, {
          success: false,
          error: "INVALID_ACCOUNT",
          message: "account must be a valid 0x 40-hex-character EVM address.",
        });
        return true;
      }

      if (action !== "GRANT" && action !== "REVOKE") {
        ctx.sendJson(400, {
          success: false,
          error: "INVALID_ACTION",
          message: "action must be 'GRANT' or 'REVOKE'.",
        });
        return true;
      }

      const account = getAddress(rawAccount);
      const roleHash = resolveRoleHash(role);
      const actor = getActorLabel(ctx);
      const nowIso = new Date().toISOString();
      const prevState = await loadContractsState(tenantId);

      const execResult = await tryOnchainDisbursalVaultWrite({
        functionName: action === "GRANT" ? "grantRole" : "revokeRole",
        args: [roleHash, account],
      });

      let nextRoles = [...prevState.roles];
      if (action === "GRANT") {
        const idx = nextRoles.findIndex(
          (r) => r.role === role && r.account.toLowerCase() === account.toLowerCase()
        );
        const assignment: ContractRoleAssignment = {
          role,
          account,
          grantedBy: actor,
          grantedAt: nowIso,
        };
        if (idx >= 0) {
          nextRoles[idx] = assignment;
        } else {
          nextRoles.push(assignment);
        }
      } else {
        nextRoles = nextRoles.filter(
          (r) => !(r.role === role && r.account.toLowerCase() === account.toLowerCase())
        );
      }

      const nextState: ContractsAdminState = {
        ...prevState,
        roles: nextRoles,
      };

      await saveContractsState(tenantId, nextState);

      await safeAppendAuditLog(tenantId, {
        action_type:
          action === "GRANT" ? "DISBURSAL_VAULT_ROLE_GRANTED" : "DISBURSAL_VAULT_ROLE_REVOKED",
        reason: `Role ${role} ${action} for ${account} by ${actor} (${execResult.executionMode})`,
        actor_agent: actor,
        counterparty_address: account,
        tx_hash: execResult.txHash,
        pre_state_snapshot: { rolesCount: prevState.roles.length },
        post_state_snapshot: {
          role,
          roleHash,
          account,
          action,
          rolesCount: nextRoles.length,
          executionMode: execResult.executionMode,
          txHash: execResult.txHash,
        },
      });

      ctx.sendJson(200, {
        success: true,
        data: {
          role,
          roleHash,
          account,
          action,
          roles: nextRoles,
          executionMode: execResult.executionMode,
          txHash: execResult.txHash,
          ...(execResult.onchainNote ? { onchainNote: execResult.onchainNote } : {}),
        },
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "DISBURSAL_VAULT_ROLE_FAILED",
        message: err?.message || "Failed to update DisbursalVault role.",
      });
    }
    return true;
  }

  // 9. POST /api/contracts/disbursal-vault/vendor-approval
  if (pathname === "/api/contracts/disbursal-vault/vendor-approval" && method === "POST") {
    if (!enforceAdminRbac(ctx, "update DisbursalVault vendor approval")) return true;

    const body = await safeParseBody<{
      vendorAddress?: string;
      vendorId?: string;
      approved?: boolean;
      maxAmountUsdc?: number | string | null;
      notes?: string;
    }>(ctx);
    if (!body) return true;

    try {
      const rawAddress =
        typeof body.vendorAddress === "string" ? body.vendorAddress.trim() : "";
      const vendorId = typeof body.vendorId === "string" ? body.vendorId.trim() : "";

      if (!rawAddress && !vendorId) {
        ctx.sendJson(400, {
          success: false,
          error: "INVALID_VENDOR",
          message: "Either vendorAddress (0x EVM address) or vendorId is required.",
        });
        return true;
      }

      if (rawAddress && !EVM_ADDRESS_REGEX.test(rawAddress)) {
        ctx.sendJson(400, {
          success: false,
          error: "INVALID_VENDOR_ADDRESS",
          message: "vendorAddress must be a valid 0x 40-hex-character EVM address.",
        });
        return true;
      }

      if (typeof body.approved !== "boolean") {
        ctx.sendJson(400, {
          success: false,
          error: "INVALID_APPROVAL_FLAG",
          message: "approved must be a boolean.",
        });
        return true;
      }

      let maxAmountUsdc: number | null = null;
      if (body.maxAmountUsdc !== undefined && body.maxAmountUsdc !== null && body.maxAmountUsdc !== "") {
        const parsedMax = Number(body.maxAmountUsdc);
        if (!Number.isFinite(parsedMax) || parsedMax < 0) {
          ctx.sendJson(400, {
            success: false,
            error: "INVALID_MAX_AMOUNT",
            message: "maxAmountUsdc must be a finite number >= 0.",
          });
          return true;
        }
        maxAmountUsdc = parsedMax;
      }

      const checksummedAddress = rawAddress ? getAddress(rawAddress) : null;
      const vendorKey = (checksummedAddress || vendorId).toLowerCase();
      const actor = getActorLabel(ctx);
      const updatedAt = new Date().toISOString();
      const prevState = await loadContractsState(tenantId);

      const execResult = checksummedAddress
        ? await tryOnchainDisbursalVaultWrite({
            functionName: "setVendorApproval",
            args: [checksummedAddress, body.approved],
          })
        : {
            executionMode: "GOVERNANCE_POLICY_LOCK" as ContractExecutionMode,
            txHash: null,
          };

      const entry: VendorApprovalEntry = {
        vendorKey,
        vendorAddress: checksummedAddress,
        vendorId: vendorId || null,
        approved: body.approved,
        maxAmountUsdc,
        notes: typeof body.notes === "string" && body.notes.trim() ? body.notes.trim() : null,
        updatedBy: actor,
        updatedAt,
      };

      const nextApprovals = [...prevState.vendorApprovals];
      const existingIdx = nextApprovals.findIndex((v) => v.vendorKey === vendorKey);
      if (existingIdx >= 0) {
        nextApprovals[existingIdx] = entry;
      } else {
        nextApprovals.push(entry);
      }

      const nextState: ContractsAdminState = {
        ...prevState,
        vendorApprovals: nextApprovals,
      };

      await saveContractsState(tenantId, nextState);

      await safeAppendAuditLog(tenantId, {
        action_type: "DISBURSAL_VAULT_VENDOR_APPROVAL_UPDATED",
        reason: `Vendor ${checksummedAddress || vendorId} approval set to ${body.approved} by ${actor} (${execResult.executionMode})`,
        actor_agent: actor,
        counterparty_address: checksummedAddress,
        tx_hash: execResult.txHash,
        pre_state_snapshot: {
          previous: existingIdx >= 0 ? prevState.vendorApprovals[existingIdx] : null,
        },
        post_state_snapshot: {
          ...entry,
          executionMode: execResult.executionMode,
          txHash: execResult.txHash,
        },
      });

      ctx.sendJson(200, {
        success: true,
        data: {
          vendorApproval: entry,
          vendorApprovals: nextApprovals,
          executionMode: execResult.executionMode,
          txHash: execResult.txHash,
          ...(execResult.onchainNote ? { onchainNote: execResult.onchainNote } : {}),
        },
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "DISBURSAL_VAULT_VENDOR_APPROVAL_FAILED",
        message: err?.message || "Failed to update vendor approval.",
      });
    }
    return true;
  }

  return false;
};
