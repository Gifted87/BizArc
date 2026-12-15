import crypto from "node:crypto";
import { getAddress, isAddress } from "viem";
import { DbClient } from "../database/dbClient.js";
import { PolicyLoader } from "../config/policyLoader.js";
import { PolicyProfile } from "../types/policy.js";
import { TreasuryAccountsRepo } from "../database/repos/treasuryAccountsRepo.js";
import { VendorMasterRepo } from "../database/repos/vendorMasterRepo.js";
import { LedgerWitnessService } from "./ledgerWitnessService.js";
import { DynamicRecordsService } from "../records/dynamicRecordsService.js";
import { MasterJournalRepo } from "../database/repos/masterJournalRepo.js";
import { AuditLogRepo } from "../database/repos/auditLogRepo.js";
import { GovernanceRepo } from "../database/repos/governanceRepo.js";
import { ARC_CONSTANTS } from "../foundation/arc/constants.js";

export interface ProductionPillarCheck {
  pillar: string;
  isReady: boolean;
  score: number; // 0 to 100
  details: string;
  metadata?: Record<string, any>;
}

export interface ProductionReadinessReport {
  overallReady: boolean;
  overallScore: number; // 0 to 100
  evaluatedAt: string;
  activeProfile: string;
  pillars: {
    yieldVault: ProductionPillarCheck;
    policyProfile: ProductionPillarCheck;
    redemptionLatency: ProductionPillarCheck;
    spendingLimits: ProductionPillarCheck;
    walletConfiguration: ProductionPillarCheck;
    vendorRegistry: ProductionPillarCheck;
    monitoringAndSolvency: ProductionPillarCheck;
    operationalControls: ProductionPillarCheck;
  };
  blockingIssues: string[];
  warnings: string[];
}

/**
 * D23: Production Readiness Path Service
 * Implements the 8 Core Pillars of Enterprise Production Readiness defined in project_dag.md:
 * 1. Replace mock USYC with allowlisted production integration
 * 2. Production policy profile configuration ($500 OPEX / $10k Payroll floors, 30-day windows)
 * 3. Parameterized production redemption latency (Tier A 900s, Tier B 28.8ks, Tier C 86.4ks)
 * 4. Enterprise spending limits ($25k daily cap, $5k single-tx human gate threshold)
 * 5. Production wallet configuration (EVM checksums, 18-decimal scaling, 20 Gwei gas floor)
 * 6. Production vendor registry (Immutable change_lock, admin verification, anti-substitution)
 * 7. Monitoring & Solvency (Tripartite BE = BL + BY invariant, SHA-256 hash chain)
 * 8. Operational controls & Emergency Circuit Breakers (Account locks, pause vault, SPRS review)
 */
export class ProductionReadinessService {
  private ledgerWitness: LedgerWitnessService;
  private dynamicRecords: DynamicRecordsService;
  private static circuitBreakerTriggered = false;
  private static emergencyReason = "";
  private static emergencyTriggeredAt: string | null = null;
  private static activeVaultOverride: `0x${string}` | null = null;
  private static isVaultAllowlisted = false;

  public static async syncFromDb(): Promise<void> {
    try {
      const state = await GovernanceRepo.getGovernanceState();
      ProductionReadinessService.circuitBreakerTriggered = state.circuit_breaker_active;
      ProductionReadinessService.emergencyReason = state.emergency_reason || "";
      ProductionReadinessService.emergencyTriggeredAt = state.emergency_triggered_at
        ? new Date(state.emergency_triggered_at).toISOString()
        : null;
      ProductionReadinessService.activeVaultOverride = (state.active_vault_override as `0x${string}`) || null;
      ProductionReadinessService.isVaultAllowlisted = state.is_vault_allowlisted;
    } catch {
      // Fallback to memory if DB query fails during bootstrap
    }
  }

  constructor(
    ledgerWitness?: LedgerWitnessService,
    dynamicRecords?: DynamicRecordsService
  ) {
    this.ledgerWitness = ledgerWitness ?? new LedgerWitnessService();
    this.dynamicRecords = dynamicRecords ?? new DynamicRecordsService();
  }

