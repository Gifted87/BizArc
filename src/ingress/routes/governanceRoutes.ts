import crypto from "node:crypto";
import { getAddress, isAddress } from "viem";
import type { DomainRouter, RouteContext } from "./types.js";
import { DbClient } from "../../database/dbClient.js";
import { GovernanceRepo } from "../../database/repos/governanceRepo.js";
import { AuditLogRepo } from "../../database/repos/auditLogRepo.js";
import { MasterJournalRepo } from "../../database/repos/masterJournalRepo.js";
import { TreasuryAccountsRepo } from "../../database/repos/treasuryAccountsRepo.js";
import { MathRulesQaRepo } from "../../database/repos/mathRulesQaRepo.js";
import { PolicyLoader } from "../../config/policyLoader.js";
import { ProductionReadinessService } from "../../services/productionReadinessService.js";
import type { OperatingAccountPolicy, PolicyProfile } from "../../types/policy.js";

const BLOCKED_ROLES = new Set(["VIEWER", "AUDITOR", "AUDITOR_VIEWER", ""]);
const POLICY_MUTATION_ROLES = new Set([
  "OWNER",
  "ADMIN",
  "CFO",
  "MASTER_ADMIN",
  "TREASURY_OFFICER",
]);
const ADMIN_ONLY_ROLES = new Set(["OWNER", "ADMIN", "MASTER_ADMIN"]);
const EVM_ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;

