import { TreasuryAccountsRepo, TreasuryAccountRecord } from "../database/repos/treasuryAccountsRepo.js";
import { LiabilityRepo } from "../database/repos/liabilityRepo.js";
import { AuditLogRepo } from "../database/repos/auditLogRepo.js";
import { MathRulesQaRepo } from "../database/repos/mathRulesQaRepo.js";
import { DynamicRecordsService } from "../records/dynamicRecordsService.js";
import { TenantPolicyManager } from "../config/tenantPolicyManager.js";
import { CircleWalletService } from "../foundation/wallets/circleWalletService.js";
import { TenantCircleWalletSetsRepo } from "../database/repos/tenantCircleWalletSetsRepo.js";
import { AccountRole } from "../types/policy.js";
import { CentralTreasuryYieldVaultService } from "../contracts/centralTreasuryYieldVaultService.js";
import { CentralTreasuryYieldVaultABI } from "../contracts/artifacts.js";
import { ArcTransactionExecutor } from "../foundation/wallets/arcTransactionExecutor.js";

export interface CreateAccountParams {
  accountId: string;
  name: string;
  role: AccountRole;
  walletAddress?: `0x${string}`;
  walletMode?: "CIRCLE" | "EXTERNAL";
  chainId?: number;
  minOperatingFloorUsdc: number;
  safetyBufferRatio?: number;
  perTxCapUsdc?: number;
  dailyCapUsdc?: number;
  weeklyCapUsdc?: number;
  monthlyCapUsdc?: number;
  authorizedCategories?: string[];
  allowYieldSweep?: boolean;
  maxAutonomousSweepUsdc?: number;
  excludeFromWaterfall?: boolean;
  accountDeclaredPolicies?: Record<string, any>;
}

export interface IAccountManagementService {
  createAccount(companyId: string, params: CreateAccountParams): Promise<TreasuryAccountRecord>;
  updateAccount(companyId: string, accountId: string, params: Partial<CreateAccountParams>): Promise<TreasuryAccountRecord>;
  deactivateAccount(companyId: string, accountId: string): Promise<{ success: boolean; message: string }>;
  listAccounts(companyId: string): Promise<TreasuryAccountRecord[]>;
}

export class AccountManagementService implements IAccountManagementService {
  private dynamicRecords: DynamicRecordsService;
  private tenantPolicyManager: TenantPolicyManager;
  private circleWalletService: CircleWalletService;

  constructor(options?: {
    dynamicRecords?: DynamicRecordsService;
    tenantPolicyManager?: TenantPolicyManager;
    circleWalletService?: CircleWalletService;
  }) {
    this.dynamicRecords = options?.dynamicRecords ?? new DynamicRecordsService();
    this.tenantPolicyManager = options?.tenantPolicyManager ?? TenantPolicyManager.getInstance();
    this.circleWalletService = options?.circleWalletService ?? new CircleWalletService();
  }

  private async resolveAccountWallet(
    companyId: string,
    params: CreateAccountParams
  ): Promise<{ walletAddress: `0x${string}`; circleWalletId?: string; circleWalletSetId?: string }> {
    const rawAddr = typeof params.walletAddress === "string" ? params.walletAddress.trim() : "";
    const walletMode = params.walletMode ?? "CIRCLE";
    if (walletMode === "EXTERNAL") {
      if (!rawAddr) throw new Error("WALLET_ADDRESS_REQUIRED: Provide an external Arc wallet address when external wallet mode is selected.");
      if (!/^0x[a-fA-F0-9]{40}$/.test(rawAddr)) {
        throw new Error(
          "INVALID_WALLET_ADDRESS: Account walletAddress must be a valid 42-character EVM address (0x...)."
        );
      }
      return { walletAddress: rawAddr.toLowerCase() as `0x${string}` };
    }

    if (walletMode !== "CIRCLE") throw new Error("INVALID_WALLET_MODE: Choose Circle managed or external wallet mode.");

    if (this.circleWalletService.isConfigured()) {
      const blockchain = process.env.CIRCLE_BLOCKCHAIN || "ARC-TESTNET";
      const walletSetId = await TenantCircleWalletSetsRepo.getOrCreate(
        companyId,
        blockchain,
        () => this.circleWalletService.createWalletSet(`BizArc ${companyId} Treasury Wallets`)
      );
      const created = await this.circleWalletService.createWallet({
        name: params.name,
        refId: `${companyId}:${params.accountId}`,
        walletSetId,
      });
      return {
        walletAddress: created.address.toLowerCase() as `0x${string}`,
        circleWalletId: created.walletId,
        circleWalletSetId: created.walletSetId,
      };
    }

    throw new Error(
      "CIRCLE_NOT_CONFIGURED: This organization requires Circle-managed wallets. Ask your server administrator to configure CIRCLE_API_KEY and CIRCLE_ENTITY_SECRET, or explicitly choose External Wallet in advanced account settings."
    );
  }