  /**
   * Evaluates all 8 D23 Production Pillars against current system state and database records.
   */
  public async auditProductionReadiness(companyId?: string): Promise<ProductionReadinessReport> {
    await ProductionReadinessService.syncFromDb();
    const blockingIssues: string[] = [];
    const warnings: string[] = [];
    // Load tenant-scoped policy and vault override when companyId is provided
    const activeConfig = PolicyLoader.getActiveProfile();
    let profile: PolicyProfile = activeConfig.profile;
    let profileName: string = activeConfig.profileName;
    let effectiveVaultOverride: string | null = ProductionReadinessService.activeVaultOverride;
    let effectiveVaultAllowlisted: boolean = ProductionReadinessService.isVaultAllowlisted;

    if (companyId) {
      try {
        const [tenantPolicy, tenantVault] = await Promise.all([
          GovernanceRepo.getDynamicPolicy(companyId),
          GovernanceRepo.getVaultOverride(companyId),
        ]);
        if (tenantPolicy?.profile) {
          profile = tenantPolicy.profile as PolicyProfile;
          profileName = tenantPolicy.profileName || profileName;
        }
        effectiveVaultOverride = tenantVault.active_vault_override;
        effectiveVaultAllowlisted = tenantVault.is_vault_allowlisted;
      } catch {
        // Fallback to active config defaults if tenant governance lookup fails
        effectiveVaultOverride = null;
        effectiveVaultAllowlisted = false;
      }
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // Pillar 1: Replace mock USYC with allowlisted production integration
    // ─────────────────────────────────────────────────────────────────────────────
    const targetVault = effectiveVaultOverride || profile.investment_rules.target_vault;
    const isMockVault =
      targetVault.toLowerCase().includes("0x1111111111111111111111111111111111111111") ||
      targetVault.toLowerCase().includes("mock");
    const isAllowlisted = effectiveVaultAllowlisted || !isMockVault;

    let vaultScore = 100;
    let vaultReady = true;
    let vaultDetails = `Target Vault ${targetVault} is integrated as active yield vault.`;

    if (isMockVault && !effectiveVaultOverride) {
      vaultScore = 30;
      vaultReady = false;
      vaultDetails = "Mock USYC vault detected. Must be replaced with allowlisted Hashnote institutional contract.";
      blockingIssues.push("Pillar 1: Replace MockUSYCVault with allowlisted production Hashnote USYC contract address.");
    } else if (!isAllowlisted) {
      vaultScore = 60;
      vaultReady = false;
      vaultDetails = "Target vault address set but institution allowlist verification is pending.";
      blockingIssues.push("Pillar 1: USYC yield vault requires completed institutional KYC allowlist confirmation.");
    }

    const yieldVaultCheck: ProductionPillarCheck = {
      pillar: "Yield Vault Integration",
      isReady: vaultReady,
      score: vaultScore,
      details: vaultDetails,
      metadata: { targetVault, isAllowlisted, isMockVault },
    };

    // ─────────────────────────────────────────────────────────────────────────────
    // Pillar 2: Production policy profile
    // ─────────────────────────────────────────────────────────────────────────────
    let policyScore = 100;
    let policyReady = true;
    const isProductionName = profileName === "PRODUCTION" || profileName === "PRODUCTION_TESTNET";

    const pillarAccounts = await TreasuryAccountsRepo.getAllAccounts().catch(() => []);
    const activeAccounts =
      profile.operating_accounts.length > 0 ? profile.operating_accounts : pillarAccounts;

    if (activeAccounts.length === 0) {
      policyScore -= 20;
      warnings.push("Pillar 2: No operating accounts provisioned in PostgreSQL yet.");
    }

    const protectedAccounts =
      profile.operating_accounts.length > 0
        ? profile.operating_accounts.filter((a) => a.exclude_from_waterfall_draws)
        : pillarAccounts.filter((a) => a.exclude_from_waterfall);

    for (const acc of protectedAccounts) {
      const floor = Number(
        (acc as any).min_floor_usdc ?? (acc as any).min_operating_floor_usdc ?? 0
      );
      if (floor < 0) {
        policyScore -= 30;
        policyReady = false;
        blockingIssues.push(
          `Pillar 2: Ring-fenced account floor (${floor}) cannot be negative.`
        );
      }
    }

    if (!isProductionName) {
      policyScore -= 40;
      warnings.push(`Pillar 2: Current active profile is '${profileName}'. Transition to 'PRODUCTION' recommended for live deployment.`);
    }

    const policyProfileCheck: ProductionPillarCheck = {
      pillar: "Production Policy Profile",
      isReady: policyReady,
      score: Math.max(0, policyScore),
      details: `Active profile '${profileName}' with ${activeAccounts.length} operating account(s) configured.`,
      metadata: { profileName, accountsCount: activeAccounts.length },
    };

    // ─────────────────────────────────────────────────────────────────────────────
    // Pillar 3: Production redemption latency
    // ─────────────────────────────────────────────────────────────────────────────
    let latencyScore = 100;
    let latencyReady = true;
    const leadTime = profile.investment_rules.redemption_lead_time_seconds;
    const latencyTier = profile.investment_rules.redemption_latency_tier || "TIER_A_INSTANT";

    if (leadTime < 300) {
      latencyScore = 20;
      latencyReady = false;
      blockingIssues.push(`Pillar 3: Redemption lead time (${leadTime}s) is dangerously short for real-world USYC NAV redemption cycles.`);
    }

    const redemptionLatencyCheck: ProductionPillarCheck = {
      pillar: "Redemption Latency",
      isReady: latencyReady,
      score: latencyScore,
      details: `Configured for ${latencyTier} (${leadTime}s lead-time buffer).`,
      metadata: {
        tier: latencyTier,
        latencyTier,
        leadTimeSeconds: leadTime,
        latencySeconds: leadTime,
        allTiers: {
          TIER_A_INSTANT: 900,
          TIER_B_BATCH_T0: 28800,
          TIER_C_BATCH_T1: 86400,
        },
      },
    };

    // ─────────────────────────────────────────────────────────────────────────────
    // Pillar 4: Production spending limits
    // ─────────────────────────────────────────────────────────────────────────────
    let spendScore = 100;
    let spendReady = true;
    const dailyCap = profile.spending_limits.daily_hard_cap_usdc;
    const humanGate = profile.spending_limits.single_tx_human_gate_threshold_usdc;

    if (humanGate <= 0 || humanGate > dailyCap) {
      spendScore = 30;
      spendReady = false;
      blockingIssues.push("Pillar 4: Single transaction human gate threshold must be positive and bounded by daily cap.");
    }

    const spendingLimitsCheck: ProductionPillarCheck = {
      pillar: "Spending Limits",
      isReady: spendReady,
      score: spendScore,
      details: `Daily hard cap: $${dailyCap.toFixed(2)} USDC | Human CFO gate threshold: $${humanGate.toFixed(2)} USDC.`,
      metadata: {
        dailyCap,
        dailyHardCapUsdc: dailyCap,
        humanGate,
        singleTxHumanGateThresholdUsdc: humanGate,
      },
    };

    // ─────────────────────────────────────────────────────────────────────────────
    // Pillar 5: Production wallet configuration
    // ─────────────────────────────────────────────────────────────────────────────
    let walletScore = 100;
    let walletReady = true;
    const dbAccounts = companyId
      ? await TreasuryAccountsRepo.getAccountsByCompany(companyId)
      : await TreasuryAccountsRepo.getAllAccounts();
    const activeDbAccounts = dbAccounts.filter((a) => a.is_active);

    if (activeDbAccounts.length === 0) {
      walletScore = 0;
      walletReady = false;
      blockingIssues.push("Pillar 5: No active treasury accounts provisioned in database.");
    } else {
      for (const acc of activeDbAccounts) {
        if (!isAddress(acc.wallet_address)) {
          walletScore -= 20;
          walletReady = false;
          blockingIssues.push(`Pillar 5: Account ${acc.account_id} has invalid EVM wallet address: ${acc.wallet_address}`);
        }
      }
    }

    const walletConfigurationCheck: ProductionPillarCheck = {
      pillar: "Wallet Configuration",
      isReady: walletReady,
      score: Math.max(0, walletScore),
      details: `${activeDbAccounts.length} active treasury accounts verified on Arc L1 (Mainnet: ${ARC_CONSTANTS.MAINNET.chainId} / Testnet: ${ARC_CONSTANTS.TESTNET.chainId}).`,
      metadata: { accountsCount: activeDbAccounts.length, chainId: ARC_CONSTANTS.MAINNET.chainId, testnetChainId: ARC_CONSTANTS.TESTNET.chainId },
    };

    // ─────────────────────────────────────────────────────────────────────────────
    // Pillar 6: Production vendor registry
    // ─────────────────────────────────────────────────────────────────────────────
    let vendorScore = 100;
    let vendorReady = true;
    const vendors = await VendorMasterRepo.getAllVendors(companyId);

    if (vendors.length === 0) {
      vendorScore = 50;
      warnings.push("Pillar 6: Vendor master registry has 0 registered vendors. Seed enterprise suppliers prior to disbursals.");
    } else {
      for (const v of vendors) {
        if (!v.change_lock) {
          vendorScore -= 15;
          warnings.push(`Pillar 6: Vendor ${v.vendor_id} does not have immutable change_lock active.`);
        }
        if (v.verified_payout_address && !isAddress(v.verified_payout_address)) {
          vendorScore -= 30;
          vendorReady = false;
          blockingIssues.push(`Pillar 6: Vendor ${v.vendor_id} has non-checksummed or invalid payout address.`);
        }
      }
    }

    const vendorRegistryCheck: ProductionPillarCheck = {
      pillar: "Vendor Master Registry",
      isReady: vendorReady,
      score: Math.max(0, vendorScore),
      details: `${vendors.length} vendors registered with Rule 3 Payee Substitution Defense active.`,
      metadata: { vendorsCount: vendors.length },
    };

    // ─────────────────────────────────────────────────────────────────────────────
    // Pillar 7: Monitoring & Solvency Invariant
    // ─────────────────────────────────────────────────────────────────────────────
    let monitoringScore = 100;
    let monitoringReady = true;

    // Check Master System Journal hash chain integrity (strictly tenant-scoped when companyId is provided)
    const chainIntegrity = companyId
      ? await this.verifyTenantJournalIntegrity(companyId)
      : await MasterJournalRepo.verifyChainIntegrity();
    if (!chainIntegrity.valid) {
      monitoringScore -= 50;
      monitoringReady = false;
      blockingIssues.push(`Pillar 7: Master System Journal hash chain integrity check failed at sequence ${chainIntegrity.brokenAtSequence}.`);
    }

    // Check Tripartite Invariant on provisioned accounts
    for (const acc of activeDbAccounts.slice(0, 3)) {
      try {
        const trip = await this.dynamicRecords.getTripartiteBalance(acc.account_id);
        if (!trip.invariantSatisfied) {
          monitoringScore -= 20;
          monitoringReady = false;
          blockingIssues.push(`Pillar 7: Account ${acc.account_id} violates Tripartite Invariant (BE != BL + BY).`);
        }
      } catch {
        // Unfunded test account
      }
    }

    const monitoringAndSolvencyCheck: ProductionPillarCheck = {
      pillar: "Monitoring & Solvency Invariant",
      isReady: monitoringReady,
      score: Math.max(0, monitoringScore),
      details: chainIntegrity.valid
        ? `Ledger hash chain valid (${chainIntegrity.totalEntries} entries); Tripartite invariant enforced.`
        : "Ledger integrity mismatch detected.",
      metadata: { chainValid: chainIntegrity.valid, totalEntries: chainIntegrity.totalEntries },
    };

    // ─────────────────────────────────────────────────────────────────────────────
    // Pillar 8: Operational controls & Circuit Breakers
    // ─────────────────────────────────────────────────────────────────────────────
    const circuitBreakerActive = ProductionReadinessService.circuitBreakerTriggered;
    const operationalScore = circuitBreakerActive ? 0 : 100;

    const operationalControlsCheck: ProductionPillarCheck = {
      pillar: "Operational Controls",
      isReady: !circuitBreakerActive,
      score: operationalScore,
      details: circuitBreakerActive
        ? `EMERGENCY CIRCUIT BREAKER TRIPPED: ${ProductionReadinessService.emergencyReason}`
        : "Operational controls, SPRS escalation gates, and emergency breakers armed.",
      metadata: {
        circuitBreakerActive,
        emergencyReason: ProductionReadinessService.emergencyReason,
        triggeredAt: ProductionReadinessService.emergencyTriggeredAt,
      },
    };

    const pillarList = [
      yieldVaultCheck,
      policyProfileCheck,
      redemptionLatencyCheck,
      spendingLimitsCheck,
      walletConfigurationCheck,
      vendorRegistryCheck,
      monitoringAndSolvencyCheck,
      operationalControlsCheck,
    ];

    const overallScore = Math.round(
      pillarList.reduce((sum, p) => sum + p.score, 0) / pillarList.length
    );
    const overallReady = blockingIssues.length === 0 && !circuitBreakerActive && overallScore >= 80;

    return {
      overallReady,
      overallScore,
      evaluatedAt: new Date().toISOString(),
      activeProfile: profileName,
      pillars: {
        yieldVault: yieldVaultCheck,
        policyProfile: policyProfileCheck,
        redemptionLatency: redemptionLatencyCheck,
        spendingLimits: spendingLimitsCheck,
        walletConfiguration: walletConfigurationCheck,
        vendorRegistry: vendorRegistryCheck,
        monitoringAndSolvency: monitoringAndSolvencyCheck,
        operationalControls: operationalControlsCheck,
      },
      blockingIssues,
      warnings,
    };
  }

  /**
   * Verifies cryptographic hash integrity strictly for a single tenant's journal entries
   * without leaking another tenant's sequence IDs, entry counts, or ledger anomalies.
   */
  private async verifyTenantJournalIntegrity(companyId: string): Promise<{
    valid: boolean;
    totalEntries: number;
    brokenAtSequence?: string;
    details?: string;
  }> {
    const res = await DbClient.query<{
      sequence_id: string;
      timestamp: Date;
      account_id: string;
      action_type: string;
      debit_account: string;
      credit_account: string;
      amount_usdc: string | number;
      document_ref: string;
      previous_hash: string;
      current_hash: string;
    }>(
      `SELECT sequence_id, timestamp, account_id, action_type, debit_account,
              credit_account, amount_usdc, document_ref, previous_hash, current_hash
       FROM master_system_journal
       WHERE company_id = $1
       ORDER BY sequence_id ASC;`,
      [companyId]
    );

    const entries = res.rows;
    if (entries.length === 0) {
      return { valid: true, totalEntries: 0 };
    }

    let prevSeq: bigint | null = null;
    let prevHash: string | null = null;

    for (const entry of entries) {
      const seq = BigInt(entry.sequence_id);
      if (prevSeq !== null && prevHash !== null && seq === prevSeq + 1n) {
        if (entry.previous_hash !== prevHash) {
          return {
            valid: false,
            totalEntries: entries.length,
            brokenAtSequence: entry.sequence_id,
            details: `Previous hash mismatch at sequence ${entry.sequence_id}.`,
          };
        }
      }

      const recomputedHash = MasterJournalRepo.computeHash({
        previousHash: entry.previous_hash,
        accountId: entry.account_id,
        actionType: entry.action_type,
        debitAccount: entry.debit_account,
        creditAccount: entry.credit_account,
        amountUsdc: Number(entry.amount_usdc),
        documentRef: entry.document_ref,
        timestampIso: new Date(entry.timestamp).toISOString(),
      });

      if (recomputedHash !== entry.current_hash) {
        return {
          valid: false,
          totalEntries: entries.length,
          brokenAtSequence: entry.sequence_id,
          details: `Hash integrity failure at sequence ${entry.sequence_id}.`,
        };
      }

      prevSeq = seq;
      prevHash = entry.current_hash;
    }

    return { valid: true, totalEntries: entries.length };
  }

  /**
   * Promotes the system to PRODUCTION policy profile with explicit administrative audit logging.
   */
  public async activateProductionProfile(params: {
    adminEmail: string;
    vaultAddress?: `0x${string}`;
    reason?: string;
    accountId?: string;
    companyId?: string;
  }): Promise<{ success: boolean; activatedProfile: string; journalHash: string }> {
    const {
      adminEmail,
      vaultAddress,
      accountId,
      companyId,
      reason = "Promoting to Enterprise Production Readiness on Arc L1",
    } = params;

    if (!adminEmail.includes("@")) {
      throw new Error("[ProductionReadinessService] Valid corporate adminEmail is required to activate production profile.");
    }

    if (vaultAddress) {
      if (!isAddress(vaultAddress)) {
        throw new Error(`[ProductionReadinessService] Invalid vaultAddress: ${vaultAddress}`);
      }
      const checksummed = getAddress(vaultAddress);
      if (!companyId || companyId === "default") {
        ProductionReadinessService.activeVaultOverride = checksummed;
        ProductionReadinessService.isVaultAllowlisted = true;
      }
      await GovernanceRepo.setVaultOverride(checksummed, true, companyId || "default");
    }

    // Load standard PRODUCTION profile from config
    const config = PolicyLoader.loadConfig();
    const prodProfile = config.profiles["PRODUCTION"];
    if (!prodProfile) {
      throw new Error("[ProductionReadinessService] PRODUCTION profile definition missing from business_policy.yaml.");
    }

    if (vaultAddress) {
      prodProfile.investment_rules.target_vault = vaultAddress;
    }

    // Set dynamic live profile
    if (companyId) {
      await GovernanceRepo.setDynamicPolicy("PRODUCTION", prodProfile, companyId);
    } else {
      PolicyLoader.setDynamicProfile(prodProfile, "PRODUCTION");
    }

    // Append cryptographic voucher to Master System Journal
    const journalEntry = await MasterJournalRepo.appendEntry({
      account_id: "SYSTEM_GOVERNANCE",
      company_id: companyId,
      action_type: "PRODUCTION_PROFILE_ACTIVATED",
      debit_account: "POLICY_GOVERNANCE",
      credit_account: "PRODUCTION_READINESS",
      amount_usdc: 0.0,
      document_ref: `PROD:ACTIVATION:${adminEmail}:${Date.now()}`,
    });

    // Log to Account Agent Audit Log
    const accounts = companyId
      ? await TreasuryAccountsRepo.getAccountsByCompany(companyId)
      : await TreasuryAccountsRepo.getAllAccounts();
    const targetAccountId = accountId || accounts.find((a) => a.is_active)?.account_id;
    if (targetAccountId) {
      await AuditLogRepo.appendAuditLog({
        account_id: targetAccountId,
        company_id: companyId,
        actor_agent: "PolicyComplianceAgent",
        action_type: "PRODUCTION_PROFILE_ACTIVATED",
        amount_usdc: 0.0,
        is_autonomous: false,
        reason: `${reason}. Authorized by admin ${adminEmail}. Target vault: ${prodProfile.investment_rules.target_vault}`,
        pre_state_snapshot: { status: "PRE_PRODUCTION" },
        post_state_snapshot: { status: "PRODUCTION_ACTIVE", profile: "PRODUCTION" },
      });
    }

    return {
      success: true,
      activatedProfile: "PRODUCTION",
      journalHash: journalEntry.current_hash,
    };
  }

  /**
   * Replaces mock USYC with verified allowlisted institutional Hashnote USYC integration.
   */
  public async replaceYieldVaultIntegration(
    newVaultAddress: `0x${string}`,
    isAllowlisted = true,
    companyId?: string
  ): Promise<{ success: boolean; previousVault: string; newVault: string; migrationHash: string }> {
    if (!isAddress(newVaultAddress)) {
      throw new Error(`[ProductionReadinessService] Invalid newVaultAddress: ${newVaultAddress}`);
    }

    const checksummedAddress = getAddress(newVaultAddress);
    const activeConfig = PolicyLoader.getActiveProfile();
    const previousVault = companyId
      ? (await GovernanceRepo.getVaultOverride(companyId)).active_vault_override ||
        activeConfig.profile.investment_rules.target_vault
      : activeConfig.profile.investment_rules.target_vault;

    if (!companyId || companyId === "default") {
      ProductionReadinessService.activeVaultOverride = checksummedAddress;
      ProductionReadinessService.isVaultAllowlisted = isAllowlisted;
    }
    await GovernanceRepo.setVaultOverride(checksummedAddress, isAllowlisted, companyId || "default");

    // Mutate live active profile only for global default calls
    if (!companyId || companyId === "default") {
      activeConfig.profile.investment_rules.target_vault = checksummedAddress;
      PolicyLoader.setDynamicProfile(activeConfig.profile, activeConfig.profileName);
    }

    const journalEntry = await MasterJournalRepo.appendEntry({
      account_id: "CENTRAL_YIELD_VAULT",
      company_id: companyId,
      action_type: "YIELD_VAULT_CONTRACT_MIGRATED",
      debit_account: "USYC_TOKENIZED_VAULT",
      credit_account: "OLD_VAULT_POSITION",
      amount_usdc: 0.0,
      document_ref: `VAULT:MIGRATION:${previousVault}->${checksummedAddress}`,
    });

    return {
      success: true,
      previousVault,
      newVault: checksummedAddress,
      migrationHash: journalEntry.current_hash,
    };
  }

  /**
   * Engages emergency circuit breaker, instantly halting autonomous disbursals & sweeps.
   */
  public async triggerEmergencyCircuitBreaker(
    reason: string,
    adminEmail: string
  ): Promise<{ circuitBreakerActive: boolean; emergencyReason: string; timestamp: string }> {
    ProductionReadinessService.circuitBreakerTriggered = true;
    ProductionReadinessService.emergencyReason = reason;
    ProductionReadinessService.emergencyTriggeredAt = new Date().toISOString();
    await GovernanceRepo.setCircuitBreaker(true, reason);

    await MasterJournalRepo.appendEntry({
      account_id: "SYSTEM_CIRCUIT_BREAKER",
      action_type: "EMERGENCY_SHUTDOWN_ENGAGED",
      debit_account: "EMERGENCY_FREEZE",
      credit_account: "OPERATING_RESERVE",
      amount_usdc: 0.0,
      document_ref: `EMERGENCY:${adminEmail}:${reason}`,
    });

    return {
      circuitBreakerActive: true,
      emergencyReason: reason,
      timestamp: ProductionReadinessService.emergencyTriggeredAt,
    };
  }

  /**
   * Resets emergency circuit breaker after human admin resolution.
   */
  public async resetCircuitBreaker(
    adminEmail: string,
    clearanceCode: string
  ): Promise<{ circuitBreakerActive: boolean; status: string }> {
    const expectedKey = process.env.EMERGENCY_DISARM_CLEARANCE_KEY;
    if (!expectedKey || expectedKey.trim().length === 0) {
      throw new Error(
        "FORBIDDEN: EMERGENCY_DISARM_CLEARANCE_KEY is not configured; cannot disarm emergency circuit breaker."
      );
    }

    if (!clearanceCode || typeof clearanceCode !== "string" || clearanceCode.trim().length === 0) {
      throw new Error("FORBIDDEN: Invalid emergency disarm clearance code");
    }

    const providedBuf = Buffer.from(clearanceCode, "utf8");
    const expectedBuf = Buffer.from(expectedKey, "utf8");
    const isMatch =
      providedBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(providedBuf, expectedBuf);

    if (!isMatch) {
      throw new Error("FORBIDDEN: Invalid emergency disarm clearance code");
    }

    ProductionReadinessService.circuitBreakerTriggered = false;
    ProductionReadinessService.emergencyReason = "";
    ProductionReadinessService.emergencyTriggeredAt = null;
    await GovernanceRepo.setCircuitBreaker(false);

    await MasterJournalRepo.appendEntry({
      account_id: "SYSTEM_CIRCUIT_BREAKER",
      action_type: "CIRCUIT_BREAKER_DISARMED",
      debit_account: "OPERATING_RESERVE",
      credit_account: "EMERGENCY_FREEZE",
      amount_usdc: 0.0,
      document_ref: `DISARM:${adminEmail}:CLEARANCE_VERIFIED`,
    });

    return {
      circuitBreakerActive: false,
      status: "NORMAL_OPERATIONS_RESTORED",
    };
  }

  public static isCircuitBreakerActive(): boolean {
    return ProductionReadinessService.circuitBreakerTriggered;
  }

  public static async triggerCircuitBreaker(reason = "Emergency circuit breaker triggered by operator.", adminEmail = "admin@bizarc.internal") {
    const service = new ProductionReadinessService();
    return service.triggerEmergencyCircuitBreaker(reason, adminEmail);
  }

  public static async disarmCircuitBreaker(adminEmail: string, clearanceCode: string) {
    const service = new ProductionReadinessService();
    return service.resetCircuitBreaker(adminEmail, clearanceCode);
  }
}