function enforcePolicyMutationRbac(ctx: RouteContext): boolean {
  const role = (ctx.auth.role || "").toUpperCase();
  if (BLOCKED_ROLES.has(role) || !POLICY_MUTATION_ROLES.has(role)) {
    ctx.sendJson(403, {
      success: false,
      error: "FORBIDDEN",
      message: "Insufficient role permissions to modify treasury policies.",
    });
    return false;
  }
  return true;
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

function cloneProfile(profile: PolicyProfile): PolicyProfile {
  return JSON.parse(JSON.stringify(profile));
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

async function loadTenantPolicy(tenantId: string): Promise<{
  profileName: string;
  profile: PolicyProfile;
  updatedAt: string;
}> {
  const dynamic = await GovernanceRepo.getDynamicPolicy(tenantId);
  if (dynamic && dynamic.profile) {
    const profile = cloneProfile(dynamic.profile as PolicyProfile);
    const updatedAt =
      (dynamic.profile as any)?.updated_at ||
      (dynamic.profile as any)?.updatedAt ||
      new Date().toISOString();
    return {
      profileName: dynamic.profileName || "DYNAMIC_TENANT",
      profile,
      updatedAt,
    };
  }

  const active = PolicyLoader.getActiveProfile();
  return {
    profileName: active.profileName,
    profile: cloneProfile(active.profile),
    updatedAt: new Date().toISOString(),
  };
}

function formatPolicyResponse(
  profileName: string,
  profile: PolicyProfile,
  updatedAt: string
) {
  const spending = profile.spending_limits || {
    daily_hard_cap_usdc: 25000,
    single_tx_human_gate_threshold_usdc: 5000,
  };
  return {
    profileName,
    spendingLimits: {
      dailyHardCapUsdc: Number(spending.daily_hard_cap_usdc ?? 0),
      singleTxHumanGateThresholdUsdc: Number(
        spending.single_tx_human_gate_threshold_usdc ?? 0
      ),
    },
    investmentRules: profile.investment_rules || {},
    declaredPolicies: profile.declared_policies || {},
    operatingAccounts: profile.operating_accounts || [],
    updatedAt,
  };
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
    account_id?: string;
  }
): Promise<void> {
  try {
    let accountId = entry.account_id;
    if (!accountId) {
      const accounts = await TreasuryAccountsRepo.getAccountsByCompany(tenantId);
      accountId =
        accounts.find((a) => a.is_active)?.account_id ||
        accounts[0]?.account_id ||
        "SYSTEM_GOVERNANCE";
    }
    await AuditLogRepo.appendAuditLog({
      account_id: accountId,
      company_id: tenantId,
      action_type: entry.action_type,
      amount_usdc: 0,
      is_autonomous: false,
      counterparty_address: entry.counterparty_address || null,
      reason: entry.reason,
      pre_state_snapshot: entry.pre_state_snapshot,
      post_state_snapshot: entry.post_state_snapshot,
      actor_agent: entry.actor_agent,
    });
  } catch {
    // Do not fail governance mutation if audit account FK is not yet seeded for tenant
  }
}

interface WaterfallAccountEntry {
  accountId: string;
  name: string;
  role: string;
  priority: number;
  minFloorUsdc: number;
  excludeFromWaterfall: boolean;
  maxBorrowRatioPct: number;
  approvalThresholdUsdc: number;
}

interface WaterfallConfig {
  accounts: WaterfallAccountEntry[];
  maxBorrowRatioPct: number;
  approvalThresholdUsdc: number;
  autoRecallEnabled: boolean;
}

async function buildWaterfallConfig(
  tenantId: string,
  profile: PolicyProfile
): Promise<WaterfallConfig> {
  const saved = (profile.declared_policies as any)?.waterfall_config as
    | Partial<WaterfallConfig>
    | undefined;
  const defaultApprovalThreshold = Number(
    profile.spending_limits?.single_tx_human_gate_threshold_usdc ?? 5000
  );
  const defaultAutoRecall = Boolean(
    profile.investment_rules?.auto_recall_enabled ?? true
  );

  if (saved && Array.isArray(saved.accounts) && saved.accounts.length > 0) {
    return {
      accounts: saved.accounts.map((acc, idx) => ({
        accountId: String(acc.accountId),
        name: String(acc.name || acc.accountId),
        role: String(acc.role || "OPEX"),
        priority: Number.isFinite(Number(acc.priority)) ? Number(acc.priority) : idx + 1,
        minFloorUsdc: Number.isFinite(Number(acc.minFloorUsdc)) ? Number(acc.minFloorUsdc) : 0,
        excludeFromWaterfall: Boolean(acc.excludeFromWaterfall),
        maxBorrowRatioPct: Number.isFinite(Number(acc.maxBorrowRatioPct))
          ? Number(acc.maxBorrowRatioPct)
          : Number(saved.maxBorrowRatioPct ?? 50),
        approvalThresholdUsdc: Number.isFinite(Number(acc.approvalThresholdUsdc))
          ? Number(acc.approvalThresholdUsdc)
          : Number(saved.approvalThresholdUsdc ?? defaultApprovalThreshold),
      })),
      maxBorrowRatioPct: Number(saved.maxBorrowRatioPct ?? 50),
      approvalThresholdUsdc: Number(saved.approvalThresholdUsdc ?? defaultApprovalThreshold),
      autoRecallEnabled:
        saved.autoRecallEnabled !== undefined
          ? Boolean(saved.autoRecallEnabled)
          : defaultAutoRecall,
    };
  }

  let dbAccounts: Awaited<ReturnType<typeof TreasuryAccountsRepo.getAccountsByCompany>> = [];
  try {
    dbAccounts = await TreasuryAccountsRepo.getAccountsByCompany(tenantId);
  } catch {
    dbAccounts = [];
  }

  const policyAccountMap = new Map<string, OperatingAccountPolicy>();
  for (const op of profile.operating_accounts || []) {
    policyAccountMap.set(op.account_id, op);
  }

  const derivedAccounts: WaterfallAccountEntry[] = [];
  if (dbAccounts.length > 0) {
    dbAccounts.forEach((acc, idx) => {
      const pol = policyAccountMap.get(acc.account_id);
      const isPayroll = String(acc.role || "").toUpperCase() === "PAYROLL";
      derivedAccounts.push({
        accountId: acc.account_id,
        name: acc.name,
        role: acc.role,
        priority: idx + 1,
        minFloorUsdc: Number(acc.min_operating_floor_usdc ?? pol?.min_floor_usdc ?? 0),
        excludeFromWaterfall: Boolean(
          acc.exclude_from_waterfall ?? pol?.exclude_from_waterfall_draws ?? isPayroll
        ),
        maxBorrowRatioPct: isPayroll ? 0 : 50,
        approvalThresholdUsdc: Number(
          acc.per_tx_cap_usdc ?? pol?.per_tx_cap_usdc ?? defaultApprovalThreshold
        ),
      });
    });
  } else {
    (profile.operating_accounts || []).forEach((op, idx) => {
      const isPayroll = String(op.role || "").toUpperCase() === "PAYROLL";
      derivedAccounts.push({
        accountId: op.account_id,
        name: op.name,
        role: op.role,
        priority: idx + 1,
        minFloorUsdc: Number(op.min_floor_usdc ?? 0),
        excludeFromWaterfall: Boolean(op.exclude_from_waterfall_draws ?? isPayroll),
        maxBorrowRatioPct: isPayroll ? 0 : 50,
        approvalThresholdUsdc: Number(op.per_tx_cap_usdc ?? defaultApprovalThreshold),
      });
    });
  }

  return {
    accounts: derivedAccounts,
    maxBorrowRatioPct: 50,
    approvalThresholdUsdc: defaultApprovalThreshold,
    autoRecallEnabled: defaultAutoRecall,
  };
}

export const governanceRoutes: DomainRouter = async (
  ctx: RouteContext
): Promise<boolean> => {
  const { pathname, method } = ctx;
  const tenantId =
    ctx.tenantId ||
    ctx.auth.tenant?.tenant_id ||
    ctx.auth.session?.companyId ||
    "default_org";

  // 1. GET /api/policies
  if (pathname === "/api/policies" && method === "GET") {
    try {
      const { profileName, profile, updatedAt } = await loadTenantPolicy(tenantId);
      ctx.sendJson(200, {
        success: true,
        data: formatPolicyResponse(profileName, profile, updatedAt),
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "POLICY_LOAD_FAILED",
        message: err?.message || "Failed to load tenant policies.",
      });
    }
    return true;
  }

  // 2. PUT /api/policies
  if (pathname === "/api/policies" && method === "PUT") {
    if (!enforcePolicyMutationRbac(ctx)) return true;

    const body = await safeParseBody<Record<string, any>>(ctx);
    if (!body) return true;

    try {
      const current = await loadTenantPolicy(tenantId);
      const beforeSnapshot = formatPolicyResponse(
        current.profileName,
        current.profile,
        current.updatedAt
      );

      const merged = cloneProfile(current.profile);
      const nextProfileName =
        typeof body.profileName === "string" && body.profileName.trim().length > 0
          ? body.profileName.trim()
          : current.profileName;

      // Spending limits update & validation
      const spInput = body.spendingLimits || body.spending_limits;
      if (spInput && typeof spInput === "object") {
        const rawDaily =
          spInput.dailyHardCapUsdc ?? spInput.daily_hard_cap_usdc;
        const rawGate =
          spInput.singleTxHumanGateThresholdUsdc ??
          spInput.single_tx_human_gate_threshold_usdc;

        if (rawDaily !== undefined) {
          const val = Number(rawDaily);
          if (!Number.isFinite(val) || val < 0) {
            ctx.sendJson(400, {
              success: false,
              error: "INVALID_SPENDING_LIMIT",
              message: "dailyHardCapUsdc must be a finite number >= 0.",
            });
            return true;
          }
          merged.spending_limits.daily_hard_cap_usdc = val;
        }

        if (rawGate !== undefined) {
          const val = Number(rawGate);
          if (!Number.isFinite(val) || val < 0) {
            ctx.sendJson(400, {
              success: false,
              error: "INVALID_SPENDING_LIMIT",
              message: "singleTxHumanGateThresholdUsdc must be a finite number >= 0.",
            });
            return true;
          }
          merged.spending_limits.single_tx_human_gate_threshold_usdc = val;
        }

        if (
          merged.spending_limits.daily_hard_cap_usdc > 0 &&
          merged.spending_limits.single_tx_human_gate_threshold_usdc >
            merged.spending_limits.daily_hard_cap_usdc
        ) {
          ctx.sendJson(400, {
            success: false,
            error: "INVALID_SPENDING_LIMIT",
            message:
              "singleTxHumanGateThresholdUsdc cannot exceed dailyHardCapUsdc.",
          });
          return true;
        }
      }

      // Investment rules merge
      const invInput = body.investmentRules || body.investment_rules;
      if (invInput && typeof invInput === "object") {
        const numericFields = [
          "max_company_allocation_ratio",
          "min_sweep_amount_usdc",
          "invest_hysteresis_band_usdc",
          "recall_hysteresis_band_usdc",
          "debounce_window_ms",
          "min_action_cooldown_seconds",
          "redemption_lead_time_seconds",
        ] as const;

        for (const field of numericFields) {
          if (invInput[field] !== undefined) {
            const val = Number(invInput[field]);
            if (!Number.isFinite(val) || val < 0) {
              ctx.sendJson(400, {
                success: false,
                error: "INVALID_INVESTMENT_RULE",
                message: `investmentRules.${field} must be a finite number >= 0.`,
              });
              return true;
            }
          }
        }

        merged.investment_rules = {
          ...merged.investment_rules,
          ...invInput,
        };
      }

      // Declared policies merge
      const dpInput = body.declaredPolicies || body.declared_policies;
      if (dpInput && typeof dpInput === "object") {
        merged.declared_policies = {
          ...(merged.declared_policies || {}),
          ...dpInput,
        };
      }

      // Approval thresholds merge
      if (body.approvalThresholds && typeof body.approvalThresholds === "object") {
        for (const [k, v] of Object.entries(body.approvalThresholds)) {
          const num = Number(v);
          if (!Number.isFinite(num) || num < 0) {
            ctx.sendJson(400, {
              success: false,
              error: "INVALID_APPROVAL_THRESHOLD",
              message: `approvalThresholds.${k} must be a finite number >= 0.`,
            });
            return true;
          }
        }
        merged.declared_policies = {
          ...(merged.declared_policies || {}),
          approval_thresholds: {
            ...((merged.declared_policies as any)?.approval_thresholds || {}),
            ...body.approvalThresholds,
          },
        } as any;
      }

      const updatedAt = new Date().toISOString();
      (merged as any).updated_at = updatedAt;

      await GovernanceRepo.setDynamicPolicy(nextProfileName, merged, tenantId);
      const afterSnapshot = formatPolicyResponse(nextProfileName, merged, updatedAt);

      await safeAppendAuditLog(tenantId, {
        action_type: "POLICY_UPDATED",
        reason: `Policy profile '${nextProfileName}' updated by ${getActorLabel(ctx)}`,
        actor_agent: getActorLabel(ctx),
        pre_state_snapshot: beforeSnapshot,
        post_state_snapshot: afterSnapshot,
      });

      ctx.sendJson(200, {
        success: true,
        data: afterSnapshot,
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "POLICY_UPDATE_FAILED",
        message: err?.message || "Failed to update tenant policies.",
      });
    }
    return true;
  }

  // 3. GET /api/policies/waterfall
  if (pathname === "/api/policies/waterfall" && method === "GET") {
    try {
      const { profile } = await loadTenantPolicy(tenantId);
      const waterfall = await buildWaterfallConfig(tenantId, profile);
      ctx.sendJson(200, {
        success: true,
        data: waterfall,
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "WATERFALL_LOAD_FAILED",
        message: err?.message || "Failed to load liquidity waterfall policy.",
      });
    }
    return true;
  }

  // 4. PUT /api/policies/waterfall
  if (pathname === "/api/policies/waterfall" && method === "PUT") {
    if (!enforcePolicyMutationRbac(ctx)) return true;

    const body = await safeParseBody<Record<string, any>>(ctx);
    if (!body) return true;

    try {
      const current = await loadTenantPolicy(tenantId);
      const beforeWaterfall = await buildWaterfallConfig(tenantId, current.profile);

      const maxBorrowRatioPct =
        body.maxBorrowRatioPct !== undefined
          ? Number(body.maxBorrowRatioPct)
          : beforeWaterfall.maxBorrowRatioPct;
      if (!Number.isFinite(maxBorrowRatioPct) || maxBorrowRatioPct < 0 || maxBorrowRatioPct > 100) {
        ctx.sendJson(400, {
          success: false,
          error: "INVALID_WATERFALL_CONFIG",
          message: "maxBorrowRatioPct must be a finite number between 0 and 100.",
        });
        return true;
      }

      const approvalThresholdUsdc =
        body.approvalThresholdUsdc !== undefined
          ? Number(body.approvalThresholdUsdc)
          : beforeWaterfall.approvalThresholdUsdc;
      if (!Number.isFinite(approvalThresholdUsdc) || approvalThresholdUsdc < 0) {
        ctx.sendJson(400, {
          success: false,
          error: "INVALID_WATERFALL_CONFIG",
          message: "approvalThresholdUsdc must be a finite number >= 0.",
        });
        return true;
      }

      const autoRecallEnabled =
        body.autoRecallEnabled !== undefined
          ? Boolean(body.autoRecallEnabled)
          : beforeWaterfall.autoRecallEnabled;

      let updatedAccounts = beforeWaterfall.accounts;
      if (body.accounts !== undefined) {
        if (!Array.isArray(body.accounts)) {
          ctx.sendJson(400, {
            success: false,
            error: "INVALID_WATERFALL_CONFIG",
            message: "accounts must be an array.",
          });
          return true;
        }
        updatedAccounts = [];
        for (let i = 0; i < body.accounts.length; i++) {
          const item = body.accounts[i];
          if (!item || typeof item.accountId !== "string" || !item.accountId.trim()) {
            ctx.sendJson(400, {
              success: false,
              error: "INVALID_WATERFALL_CONFIG",
              message: `accounts[${i}].accountId must be a non-empty string.`,
            });
            return true;
          }
          const minFloorUsdc = Number(item.minFloorUsdc ?? 0);
          const priority = Number(item.priority ?? i + 1);
          const itemMaxBorrow = Number(item.maxBorrowRatioPct ?? maxBorrowRatioPct);
          const itemApproval = Number(item.approvalThresholdUsdc ?? approvalThresholdUsdc);

          if (
            !Number.isFinite(minFloorUsdc) ||
            minFloorUsdc < 0 ||
            !Number.isFinite(priority) ||
            priority < 0 ||
            !Number.isFinite(itemMaxBorrow) ||
            itemMaxBorrow < 0 ||
            itemMaxBorrow > 100 ||
            !Number.isFinite(itemApproval) ||
            itemApproval < 0
          ) {
            ctx.sendJson(400, {
              success: false,
              error: "INVALID_WATERFALL_CONFIG",
              message: `accounts[${i}] contains invalid numeric waterfall limits.`,
            });
            return true;
          }

          updatedAccounts.push({
            accountId: item.accountId.trim(),
            name: String(item.name || item.accountId.trim()),
            role: String(item.role || "OPEX"),
            priority,
            minFloorUsdc,
            excludeFromWaterfall: Boolean(item.excludeFromWaterfall),
            maxBorrowRatioPct: itemMaxBorrow,
            approvalThresholdUsdc: itemApproval,
          });
        }
        updatedAccounts.sort((a, b) => a.priority - b.priority);
      }

      const updatedWaterfall: WaterfallConfig = {
        accounts: updatedAccounts,
        maxBorrowRatioPct,
        approvalThresholdUsdc,
        autoRecallEnabled,
      };

      const merged = cloneProfile(current.profile);
      merged.declared_policies = {
        ...(merged.declared_policies || {}),
        waterfall_config: updatedWaterfall,
      } as any;
      if (merged.investment_rules) {
        merged.investment_rules.auto_recall_enabled = autoRecallEnabled;
      }
      (merged as any).updated_at = new Date().toISOString();

      await GovernanceRepo.setDynamicPolicy(current.profileName, merged, tenantId);

      await safeAppendAuditLog(tenantId, {
        action_type: "WATERFALL_POLICY_UPDATED",
        reason: `Liquidity waterfall policy updated by ${getActorLabel(ctx)}`,
        actor_agent: getActorLabel(ctx),
        pre_state_snapshot: beforeWaterfall,
        post_state_snapshot: updatedWaterfall,
      });

      ctx.sendJson(200, {
        success: true,
        data: updatedWaterfall,
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "WATERFALL_UPDATE_FAILED",
        message: err?.message || "Failed to update liquidity waterfall policy.",
      });
    }
    return true;
  }

  // 5. GET /api/governance/readiness
  if (pathname === "/api/governance/readiness" && method === "GET") {
    try {
      const readinessService = new ProductionReadinessService();
      const [report, govState, tenantVault] = await Promise.all([
        readinessService.auditProductionReadiness(tenantId),
        GovernanceRepo.getGovernanceState(),
        GovernanceRepo.getVaultOverride(tenantId),
      ]);

      const circuitBreaker = {
        active: Boolean(govState.circuit_breaker_active),
        reason: govState.emergency_reason ?? null,
        triggeredAt: govState.emergency_triggered_at
          ? new Date(govState.emergency_triggered_at).toISOString()
          : null,
      };

      const vaultOverride = {
        address: tenantVault.active_vault_override ?? null,
        isAllowlisted: Boolean(tenantVault.is_vault_allowlisted),
      };

      ctx.sendJson(200, {
        success: true,
        data: {
          ...report,
          circuitBreaker,
          vaultOverride,
        },
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "READINESS_AUDIT_FAILED",
        message: err?.message || "Failed to audit production readiness.",
      });
    }
    return true;
  }

  // 6. POST /api/governance/readiness/promote
  if (pathname === "/api/governance/readiness/promote" && method === "POST") {
    if (!enforceAdminRbac(ctx, "promote production readiness profile")) return true;

    const body = await safeParseBody<{
      targetProfile?: "PRODUCTION" | "PRODUCTION_TESTNET";
      force?: boolean;
      rationale?: string;
    }>(ctx);
    if (!body) return true;

    try {
      const targetProfile = body.targetProfile || "PRODUCTION";
      if (targetProfile !== "PRODUCTION" && targetProfile !== "PRODUCTION_TESTNET") {
        ctx.sendJson(400, {
          success: false,
          error: "INVALID_TARGET_PROFILE",
          message: "targetProfile must be 'PRODUCTION' or 'PRODUCTION_TESTNET'.",
        });
        return true;
      }

      const force = Boolean(body.force);
      const rationale =
        typeof body.rationale === "string" && body.rationale.trim().length > 0
          ? body.rationale.trim()
          : `Promoted to ${targetProfile} by ${getActorLabel(ctx)}`;

      const readinessService = new ProductionReadinessService();
      const report = await readinessService.auditProductionReadiness(tenantId);

      if (!report.overallReady && !force) {
        ctx.sendJson(400, {
          success: false,
          error: "READINESS_CHECK_FAILED",
          message: "Blocking readiness issues exist",
          data: {
            blockingIssues: report.blockingIssues,
            overallScore: report.overallScore,
          },
        });
        return true;
      }

      const current = await loadTenantPolicy(tenantId);
      let nextProfile: PolicyProfile;
      try {
        const config = PolicyLoader.loadConfig();
        const template = config.profiles[targetProfile];
        nextProfile = template ? cloneProfile(template) : cloneProfile(current.profile);
      } catch {
        nextProfile = cloneProfile(current.profile);
      }

      const promotedAt = new Date().toISOString();
      (nextProfile as any).updated_at = promotedAt;

      await GovernanceRepo.setDynamicPolicy(targetProfile, nextProfile, tenantId);

      await safeAppendAuditLog(tenantId, {
        action_type: "READINESS_PROMOTED",
        reason: `${rationale}${force ? " (FORCED)" : ""}`,
        actor_agent: getActorLabel(ctx),
        pre_state_snapshot: {
          profileName: current.profileName,
          overallScore: report.overallScore,
          overallReady: report.overallReady,
        },
        post_state_snapshot: {
          profileName: targetProfile,
          promotedAt,
          forced: force,
        },
      });

      try {
        await MasterJournalRepo.appendEntry({
          account_id: "SYSTEM_GOVERNANCE",
          company_id: tenantId,
          action_type: "PRODUCTION_PROFILE_ACTIVATED",
          debit_account: "POLICY_GOVERNANCE",
          credit_account: "PRODUCTION_READINESS",
          amount_usdc: 0,
          document_ref: `PROD:PROMOTE:${targetProfile}:${getActorLabel(ctx)}:${Date.now()}`,
        });
      } catch {
        // Journal append is best-effort if DB schema/lock fails
      }

      ctx.sendJson(200, {
        success: true,
        data: {
          promotedTo: targetProfile,
          promotedAt,
          overallScore: report.overallScore,
          forced: force,
        },
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "READINESS_PROMOTE_FAILED",
        message: err?.message || "Failed to promote readiness profile.",
      });
    }
    return true;
  }

  // 7. POST /api/governance/usyc-vault/override
  if (pathname === "/api/governance/usyc-vault/override" && method === "POST") {
    if (!enforceAdminRbac(ctx, "override USYC yield vault contract")) return true;

    const body = await safeParseBody<{
      vaultAddress?: string;
      isAllowlisted?: boolean;
      reason?: string;
    }>(ctx);
    if (!body) return true;

    try {
      const rawAddress = typeof body.vaultAddress === "string" ? body.vaultAddress.trim() : "";
      const reason = typeof body.reason === "string" ? body.reason.trim() : "";

      if (!rawAddress || !EVM_ADDRESS_REGEX.test(rawAddress) || !isAddress(rawAddress)) {
        ctx.sendJson(400, {
          success: false,
          error: "INVALID_VAULT_ADDRESS",
          message: "vaultAddress must be a valid 0x 40-hex-character EVM address.",
        });
        return true;
      }

      if (!reason) {
        ctx.sendJson(400, {
          success: false,
          error: "MISSING_REASON",
          message: "A non-empty reason is required for USYC vault contract override.",
        });
        return true;
      }

      const checksummedAddress = getAddress(rawAddress);
      const isAllowlisted = Boolean(body.isAllowlisted ?? true);
      const prevVaultState = await GovernanceRepo.getVaultOverride(tenantId);

      await GovernanceRepo.setVaultOverride(checksummedAddress, isAllowlisted, tenantId);
      const updatedAt = new Date().toISOString();

      await safeAppendAuditLog(tenantId, {
        action_type: "USYC_VAULT_OVERRIDE",
        reason,
        actor_agent: getActorLabel(ctx),
        counterparty_address: checksummedAddress,
        pre_state_snapshot: {
          activeVaultOverride: prevVaultState.active_vault_override,
          isVaultAllowlisted: prevVaultState.is_vault_allowlisted,
        },
        post_state_snapshot: {
          activeVaultOverride: checksummedAddress,
          isVaultAllowlisted: isAllowlisted,
          updatedAt,
        },
      });

      try {
        await MasterJournalRepo.appendEntry({
          account_id: "CENTRAL_YIELD_VAULT",
          company_id: tenantId,
          action_type: "YIELD_VAULT_CONTRACT_MIGRATED",
          debit_account: "USYC_TOKENIZED_VAULT",
          credit_account: "OLD_VAULT_POSITION",
          amount_usdc: 0,
          document_ref: `VAULT:OVERRIDE:${prevVaultState.active_vault_override || "DEFAULT"}->${checksummedAddress}:${Date.now()}`,
        });
      } catch {
        // Best-effort journal entry
      }

      ctx.sendJson(200, {
        success: true,
        data: {
          activeVaultOverride: checksummedAddress,
          isVaultAllowlisted: isAllowlisted,
          updatedAt,
        },
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "VAULT_OVERRIDE_FAILED",
        message: err?.message || "Failed to set USYC vault override.",
      });
    }
    return true;
  }

  // 8. GET /api/governance/enforcer/rules
  if (pathname === "/api/governance/enforcer/rules" && method === "GET") {
    try {
      const { profileName, profile } = await loadTenantPolicy(tenantId);
      const spending = profile.spending_limits || {
        daily_hard_cap_usdc: 25000,
        single_tx_human_gate_threshold_usdc: 5000,
      };
      const inv = profile.investment_rules;
      const tolerances = profile.declared_policies?.anomaly_tolerances || {};
      const maxPriceHikePct = Number(tolerances.max_price_hike_percentage ?? 15);
      const requireThreeWayMatch = tolerances.require_three_way_match ?? true;
      const flagUnregisteredVendors = tolerances.flag_unregistered_vendors ?? true;

      const minFloors = (profile.operating_accounts || []).map((a) => Number(a.min_floor_usdc ?? 0));
      const lowestFloor = minFloors.length > 0 ? Math.min(...minFloors) : 500;

      const rules: Array<{
        ruleId: string;
        tier: "TIER_A_MATH" | "TIER_B_POLICY";
        category: string;
        name: string;
        description: string;
        threshold: string;
        action: "ALLOW" | "ESCALATE" | "DENY";
        isActive: boolean;
      }> = [
        {
          ruleId: "TIER_A_CIRCUIT_BREAKER",
          tier: "TIER_A_MATH",
          category: "OPERATIONAL_SAFETY",
          name: "Emergency Circuit Breaker",
          description: "Halts all autonomous disbursals and sweeps while emergency circuit breaker is active.",
          threshold: "circuit_breaker_active === true",
          action: "DENY",
          isActive: true,
        },
        {
          ruleId: "TIER_A_DAILY_HARD_CAP",
          tier: "TIER_A_MATH",
          category: "SPENDING_LIMITS",
          name: "Daily Hard Spending Cap",
          description: "Hard ceiling on cumulative daily outflows in USDC across treasury operations.",
          threshold: `$${Number(spending.daily_hard_cap_usdc).toLocaleString("en-US")} USDC`,
          action: "DENY",
          isActive: true,
        },
        {
          ruleId: "TIER_A_SINGLE_TX_HUMAN_GATE",
          tier: "TIER_A_MATH",
          category: "SPENDING_LIMITS",
          name: "Single-Transaction Human Gate",
          description: "Requires human CFO/Owner approval for any single transaction exceeding threshold.",
          threshold: `$${Number(spending.single_tx_human_gate_threshold_usdc).toLocaleString("en-US")} USDC`,
          action: "ESCALATE",
          isActive: true,
        },
        {
          ruleId: "TIER_A_PAYROLL_WATERFALL_PROTECTION",
          tier: "TIER_A_MATH",
          category: "LIQUIDITY_WATERFALL",
          name: "Payroll Waterfall Protection",
          description: "Prevents automated waterfall draws or yield sweeps from protected PAYROLL accounts.",
          threshold: "exclude_from_waterfall_draws === true",
          action: "DENY",
          isActive: true,
        },
        {
          ruleId: "TIER_A_MIN_OPERATING_FLOOR",
          tier: "TIER_A_MATH",
          category: "SOLVENCY",
          name: "Minimum Operating Floor Guard",
          description: "Blocks autonomous sweeps that would drop an operating account below its minimum floor.",
          threshold: `>= $${lowestFloor.toLocaleString("en-US")} USDC`,
          action: "DENY",
          isActive: true,
        },
        {
          ruleId: "TIER_A_MAX_VAULT_ALLOCATION",
          tier: "TIER_A_MATH",
          category: "INVESTMENT_RULES",
          name: "Maximum Yield Vault Allocation Ratio",
          description: "Caps company-wide USYC yield vault allocation to preserve liquid operating reserves.",
          threshold: `${Math.round(Number(inv?.max_company_allocation_ratio ?? 0.6) * 100)}% max allocation`,
          action: "DENY",
          isActive: true,
        },
        {
          ruleId: "TIER_B_THREE_WAY_MATCH",
          tier: "TIER_B_POLICY",
          category: "COMPLIANCE",
          name: "Three-Way Match Verification",
          description: "Requires PO, receipt, and invoice three-way match for disbursals above $1,000 USDC.",
          threshold: "> $1,000 USDC without 3-way match",
          action: "ESCALATE",
          isActive: Boolean(requireThreeWayMatch),
        },
        {
          ruleId: "TIER_B_STEALTH_PRICE_CREEP",
          tier: "TIER_B_POLICY",
          category: "ANOMALY_TOLERANCE",
          name: "Stealth Price-Creep Tolerance",
          description: "Escalates vendor invoices whose price increase exceeds declared tolerance percentage.",
          threshold: `> ${maxPriceHikePct}% price hike`,
          action: "ESCALATE",
          isActive: true,
        },
        {
          ruleId: "TIER_B_UNREGISTERED_VENDOR",
          tier: "TIER_B_POLICY",
          category: "VENDOR_SECURITY",
          name: "Unverified Vendor Escalation",
          description: "Escalates payouts to unregistered or unverified counterparty addresses (Rule 3 defense).",
          threshold: "vendorVerified === false",
          action: "ESCALATE",
          isActive: Boolean(flagUnregisteredVendors),
        },
      ];

      for (const custom of profile.declared_policies?.custom_rules || []) {
        rules.push({
          ruleId: custom.rule_id,
          tier: "TIER_B_POLICY",
          category: custom.category,
          name: custom.description,
          description: custom.instruction,
          threshold: "Custom Declared Directive",
          action: "ESCALATE",
          isActive: Boolean(custom.is_active),
        });
      }

      ctx.sendJson(200, {
        success: true,
        data: {
          profileName,
          rules,
        },
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "ENFORCER_RULES_FAILED",
        message: err?.message || "Failed to load enforcer rules.",
      });
    }
    return true;
  }

  // 9. POST /api/governance/enforcer/simulate
  if (pathname === "/api/governance/enforcer/simulate" && method === "POST") {
    const body = await safeParseBody<{
      actionType?: string;
      accountId?: string;
      amountUsdc?: string | number;
      recipientAddress?: string;
      vendorVerified?: boolean;
      hasThreeWayMatch?: boolean;
      priceIncreasePct?: number;
      declaredReason?: string;
    }>(ctx);
    if (!body) return true;

    try {
      const actionType = String(body.actionType || "DISBURSAL").toUpperCase();
      const amountUsdc = Number(body.amountUsdc);

      const [{ profile }, govState] = await Promise.all([
        loadTenantPolicy(tenantId),
        GovernanceRepo.getGovernanceState(),
      ]);

      const spending = profile.spending_limits || {
        daily_hard_cap_usdc: 25000,
        single_tx_human_gate_threshold_usdc: 5000,
      };
      const tolerances = profile.declared_policies?.anomaly_tolerances || {};
      const maxPriceHikePct = Number(tolerances.max_price_hike_percentage ?? 15);
      const requireThreeWayMatch = tolerances.require_three_way_match ?? true;
      const flagUnregisteredVendors = tolerances.flag_unregistered_vendors ?? true;

      const matchedRules: Array<{
        ruleId: string;
        name: string;
        outcome: "PASS" | "WARN" | "TRIGGERED";
        detail: string;
      }> = [];

      let decision: "ALLOW" | "DENY" | "ESCALATE" = "ALLOW";
      const denyReasons: string[] = [];
      const escalateReasons: string[] = [];

      // 1. Circuit breaker
      if (govState.circuit_breaker_active) {
        decision = "DENY";
        const detail = `Emergency circuit breaker is active: ${govState.emergency_reason || "Manual halt"}.`;
        denyReasons.push(detail);
        matchedRules.push({
          ruleId: "TIER_A_CIRCUIT_BREAKER",
          name: "Emergency Circuit Breaker",
          outcome: "TRIGGERED",
          detail,
        });
      } else {
        matchedRules.push({
          ruleId: "TIER_A_CIRCUIT_BREAKER",
          name: "Emergency Circuit Breaker",
          outcome: "PASS",
          detail: "Circuit breaker is disarmed.",
        });
      }

      // 2. Positive finite amount check
      if (!Number.isFinite(amountUsdc) || amountUsdc <= 0) {
        decision = "DENY";
        const detail = `Amount must be a positive finite USDC value (received: ${body.amountUsdc}).`;
        denyReasons.push(detail);
        matchedRules.push({
          ruleId: "TIER_A_POSITIVE_AMOUNT",
          name: "Positive Amount Guard",
          outcome: "TRIGGERED",
          detail,
        });
      } else {
        matchedRules.push({
          ruleId: "TIER_A_POSITIVE_AMOUNT",
          name: "Positive Amount Guard",
          outcome: "PASS",
          detail: `Validated amount $${amountUsdc.toFixed(2)} USDC.`,
        });
      }

      // 3. Payroll waterfall protection
      if (body.accountId) {
        const opAcc = (profile.operating_accounts || []).find(
          (a) => a.account_id === body.accountId
        );
        let isPayrollProtected =
          opAcc?.role?.toUpperCase() === "PAYROLL" ||
          Boolean(opAcc?.exclude_from_waterfall_draws);

        if (!isPayrollProtected) {
          try {
            const dbAcc = await TreasuryAccountsRepo.getAccountByIdAndCompany(
              body.accountId,
              tenantId
            );
            if (
              dbAcc &&
              (dbAcc.role.toUpperCase() === "PAYROLL" || dbAcc.exclude_from_waterfall)
            ) {
              isPayrollProtected = true;
            }
          } catch {
            // ignore DB lookup failure
          }
        }

        const isWaterfallAction =
          actionType.includes("WATERFALL") ||
          actionType.includes("BORROW") ||
          actionType.includes("SWEEP");

        if (isPayrollProtected && isWaterfallAction) {
          decision = "DENY";
          const detail = `Account '${body.accountId}' is protected from ${actionType} draws (Payroll/Waterfall exclusion).`;
          denyReasons.push(detail);
          matchedRules.push({
            ruleId: "TIER_A_PAYROLL_WATERFALL_PROTECTION",
            name: "Payroll Waterfall Protection",
            outcome: "TRIGGERED",
            detail,
          });
        } else {
          matchedRules.push({
            ruleId: "TIER_A_PAYROLL_WATERFALL_PROTECTION",
            name: "Payroll Waterfall Protection",
            outcome: "PASS",
            detail: `Account '${body.accountId}' permitted for ${actionType}.`,
          });
        }
      }

      // 4. Daily hard cap
      const dailyCap = Number(spending.daily_hard_cap_usdc);
      if (Number.isFinite(amountUsdc) && amountUsdc > dailyCap) {
        decision = "DENY";
        const detail = `Amount $${amountUsdc.toFixed(2)} exceeds daily hard cap of $${dailyCap.toFixed(2)} USDC.`;
        denyReasons.push(detail);
        matchedRules.push({
          ruleId: "TIER_A_DAILY_HARD_CAP",
          name: "Daily Hard Spending Cap",
          outcome: "TRIGGERED",
          detail,
        });
      } else {
        matchedRules.push({
          ruleId: "TIER_A_DAILY_HARD_CAP",
          name: "Daily Hard Spending Cap",
          outcome: "PASS",
          detail: `Within daily hard cap ($${dailyCap.toFixed(2)} USDC).`,
        });
      }

      // 5. Single-tx human gate
      const humanGate = Number(spending.single_tx_human_gate_threshold_usdc);
      if (Number.isFinite(amountUsdc) && amountUsdc > humanGate) {
        if (decision !== "DENY") decision = "ESCALATE";
        const detail = `Amount $${amountUsdc.toFixed(2)} exceeds single-tx human gate threshold of $${humanGate.toFixed(2)} USDC.`;
        escalateReasons.push(detail);
        matchedRules.push({
          ruleId: "TIER_A_SINGLE_TX_HUMAN_GATE",
          name: "Single-Transaction Human Gate",
          outcome: "WARN",
          detail,
        });
      } else {
        matchedRules.push({
          ruleId: "TIER_A_SINGLE_TX_HUMAN_GATE",
          name: "Single-Transaction Human Gate",
          outcome: "PASS",
          detail: `Within autonomous single-tx threshold ($${humanGate.toFixed(2)} USDC).`,
        });
      }

      // 6. Unverified vendor check
      if (flagUnregisteredVendors && body.vendorVerified === false) {
        if (decision !== "DENY") decision = "ESCALATE";
        const detail = "Recipient vendor is not verified in Vendor Master Registry.";
        escalateReasons.push(detail);
        matchedRules.push({
          ruleId: "TIER_B_UNREGISTERED_VENDOR",
          name: "Unverified Vendor Escalation",
          outcome: "WARN",
          detail,
        });
      } else {
        matchedRules.push({
          ruleId: "TIER_B_UNREGISTERED_VENDOR",
          name: "Unverified Vendor Escalation",
          outcome: "PASS",
          detail: "Vendor verification requirement satisfied.",
        });
      }

      // 7. Three-way match over $1,000
      if (
        requireThreeWayMatch &&
        body.hasThreeWayMatch === false &&
        Number.isFinite(amountUsdc) &&
        amountUsdc > 1000
      ) {
        if (decision !== "DENY") decision = "ESCALATE";
        const detail = "Disbursal over $1,000 USDC is missing three-way match verification.";
        escalateReasons.push(detail);
        matchedRules.push({
          ruleId: "TIER_B_THREE_WAY_MATCH",
          name: "Three-Way Match Verification",
          outcome: "WARN",
          detail,
        });
      } else {
        matchedRules.push({
          ruleId: "TIER_B_THREE_WAY_MATCH",
          name: "Three-Way Match Verification",
          outcome: "PASS",
          detail: "Three-way match policy satisfied.",
        });
      }

      // 8. Price-creep tolerance
      if (
        body.priceIncreasePct !== undefined &&
        Number.isFinite(Number(body.priceIncreasePct)) &&
        Number(body.priceIncreasePct) > maxPriceHikePct
      ) {
        if (decision !== "DENY") decision = "ESCALATE";
        const detail = `Price increase of ${Number(body.priceIncreasePct)}% exceeds max tolerance of ${maxPriceHikePct}%.`;
        escalateReasons.push(detail);
        matchedRules.push({
          ruleId: "TIER_B_STEALTH_PRICE_CREEP",
          name: "Stealth Price-Creep Tolerance",
          outcome: "WARN",
          detail,
        });
      } else {
        matchedRules.push({
          ruleId: "TIER_B_STEALTH_PRICE_CREEP",
          name: "Stealth Price-Creep Tolerance",
          outcome: "PASS",
          detail: `Price delta within ${maxPriceHikePct}% tolerance.`,
        });
      }

      const reason =
        decision === "DENY"
          ? denyReasons.join(" ")
          : decision === "ESCALATE"
            ? escalateReasons.join(" ")
            : "All Tier A mathematical guards and Tier B policy rules passed.";

      ctx.sendJson(200, {
        success: true,
        data: {
          decision,
          reason,
          matchedRules,
          evaluatedAt: new Date().toISOString(),
        },
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "ENFORCER_SIMULATE_FAILED",
        message: err?.message || "Failed to simulate policy enforcement.",
      });
    }
    return true;
  }

  // 10. GET /api/governance/qa-history
  if (pathname === "/api/governance/qa-history" && method === "GET") {
    try {
      const limitParam = Number(ctx.url.searchParams.get("limit") || 100);
      const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(Math.floor(limitParam), 250) : 100;

      let qaResponses: Awaited<ReturnType<typeof MathRulesQaRepo.getResponsesByCompany>> = [];
      try {
        qaResponses = await MathRulesQaRepo.getResponsesByCompany(tenantId);
      } catch {
        qaResponses = [];
      }

      let auditHistory: Array<{
        logId: string;
        accountId: string;
        actionType: string;
        actorAgent: string;
        reason: string;
        amountUsdc: number;
        timestamp: string;
        postStateSnapshot: Record<string, any>;
      }> = [];
      try {
        const res = await DbClient.query<{
          log_id: string;
          account_id: string;
          action_type: string;
          actor_agent: string;
          reason: string;
          amount_usdc: string | number;
          timestamp: Date;
          post_state_snapshot: Record<string, any>;
        }>(
          `SELECT log_id, account_id, action_type, actor_agent, reason, amount_usdc, timestamp, post_state_snapshot
           FROM account_agent_audit_log
           WHERE company_id = $1
             AND (
               action_type ILIKE '%ENFORCER%'
               OR action_type ILIKE '%QA%'
               OR action_type ILIKE '%VERIF%'
               OR action_type ILIKE '%READINESS%'
               OR action_type ILIKE '%POLICY%'
               OR action_type ILIKE '%CLEARANCE%'
             )
           ORDER BY timestamp DESC
           LIMIT $2;`,
          [tenantId, limit]
        );
        auditHistory = res.rows.map((r) => ({
          logId: String(r.log_id),
          accountId: r.account_id,
          actionType: r.action_type,
          actorAgent: r.actor_agent,
          reason: r.reason,
          amountUsdc: Number(r.amount_usdc ?? 0),
          timestamp: r.timestamp ? new Date(r.timestamp).toISOString() : new Date().toISOString(),
          postStateSnapshot: r.post_state_snapshot || {},
        }));
      } catch {
        auditHistory = [];
      }

      ctx.sendJson(200, {
        success: true,
        data: {
          tenantId,
          qaResponses,
          auditHistory,
          totalCount: qaResponses.length + auditHistory.length,
        },
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "QA_HISTORY_FAILED",
        message: err?.message || "Failed to retrieve governance QA history.",
      });
    }
    return true;
  }

  // 11. GET /api/governance/clearance-codes & POST /api/governance/clearance-codes
  if (pathname === "/api/governance/clearance-codes" && (method === "GET" || method === "POST")) {
    if (!enforceAdminRbac(ctx, "manage governance clearance codes")) return true;

    interface StoredClearanceCode {
      codeId: string;
      codeHash: string;
      maskedPreview: string;
      purpose: string;
      issuedBy: string;
      issuedAt: string;
      expiresAt: string;
      used: boolean;
      usedAt: string | null;
    }

    const clearanceKey = `clearance:${tenantId}`;

    if (method === "GET") {
      try {
        const stored = await GovernanceRepo.getDynamicPolicy(clearanceKey);
        const rawList: StoredClearanceCode[] = Array.isArray(stored?.profile)
          ? (stored.profile as StoredClearanceCode[])
          : [];
        const nowMs = Date.now();

        const codes = rawList.map((item) => {
          const expiresMs = new Date(item.expiresAt).getTime();
          const expired = Number.isFinite(expiresMs) && expiresMs <= nowMs;
          return {
            codeId: item.codeId,
            maskedPreview: item.maskedPreview,
            purpose: item.purpose,
            issuedBy: item.issuedBy,
            issuedAt: item.issuedAt,
            expiresAt: item.expiresAt,
            used: Boolean(item.used),
            usedAt: item.usedAt ?? null,
            expired,
            active: !item.used && !expired,
          };
        });

        let complianceCodes: Array<{
          maskedPreview: string;
          accountId: string;
          actionType: string;
          amountUsdc: number;
          issuedAt: string;
          expiresAt: string;
          used: boolean;
          expired: boolean;
        }> = [];
        try {
          const res = await DbClient.query<{
            code: string;
            account_id: string;
            action_type: string;
            amount_usdc: string | number;
            issued_at: Date;
            expires_at: Date;
            is_consumed: boolean;
          }>(
            `SELECT c.code, c.account_id, c.action_type, c.amount_usdc, c.issued_at, c.expires_at, c.is_consumed
             FROM compliance_clearance_codes c
             INNER JOIN treasury_accounts ta ON ta.account_id = c.account_id
             WHERE ta.company_id = $1
             ORDER BY c.issued_at DESC
             LIMIT 50;`,
            [tenantId]
          );
          complianceCodes = res.rows.map((r) => {
            const codeStr = String(r.code || "");
            const maskedPreview =
              codeStr.length > 8
                ? `${codeStr.slice(0, 6)}••••${codeStr.slice(-4)}`
                : "••••••••";
            const expiresMs = new Date(r.expires_at).getTime();
            return {
              maskedPreview,
              accountId: r.account_id,
              actionType: r.action_type,
              amountUsdc: Number(r.amount_usdc ?? 0),
              issuedAt: new Date(r.issued_at).toISOString(),
              expiresAt: new Date(r.expires_at).toISOString(),
              used: Boolean(r.is_consumed),
              expired: Number.isFinite(expiresMs) && expiresMs <= nowMs,
            };
          });
        } catch {
          complianceCodes = [];
        }

        ctx.sendJson(200, {
          success: true,
          data: {
            tenantId,
            codes,
            complianceCodes,
            activeCount: codes.filter((c) => c.active).length,
          },
        });
      } catch (err: any) {
        ctx.sendJson(500, {
          success: false,
          error: "CLEARANCE_CODES_LOAD_FAILED",
          message: err?.message || "Failed to list governance clearance codes.",
        });
      }
      return true;
    }

    // POST /api/governance/clearance-codes
    const body = await safeParseBody<{ purpose?: string; ttlSeconds?: number }>(ctx);
    if (!body) return true;

    try {

      const purpose =
        typeof body.purpose === "string" && body.purpose.trim().length > 0
          ? body.purpose.trim().slice(0, 128)
          : "CIRCUIT_BREAKER_DISARM";
      const rawTtl = body.ttlSeconds !== undefined ? Number(body.ttlSeconds) : 3600;
      if (!Number.isFinite(rawTtl) || rawTtl < 60 || rawTtl > 86400) {
        ctx.sendJson(400, {
          success: false,
          error: "INVALID_TTL",
          message: "ttlSeconds must be a finite number between 60 and 86400.",
        });
        return true;
      }
      const ttlSeconds = Math.floor(rawTtl);

      const rawToken = crypto.randomBytes(16).toString("hex").toUpperCase();
      const plaintextCode = `BIZARC-CLR-${rawToken}`;
      const codeHash = crypto.createHash("sha256").update(plaintextCode).digest("hex");
      const maskedPreview = `BIZARC-CLR-••••${rawToken.slice(-4)}`;
      const codeId = `CLR_${crypto.randomBytes(6).toString("hex").toUpperCase()}`;
      const issuedBy = getActorLabel(ctx);
      const issuedAt = new Date().toISOString();
      const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();

      const stored = await GovernanceRepo.getDynamicPolicy(clearanceKey);
      const existing: StoredClearanceCode[] = Array.isArray(stored?.profile)
        ? (stored.profile as StoredClearanceCode[])
        : [];

      const record: StoredClearanceCode = {
        codeId,
        codeHash,
        maskedPreview,
        purpose,
        issuedBy,
        issuedAt,
        expiresAt,
        used: false,
        usedAt: null,
      };

      const nextList = [record, ...existing].slice(0, 50);
      await GovernanceRepo.setDynamicPolicy("CLEARANCE_CODES", nextList, clearanceKey);

      await safeAppendAuditLog(tenantId, {
        action_type: "CLEARANCE_CODE_ISSUED",
        reason: `One-time clearance code ${maskedPreview} issued for ${purpose} by ${issuedBy}`,
        actor_agent: issuedBy,
        pre_state_snapshot: { existingCount: existing.length },
        post_state_snapshot: {
          codeId,
          maskedPreview,
          purpose,
          expiresAt,
        },
      });

      ctx.sendJson(201, {
        success: true,
        data: {
          codeId,
          code: plaintextCode,
          maskedPreview,
          purpose,
          issuedBy,
          issuedAt,
          expiresAt,
          used: false,
          notice: "Store this clearance code securely; it will not be shown again.",
        },
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "CLEARANCE_CODE_ISSUE_FAILED",
        message: err?.message || "Failed to issue governance clearance code.",
      });
    }
    return true;
  }

  // 12. GET /api/governance/idempotency
  if (pathname === "/api/governance/idempotency" && method === "GET") {
    try {
      const limitParam = Number(ctx.url.searchParams.get("limit") || 100);
      const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(Math.floor(limitParam), 250) : 100;

      let records: Array<{
        idempotencyKey: string;
        rail: string | null;
        actorAgent: string | null;
        status: string;
        createdAt: string;
        expiresAt: string | null;
      }> = [];

      try {
        const res = await DbClient.query<{
          idempotency_key: string;
          rail: string | null;
          actor_agent: string | null;
          status: string;
          created_at: Date;
          expires_at: Date | null;
        }>(
          `SELECT idempotency_key, rail, actor_agent, status, created_at, expires_at
           FROM idempotency_records
           WHERE idempotency_key = $1
              OR strpos(idempotency_key, $1 || ':') = 1
              OR response_payload->>'companyId' = $1
              OR response_payload->>'tenantId' = $1
              OR response_payload->>'company_id' = $1
              OR response_payload->>'accountId' IN (
                SELECT account_id FROM treasury_accounts WHERE company_id = $1
              )
           ORDER BY created_at DESC
           LIMIT $2;`,
          [tenantId, limit]
        );
        records = res.rows.map((r) => ({
          idempotencyKey: r.idempotency_key,
          rail: r.rail,
          actorAgent: r.actor_agent,
          status: r.status,
          createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
          expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null,
        }));
      } catch {
        records = [];
      }

      ctx.sendJson(200, {
        success: true,
        data: {
          tenantId,
          records,
          totalCount: records.length,
        },
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "IDEMPOTENCY_LIST_FAILED",
        message: err?.message || "Failed to retrieve idempotency records.",
      });
    }
    return true;
  }

  // 13. GET /api/ops/locks
  if (pathname === "/api/ops/locks" && method === "GET") {
    try {
      let accountLocks: Array<{
        accountId: string;
        accountName: string;
        lockedAt: string;
        expiresAt: string;
        reason: string | null;
      }> = [];
      try {
        const res = await DbClient.query<{
          account_id: string;
          name: string;
          locked_at: Date;
          expires_at: Date;
          reason: string | null;
        }>(
          `SELECT al.account_id, ta.name, al.locked_at, al.expires_at, al.reason
           FROM account_locks al
           INNER JOIN treasury_accounts ta ON ta.account_id = al.account_id
           WHERE ta.company_id = $1 AND al.expires_at > NOW()
           ORDER BY al.locked_at DESC;`,
          [tenantId]
        );
        accountLocks = res.rows.map((r) => ({
          accountId: r.account_id,
          accountName: r.name,
          lockedAt: new Date(r.locked_at).toISOString(),
          expiresAt: new Date(r.expires_at).toISOString(),
          reason: r.reason ?? null,
        }));
      } catch {
        accountLocks = [];
      }

      let vendorChangeLocks: Array<{
        vendorId: string;
        name: string;
        verifiedPayoutAddress: string | null;
        verifiedByAdmin: string;
        lastVerifiedAt: string;
        changeLock: boolean;
      }> = [];
      try {
        const res = await DbClient.query<{
          vendor_id: string;
          name: string;
          verified_payout_address: string | null;
          verified_by_admin: string;
          last_verified_at: Date;
          change_lock: boolean;
        }>(
          `SELECT vendor_id, name, verified_payout_address, verified_by_admin, last_verified_at, change_lock
           FROM vendor_master_registry
           WHERE company_id = $1 AND change_lock = TRUE
           ORDER BY vendor_id ASC;`,
          [tenantId]
        );
        vendorChangeLocks = res.rows.map((r) => ({
          vendorId: r.vendor_id,
          name: r.name,
          verifiedPayoutAddress: r.verified_payout_address ?? null,
          verifiedByAdmin: r.verified_by_admin,
          lastVerifiedAt: r.last_verified_at ? new Date(r.last_verified_at).toISOString() : new Date().toISOString(),
          changeLock: Boolean(r.change_lock),
        }));
      } catch {
        vendorChangeLocks = [];
      }

      ctx.sendJson(200, {
        success: true,
        data: {
          tenantId,
          accountLocks,
          vendorChangeLocks,
          activeAccountLocksCount: accountLocks.length,
          lockedVendorsCount: vendorChangeLocks.length,
        },
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "OPS_LOCKS_FAILED",
        message: err?.message || "Failed to retrieve operational locks.",
      });
    }
    return true;
  }

  return false;
};