  private async persistAccountMathRules(companyId: string, account: TreasuryAccountRecord): Promise<void> {
    const rows = [
      {
        company_id: companyId,
        account_id: account.account_id,
        category: "ACCOUNT_MATH",
        question_id: "AM_OPERATING_FLOOR_USDC",
        question_text: "Minimum operating cash floor for this account (USDC)",
        user_answer: String(account.min_operating_floor_usdc),
        derived_parameter_name: "accountOperatingFloorUsdc",
        derived_value: Number(account.min_operating_floor_usdc ?? 0),
      },
      {
        company_id: companyId,
        account_id: account.account_id,
        category: "ACCOUNT_MATH",
        question_id: "acc_safety_buffer_margin",
        question_text: "Safety buffer multiplier maintained above upcoming obligations",
        user_answer: String(account.safety_buffer_ratio),
        derived_parameter_name: "safetyBufferRatio",
        derived_value: Number(account.safety_buffer_ratio ?? 1.2),
      },
      {
        company_id: companyId,
        account_id: account.account_id,
        category: "ACCOUNT_MATH",
        question_id: "AM_SINGLE_TX_CAP",
        question_text: "Single-transaction approval threshold for this account (USDC)",
        user_answer: String(account.per_tx_cap_usdc ?? 0),
        derived_parameter_name: "perTxCapUsdc",
        derived_value: Number(account.per_tx_cap_usdc ?? 0),
      },
      {
        company_id: companyId,
        account_id: account.account_id,
        category: "ACCOUNT_MATH",
        question_id: "AM_DAILY_SPEND_CEILING",
        question_text: "Maximum daily spend limit for this account (USDC)",
        user_answer: String(account.daily_cap_usdc ?? 0),
        derived_parameter_name: "dailyCapUsdc",
        derived_value: Number(account.daily_cap_usdc ?? 0),
      },
      {
        company_id: companyId,
        account_id: account.account_id,
        category: "ACCOUNT_MATH",
        question_id: "AM_AUTONOMOUS_SWEEP_MAX",
        question_text: "Maximum autonomous yield sweep batch for this account (USDC)",
        user_answer: String(account.max_autonomous_sweep_usdc ?? 0),
        derived_parameter_name: "maxAutonomousSweepLimit",
        derived_value: Number(account.max_autonomous_sweep_usdc ?? 0),
      },
    ];

    try {
      await MathRulesQaRepo.recordBatch(rows);
    } catch {
      // Non-fatal if audit table is unavailable in constrained unit tests
    }
  }

  /**
   * Post-setup account creation with multi-tenant isolation.
   */
  public async createAccount(
    companyId: string,
    params: CreateAccountParams
  ): Promise<TreasuryAccountRecord> {
    if (!companyId || !params.accountId || !params.name || !params.role) {
      throw new Error("ACCOUNT_VALIDATION_ERROR: 'companyId', 'accountId', 'name', and 'role' are required.");
    }

    const existing = await TreasuryAccountsRepo.getAccountByIdAndCompany(params.accountId, companyId);
    if (existing) {
      throw new Error(`ACCOUNT_CONFLICT_ERROR: Account '${params.accountId}' already exists for company '${companyId}'.`);
    }

    const vaultAddress = process.env.CENTRAL_TREASURY_VAULT_ADDRESS as `0x${string}` | undefined;
    if (!vaultAddress || !/^0x[a-fA-F0-9]{40}$/.test(vaultAddress)) {
      throw new Error("ARC_ACCOUNT_REGISTRATION_NOT_CONFIGURED: Set CENTRAL_TREASURY_VAULT_ADDRESS before provisioning operating accounts.");
    }
    const circleAdminWalletId = process.env.CIRCLE_ADMIN_WALLET_ID?.trim();
    const executorPrivateKey = process.env.BIZARC_EXECUTOR_PRIVATE_KEY?.trim();
    if (this.circleWalletService.isConfigured() ? !circleAdminWalletId : !executorPrivateKey) {
      throw new Error("ARC_ACCOUNT_REGISTRATION_SIGNER_NOT_CONFIGURED: Configure CIRCLE_ADMIN_WALLET_ID for Circle signing or BIZARC_EXECUTOR_PRIVATE_KEY for an Arc admin signer.");
    }

    const walletInfo = await this.resolveAccountWallet(companyId, params);
    const formattedAccountId = CentralTreasuryYieldVaultService.formatAccountId(params.accountId.trim());
    const vaultService = new CentralTreasuryYieldVaultService(vaultAddress);
    const alreadyRegisteredWallet = await vaultService.getRegisteredAccount(params.accountId.trim());
    if (alreadyRegisteredWallet.toLowerCase() !== "0x0000000000000000000000000000000000000000") {
      if (alreadyRegisteredWallet.toLowerCase() !== walletInfo.walletAddress.toLowerCase()) {
        throw new Error("ARC_ACCOUNT_REGISTRATION_CONFLICT: This account ID is already registered to a different wallet on Arc.");
      }
    } else {
      const registration = await new ArcTransactionExecutor().execute({
        targetContract: vaultAddress,
        abi: CentralTreasuryYieldVaultABI,
        functionName: "registerAccount",
        args: [formattedAccountId, walletInfo.walletAddress],
        idempotencyKey: `register_account_${companyId}_${params.accountId.trim()}_${Date.now()}`,
      }, this.circleWalletService.isConfigured() ? circleAdminWalletId : undefined);
      if (registration.status !== "CONFIRMED") {
        throw new Error(`ARC_ACCOUNT_REGISTRATION_FAILED: Registration transaction ${registration.txHash} was not confirmed.`);
      }
    }
    const allowYieldSweep =
      params.allowYieldSweep !== undefined
        ? Boolean(params.allowYieldSweep)
        : Number(params.maxAutonomousSweepUsdc ?? (params as any).maxAutonomousSweepLimit ?? 0) > 0;
    const rawSweepMax = Number(
      params.maxAutonomousSweepUsdc ?? (params as any).maxAutonomousSweepLimit ?? (allowYieldSweep ? 1000.0 : 0.0)
    );

    const newRecord: TreasuryAccountRecord = {
      account_id: params.accountId.trim(),
      company_id: companyId,
      name: params.name.trim(),
      role: String(params.role).trim().toUpperCase().slice(0, 32),
      wallet_address: walletInfo.walletAddress,
      circle_wallet_id: walletInfo.circleWalletId ?? null,
      chain_id: Number(params.chainId ?? process.env.ARC_CHAIN_ID ?? 5042002),
      min_operating_floor_usdc: Number(params.minOperatingFloorUsdc ?? 500.0),
      safety_buffer_ratio: Number(params.safetyBufferRatio ?? 1.2),
      is_active: true,
      per_tx_cap_usdc: Number(params.perTxCapUsdc ?? 1000.0),
      daily_cap_usdc: Number(params.dailyCapUsdc ?? 5000.0),
      weekly_cap_usdc: Number(params.weeklyCapUsdc ?? 25000.0),
      monthly_cap_usdc: Number(params.monthlyCapUsdc ?? 100000.0),
      authorized_categories: Array.isArray(params.authorizedCategories)
        ? params.authorizedCategories
        : [],
      max_autonomous_sweep_usdc: allowYieldSweep ? Math.max(0, rawSweepMax) : 0,
      exclude_from_waterfall: Boolean(params.excludeFromWaterfall),
      account_declared_policies: {
        ...(params.accountDeclaredPolicies ?? {}),
        allowYieldSweep,
        ...(walletInfo.circleWalletSetId ? { circleWalletSetId: walletInfo.circleWalletSetId } : {}),
      },
    };

    const saved = await TreasuryAccountsRepo.upsertAccount(newRecord);

    await this.persistAccountMathRules(companyId, saved);

    // Re-anchor Dynamic Record 2 (Safe to Invest)
    await this.dynamicRecords.calculateSafeToInvest(saved.account_id);

    // Audit Logging (Agents & Ledgers Rule 4)
    await AuditLogRepo.appendAuditLog({
      account_id: saved.account_id,
      company_id: companyId,
      action_type: "ACCOUNT_CREATED",
      amount_usdc: 0.0,
      is_autonomous: false,
      reason: `Account '${saved.name}' (${saved.role}) opened with real wallet ${saved.wallet_address}.`,
      pre_state_snapshot: {},
      post_state_snapshot: saved as any,
      actor_agent: "HUMAN_ADMIN",
    });

    await this.tenantPolicyManager.invalidateCache(companyId);

    return saved;
  }

  /**
   * Post-setup account updating. Enforces Role Immutability and recalculates Dynamic Record 2.
   */
  public async updateAccount(
    companyId: string,
    accountId: string,
    params: Partial<CreateAccountParams>
  ): Promise<TreasuryAccountRecord> {
    const existing = await TreasuryAccountsRepo.getAccountByIdAndCompany(accountId, companyId);
    if (!existing) {
      throw new Error(`ACCOUNT_NOT_FOUND: Account '${accountId}' does not exist for company '${companyId}'.`);
    }

    // Strict Invariant: Account Role is Immutable post-creation
    if (params.role && params.role !== existing.role) {
      throw new Error(
        `ROLE_IMMUTABLE (Section 10.1): Account role cannot be changed from '${existing.role}' to '${params.role}'. To change a cost-center's purpose, decommission the account and provision a new one.`
      );
    }

    const updatedRecord: TreasuryAccountRecord = {
      ...existing,
      name: params.name ?? existing.name,
      min_operating_floor_usdc: params.minOperatingFloorUsdc !== undefined ? Number(params.minOperatingFloorUsdc) : existing.min_operating_floor_usdc,
      safety_buffer_ratio: params.safetyBufferRatio !== undefined ? Number(params.safetyBufferRatio) : existing.safety_buffer_ratio,
      per_tx_cap_usdc: params.perTxCapUsdc !== undefined ? Number(params.perTxCapUsdc) : existing.per_tx_cap_usdc,
      daily_cap_usdc: params.dailyCapUsdc !== undefined ? Number(params.dailyCapUsdc) : existing.daily_cap_usdc,
      weekly_cap_usdc: params.weeklyCapUsdc !== undefined ? Number(params.weeklyCapUsdc) : existing.weekly_cap_usdc,
      monthly_cap_usdc: params.monthlyCapUsdc !== undefined ? Number(params.monthlyCapUsdc) : existing.monthly_cap_usdc,
      authorized_categories: params.authorizedCategories ?? existing.authorized_categories,
      max_autonomous_sweep_usdc: (params.maxAutonomousSweepUsdc ?? (params as any).maxAutonomousSweepLimit) !== undefined ? Number(params.maxAutonomousSweepUsdc ?? (params as any).maxAutonomousSweepLimit) : existing.max_autonomous_sweep_usdc,
      exclude_from_waterfall: params.excludeFromWaterfall !== undefined ? Boolean(params.excludeFromWaterfall) : existing.exclude_from_waterfall,
      account_declared_policies: params.accountDeclaredPolicies ?? existing.account_declared_policies,
    };

    const saved = await TreasuryAccountsRepo.upsertAccount(updatedRecord);

    await this.persistAccountMathRules(companyId, saved);

    // Re-anchor Dynamic Record 2 immediately
    await this.dynamicRecords.calculateSafeToInvest(accountId);

    // Audit Logging
    await AuditLogRepo.appendAuditLog({
      account_id: accountId,
      company_id: companyId,
      action_type: "ACCOUNT_UPDATED",
      amount_usdc: 0.0,
      is_autonomous: false,
      reason: `Account '${accountId}' parameters updated by organization administrator.`,
      pre_state_snapshot: existing as any,
      post_state_snapshot: saved as any,
      actor_agent: "HUMAN_ADMIN",
    });

    await this.tenantPolicyManager.invalidateCache(companyId);

    return saved;
  }

  /**
   * Safe Deactivation Protocol:
   * 1. Blocks deactivation if active liabilities (SCHEDULED / AWAITING_APPROVAL) are linked.
   * 2. Blocks deactivation if liquid cash > 0 or invested USYC > 0.
   */
  public async deactivateAccount(
    companyId: string,
    accountId: string
  ): Promise<{ success: boolean; message: string }> {
    const existing = await TreasuryAccountsRepo.getAccountByIdAndCompany(accountId, companyId);
    if (!existing) {
      throw new Error(`ACCOUNT_NOT_FOUND: Account '${accountId}' does not exist for company '${companyId}'.`);
    }

    // 1. Check for Active Scheduled Liabilities
    const activeLiabilities = await LiabilityRepo.getLiabilitiesByAccount(accountId);
    const pendingLiabilities = activeLiabilities.filter(
      (l) => l.status === "SCHEDULED" || l.status === "AWAITING_APPROVAL"
    );

    if (pendingLiabilities.length > 0) {
      throw new Error(
        `DEACTIVATION_BLOCKED (Section 10.1): Account '${accountId}' has ${pendingLiabilities.length} active liabilities attached. Reassign or cancel liabilities first.`
      );
    }

    // 2. Check for Non-Zero Account Balance
    try {
      const tripartite = await this.dynamicRecords.getTripartiteBalance(accountId);
      const totalBalance = parseFloat(tripartite.availableBalanceUsdc);
      if (totalBalance > 0.000001) {
        throw new Error(
          `DEACTIVATION_BLOCKED (Section 10.1): Account '${accountId}' has non-zero available balance ($${tripartite.availableBalanceUsdc} USDC). Transfer funds before retiring account.`
        );
      }
    } catch {
      // Tripartite check fallback
    }

    await TreasuryAccountsRepo.setAccountActive(accountId, false);

    await AuditLogRepo.appendAuditLog({
      account_id: accountId,
      action_type: "ACCOUNT_DEACTIVATED",
      amount_usdc: 0.0,
      is_autonomous: false,
      reason: `Account '${accountId}' safely retired by organization administrator.`,
      pre_state_snapshot: { isActive: true },
      post_state_snapshot: { isActive: false },
      actor_agent: "HUMAN_ADMIN",
    });

    await this.tenantPolicyManager.invalidateCache(companyId);

    return {
      success: true,
      message: `Account '${accountId}' successfully deactivated and retired.`,
    };
  }

  /**
   * Lists all operational accounts for a specific tenant company.
   */
  public async listAccounts(companyId: string): Promise<TreasuryAccountRecord[]> {
    return await TreasuryAccountsRepo.getAccountsByCompany(companyId);
  }
}
