import crypto from "node:crypto";
import { keccak256, stringToHex } from "viem";
import type { DomainRouter, RouteContext } from "./types.js";
import { DbClient } from "../../database/dbClient.js";
import {
  MathRulesQAEngine,
  type AnswerEvaluationResult,
  type QuestionCategory,
} from "../../services/mathRulesQAEngine.js";
import { MathRulesQaRepo } from "../../database/repos/mathRulesQaRepo.js";
import { WizardSessionRepo, type WizardSessionRecord } from "../../database/repos/wizardSessionRepo.js";
import { CompanyProfileRepo } from "../../database/repos/companyProfileRepo.js";
import { GovernanceRepo } from "../../database/repos/governanceRepo.js";
import { TenantRepo } from "../../database/repos/tenantRepo.js";
import {
  TreasuryAccountsRepo,
  type TreasuryAccountRecord,
} from "../../database/repos/treasuryAccountsRepo.js";
import { LiabilityRepo } from "../../database/repos/liabilityRepo.js";
import { VendorMasterRepo } from "../../database/repos/vendorMasterRepo.js";
import { VendorBankRepo } from "../../database/repos/vendorBankRepo.js";
import {
  VendorPaymentPreferenceRepo,
  type PaymentRailType,
} from "../../database/repos/vendorPaymentPreferenceRepo.js";
import { DynamicRecordsService } from "../../records/dynamicRecordsService.js";
import { AccountManagementService } from "../../services/accountManagementService.js";
import { AccountFundingService } from "../../services/accountFundingService.js";
import { OnboardingWizardService } from "../../services/onboardingWizardService.js";
import { CircleWalletService } from "../../foundation/wallets/circleWalletService.js";
import { getLlmRuntimeConfig, llmEngine, runWithLlmTenantContext } from "../../llm/llmEngine.js";
import type { LiabilityCategory } from "../../types/accounts.js";

const ALLOWED_MUTATION_ROLES = new Set([
  "OWNER",
  "CFO",
  "ADMIN",
  "TREASURY_OFFICER",
  "MASTER_ADMIN",
  "OPERATOR",
  "API_SERVICE",
]);
const BLOCKED_ROLES = new Set(["AUDITOR_VIEWER", "AUDITOR", "VIEWER"]);

const VALID_RAILS = new Set([
  "DISBURSAL_VAULT",
  "MODULAR_SESSION_KEY",
  "ERC3009_AUTHORIZATION",
  "GATEWAY_X402",
  "FIAT_PAYOUT",
]);

const DEFAULT_DYNAMIC_RECORDS = new DynamicRecordsService();
const FALLBACK_ACCOUNT_SERVICE = new AccountManagementService({
  dynamicRecords: DEFAULT_DYNAMIC_RECORDS,
});
const FALLBACK_FUNDING_SERVICE = new AccountFundingService({
  dynamicRecords: DEFAULT_DYNAMIC_RECORDS,
});
const FALLBACK_WIZARD_SERVICE = new OnboardingWizardService();
const CIRCLE_WALLETS = new CircleWalletService();

const SECTION_META: Record<
  QuestionCategory,
  { id: QuestionCategory; title: string; description: string; scope: "org" | "account" | "liability" }
> = {
  GENERAL_MATH: {
    id: "GENERAL_MATH",
    scope: "org",
    title: "Organization Runway & Liquidity Posture",
    description: "Runway horizon, baseline monthly operating expenses, revenue volatility, and safety margin.",
  },
  INVESTMENT_MATH: {
    id: "INVESTMENT_MATH",
    scope: "org",
    title: "Automated Yield Treasury Policy",
    description: "Target USYC allocation ceiling, minimum sweep size, and liquidity recall buffers.",
  },
  ACCOUNT_MATH: {
    id: "ACCOUNT_MATH",
    scope: "account",
    title: "Operating Account Caps & Floors",
    description: "Configured inside each account's creation and edit workflow.",
  },
  LIABILITY_MATH: {
    id: "LIABILITY_MATH",
    scope: "liability",
    title: "Liability & Invoice Automation Math",
    description: "Configured inside each liability's creation and edit workflow.",
  },
};

function enforceMutationRbac(ctx: RouteContext): boolean {
  const normalizedRole = (ctx.auth.role || "").toUpperCase();
  if (BLOCKED_ROLES.has(normalizedRole) || !ALLOWED_MUTATION_ROLES.has(normalizedRole)) {
    ctx.sendJson(403, {
      success: false,
      error: "FORBIDDEN",
      message: "Read-only or unauthorized role is not permitted to perform onboarding mutations.",
    });
    return false;
  }
  return true;
}

function getAccountService(ctx: RouteContext): AccountManagementService {
  return ctx.accountManagementService ?? FALLBACK_ACCOUNT_SERVICE;
}

function getFundingService(ctx: RouteContext): AccountFundingService {
  return ctx.accountFundingService ?? FALLBACK_FUNDING_SERVICE;
}

function roundUsdc(val: number): number {
  return Math.round(val * 1_000_000) / 1_000_000;
}

function isValidHexAddress(val: unknown): val is `0x${string}` {
  return typeof val === "string" && /^0x[a-fA-F0-9]{40}$/.test(val.trim());
}

function slugifyId(prefix: string, raw: string, maxLen = 48): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, Math.max(8, maxLen - prefix.length - 6));
  const suffix = crypto.randomBytes(2).toString("hex");
  return `${prefix}_${cleaned || "item"}_${suffix}`.slice(0, maxLen);
}

function normalizeAnswersInput(
  raw: Record<string, any> | Array<{ questionId: string; answer: any }> | undefined
): Array<{ questionId: string; answer: any }> {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.filter(
      (item) =>
        item &&
        typeof item.questionId === "string" &&
        item.questionId.trim().length > 0 &&
        item.answer !== undefined &&
        item.answer !== null &&
        item.answer !== ""
    );
  }
  if (typeof raw === "object") {
    return Object.entries(raw)
      .filter(([, val]) => val !== undefined && val !== null && val !== "")
      .map(([questionId, answer]) => ({ questionId, answer }));
  }
  return [];
}

async function getOrCreateWizardSession(
  ctx: RouteContext,
  tenantId: string,
  entryPath: "MANUAL" | "GOOGLE_WORKSPACE" | "MICROSOFT_365" | "ODOO" | "ERPNEXT" = "MANUAL"
): Promise<WizardSessionRecord> {
  const existing = await WizardSessionRepo.getSessionsByCompany(tenantId);
  const active =
    existing.find((s) => s.status === "IN_PROGRESS" || s.status === "DRAFT_READY") || existing[0];
  if (active) {
    return active;
  }

  const tenant = await TenantRepo.getTenantById(tenantId).catch(() => null);
  const companyName = tenant?.legal_name || tenant?.name || ctx.auth.tenant?.name || "";
  const adminEmail = ctx.auth.user?.email || undefined;
  const sessionId = `wiz_${tenantId.slice(0, 24)}_${Date.now()}`;

  return WizardSessionRepo.createSession({
    sessionId,
    companyId: tenantId,
    entryPath,
    totalSteps: 5,
    initialDraft: {
      step1_profile: {
        companyName,
        jurisdiction: tenant?.country || "US",
        reportingCurrency: "USD",
        adminEmail,
      },
    },
  });
}

async function syncWizardAccountsAndLiabilities(
  tenantId: string,
  session: WizardSessionRecord
): Promise<WizardSessionRecord> {
  const accounts = (await TreasuryAccountsRepo.getAccountsByCompany(tenantId)).filter(
    (a) => a.is_active !== false
  );
  const liabilities = await LiabilityRepo.getLiabilitiesByCompany(tenantId);

  const nextDraft = {
    ...(session.draft_payload || {}),
    step4_accounts: accounts.map((a) => ({
      accountId: a.account_id,
      name: a.name,
      role: a.role,
      walletAddress: a.wallet_address,
      minOperatingFloorUsdc: a.min_operating_floor_usdc,
      safetyBufferRatio: a.safety_buffer_ratio,
      perTxCapUsdc: a.per_tx_cap_usdc,
      dailyCapUsdc: a.daily_cap_usdc,
      weeklyCapUsdc: a.weekly_cap_usdc,
      monthlyCapUsdc: a.monthly_cap_usdc,
      authorizedCategories: a.authorized_categories || [],
      maxAutonomousSweepUsdc: a.max_autonomous_sweep_usdc ?? 0,
      excludeFromWaterfall: Boolean(a.exclude_from_waterfall),
      accountDeclaredPolicies: a.account_declared_policies || {},
    })),
    step5_liabilities: liabilities
      .filter((l) => l.status !== "CANCELLED")
      .map((l) => ({
        liabilityId: l.liability_id,
        accountId: l.account_id,
        vendorId: l.vendor_id,
        title: l.title,
        category: l.category,
        amountUsdc: l.amount_usdc,
        dueDate: l.due_date ? new Date(l.due_date).toISOString() : null,
        frequencyCron: l.frequency_cron,
        payoutAddress: l.payout_address,
        preferredPaymentRail: l.preferred_payment_rail || "DISBURSAL_VAULT",
        preferredSubMethod: l.payment_sub_method || null,
        paymentRailConfig: l.payment_rail_config || {},
        disbursalRules: l.disbursal_rules || {},
      })),
  };

  return WizardSessionRepo.updateStepDraft({
    sessionId: session.session_id,
    currentStep: session.current_step,
    draftPayload: nextDraft,
    status: accounts.length > 0 && session.status === "IN_PROGRESS" ? "DRAFT_READY" : session.status,
  });
}

async function enrichAccountForOnboarding(
  acc: TreasuryAccountRecord,
  fundingService: AccountFundingService
) {
  let liquidUsdc = "0.000000";
  let investedUsyc = "0.000000";
  let availableUsdc = "0.000000";
  try {
    const trip = await DEFAULT_DYNAMIC_RECORDS.getTripartiteBalance(acc.account_id);
    liquidUsdc = trip.liquidCashUsdc;
    investedUsyc = trip.investedYieldUsdc;
    availableUsdc = trip.availableBalanceUsdc;
  } catch {
    // Zero balances on newly opened account
  }

  let fundingOptions = null;
  try {
    fundingOptions = await fundingService.getFundingOptions(acc.account_id);
  } catch {
    fundingOptions = null;
  }

  return {
    accountId: acc.account_id,
    companyId: acc.company_id,
    name: acc.name,
    role: acc.role,
    walletAddress: acc.wallet_address,
    chainId: acc.chain_id,
    minOperatingFloorUsdc: Number(acc.min_operating_floor_usdc ?? 0),
    safetyBufferRatio: Number(acc.safety_buffer_ratio ?? 1.2),
    perTxCapUsdc: Number(acc.per_tx_cap_usdc ?? 0),
    dailyCapUsdc: Number(acc.daily_cap_usdc ?? 0),
    weeklyCapUsdc: Number(acc.weekly_cap_usdc ?? 0),
    monthlyCapUsdc: Number(acc.monthly_cap_usdc ?? 0),
    allowYieldSweep:
      acc.account_declared_policies?.allowYieldSweep !== undefined
        ? Boolean(acc.account_declared_policies.allowYieldSweep)
        : Number(acc.max_autonomous_sweep_usdc ?? 0) > 0,
    maxAutonomousSweepUsdc: Number(acc.max_autonomous_sweep_usdc ?? 0),
    excludeFromWaterfall: Boolean(acc.exclude_from_waterfall),
    authorizedCategories: acc.authorized_categories || [],
    accountDeclaredPolicies: acc.account_declared_policies || {},
    liquidUsdc,
    investedUsyc,
    availableUsdc,
    fundingOptions,
  };
}

export const onboardingRouter: DomainRouter = async (ctx: RouteContext): Promise<boolean> => {
  const { pathname, method, tenantId, url, parseBody, sendJson } = ctx;
  const fundingService = getFundingService(ctx);
  const accountService = getAccountService(ctx);

  // --------------------------------------------------------------------------
  // 1. GET /api/onboarding/session — Full Postgres-backed onboarding workspace state
  // --------------------------------------------------------------------------
  if (method === "GET" && pathname === "/api/onboarding/session") {
    try {
      const session = await getOrCreateWizardSession(ctx, tenantId);
      const [profile, tenant, rawAccounts, rawLiabilities, vendors, dynPolicy, vaultOverride] =
        await Promise.all([
          CompanyProfileRepo.getProfileById(tenantId).catch(() => null),
          TenantRepo.getTenantById(tenantId).catch(() => null),
          TreasuryAccountsRepo.getAccountsByCompany(tenantId).catch(() => []),
          LiabilityRepo.getLiabilitiesByCompany(tenantId).catch(() => []),
          VendorMasterRepo.getAllVendors(tenantId).catch(() => []),
          GovernanceRepo.getDynamicPolicy(`TENANT_${tenantId}`).catch(() => null),
          GovernanceRepo.getVaultOverride(tenantId).catch(() => ({
            active_vault_override: null,
            is_vault_allowlisted: false,
          })),
        ]);

      const activeAccounts = rawAccounts.filter((a) => a.is_active !== false);
      const accounts = await Promise.all(
        activeAccounts.map((acc) => enrichAccountForOnboarding(acc, fundingService))
      );

      const liabilities = rawLiabilities
        .filter((l) => l.status !== "CANCELLED")
        .map((l) => ({
          liabilityId: l.liability_id,
          companyId: l.company_id,
          accountId: l.account_id,
          vendorId: l.vendor_id,
          title: l.title,
          category: l.category,
          amountUsdc: Number(l.amount_usdc),
          dueDate: l.due_date ? new Date(l.due_date).toISOString() : null,
          frequencyCron: l.frequency_cron || null,
          payoutAddress: l.payout_address || null,
          status: l.status,
          preferredPaymentRail: l.preferred_payment_rail || "DISBURSAL_VAULT",
          preferredSubMethod: l.payment_sub_method || null,
          paymentRailConfig: l.payment_rail_config || {},
          disbursalRules: l.disbursal_rules || {},
        }));

      const step1Draft = session.draft_payload?.step1_profile || {};
      const declaredPolicies = profile?.inferred_policies?.declaredPolicies || {};
      const mathRules = profile?.inferred_policies?.mathematicalRules || {};
      const orgPolicy = dynPolicy?.profile || {};

      sendJson(200, {
        success: true,
        companyId: tenantId,
        session: {
          sessionId: session.session_id,
          currentStep: session.current_step,
          totalSteps: session.total_steps,
          entryPath: session.entry_path,
          completedSteps: session.completed_steps || [],
          status: session.status,
          draftPayload: session.draft_payload || {},
        },
        profile: {
          companyName: profile?.company_name || step1Draft.companyName || tenant?.name || "",
          businessType: step1Draft.businessType || orgPolicy.businessType || "LLC",
          taxId: step1Draft.taxId || "",
          jurisdiction: step1Draft.jurisdiction || tenant?.country || "US",
          reportingCurrency: step1Draft.reportingCurrency || "USD",
          businessDescription: profile?.business_description || step1Draft.businessDescription || "",
          entryPath: session.entry_path || "MANUAL",
          activationStatus: profile?.activation_status || "PENDING_ACTIVATION",
          approverWallet: declaredPolicies.approverWallet || step1Draft.approverWallet || "",
          connectedApps: profile?.connected_apps || [],
        },
        orgPolicies: {
          monthlyOperatingBurnUsdc:
            mathRules.monthlyOperatingBurnUsdc ?? orgPolicy.monthlyOperatingBurnUsdc ?? 0,
          minRunwayMonths: mathRules.minRunwayMonths ?? orgPolicy.minRunwayMonths ?? 3,
          revenueVolatility:
            step1Draft.revenueVolatility || orgPolicy.revenueVolatility || "MEDIUM",
          cashSafetyBufferMultiplier:
            mathRules.cashSafetyBufferMultiplier ?? orgPolicy.cashSafetyBufferMultiplier ?? 1.2,
          maxYieldAllocationPct:
            mathRules.maxYieldAllocationPct ?? orgPolicy.maxYieldAllocationPct ?? 80,
          minSweepThresholdUsdc:
            mathRules.minSweepThresholdUsdc ?? orgPolicy.minSweepThresholdUsdc ?? 50,
          hysteresisBandUsdc:
            mathRules.hysteresisBandUsdc ?? orgPolicy.hysteresisBandUsdc ?? 25,
          autoSweepEnabled:
            orgPolicy.autoSweepEnabled !== undefined ? Boolean(orgPolicy.autoSweepEnabled) : true,
          autoRecallEnabled:
            orgPolicy.autoRecallEnabled !== undefined ? Boolean(orgPolicy.autoRecallEnabled) : true,
        },
        accounts,
        liabilities,
        vendors: vendors.map((v) => ({
          vendorId: v.vendor_id,
          name: v.name,
          verifiedPayoutAddress: v.verified_payout_address || null,
          changeLock: Boolean(v.change_lock),
        })),
        circleConfigured: CIRCLE_WALLETS.isConfigured(),
        vaultConfig: {
          vaultAddress:
            vaultOverride.active_vault_override ||
            process.env.CENTRAL_TREASURY_VAULT_ADDRESS ||
            null,
          usycContractAddress: process.env.USYC_CONTRACT_ADDRESS || null,
          disbursalVaultAddress: process.env.DISBURSAL_VAULT_ADDRESS || null,
          vaultAllowlisted: Boolean(vaultOverride.is_vault_allowlisted),
          vaultRegistered:
            Boolean(declaredPolicies.vaultRegistered) ||
            Boolean(vaultOverride.is_vault_allowlisted),
          chainId: Number(process.env.ARC_CHAIN_ID || 5042002),
          chainName: process.env.ARC_NETWORK || "Arc Testnet",
        },
      });
      return true;
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "ONBOARDING_SESSION_LOAD_FAILED",
        message: err?.message || "Failed to load onboarding state.",
      });
      return true;
    }
  }

  // --------------------------------------------------------------------------
  // 2. GET /api/onboarding/questions?scope=org|account|liability|all
  // --------------------------------------------------------------------------
  if (method === "GET" && pathname === "/api/onboarding/questions") {
    const scope = (url.searchParams.get("scope") || "all").toLowerCase();
    const qaEngine = MathRulesQAEngine.getInstance();
    const allQuestions = qaEngine.getAllQuestions();

    const allowedCategoriesByScope: Record<string, QuestionCategory[]> = {
      org: ["GENERAL_MATH", "INVESTMENT_MATH"],
      account: ["ACCOUNT_MATH"],
      liability: ["LIABILITY_MATH"],
      all: ["GENERAL_MATH", "ACCOUNT_MATH", "LIABILITY_MATH", "INVESTMENT_MATH"],
    };
    const categories = allowedCategoriesByScope[scope] || allowedCategoriesByScope.all;

    const questions = allQuestions
      .filter((q) => categories.includes(q.category))
      .map((q) => ({
        questionId: q.questionId,
        category: q.category,
        scope: SECTION_META[q.category].scope,
        questionText: q.questionText,
        helpText: q.helpText,
        responseType: q.responseType,
        options: q.options,
        defaultValue: q.defaultValue,
        derivedParameterName: q.derivedParameterName,
        formulaDescription: q.formulaDescription,
      }));

    const sections = categories.map((cat) => {
      const meta = SECTION_META[cat];
      const sectionQuestions = questions.filter((q) => q.category === cat);
      return {
        id: meta.id,
        scope: meta.scope,
        title: meta.title,
        description: meta.description,
        count: sectionQuestions.length,
        questions: sectionQuestions,
      };
    });

    sendJson(200, {
      success: true,
      scope,
      totalCount: questions.length,
      sections,
      questions,
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // 3. POST /api/onboarding/profile — Step 1 Organization & Treasury Posture
  // --------------------------------------------------------------------------
  if (method === "POST" && pathname === "/api/onboarding/profile") {
    if (!enforceMutationRbac(ctx)) return true;

    const body = await parseBody<Record<string, any>>();
    if (!body || typeof body !== "object") {
      sendJson(400, { success: false, error: "INVALID_BODY", message: "Request body must be a JSON object." });
      return true;
    }

    const companyName = String(body.companyName || body.company_name || "").trim();
    if (!companyName) {
      sendJson(400, {
        success: false,
        error: "VALIDATION_ERROR",
        message: "Business or organization name is required.",
      });
      return true;
    }

    const monthlyBurn = Number(body.monthlyOperatingBurnUsdc ?? 0);
    const minRunwayMonths = Number(body.minRunwayMonths ?? 3);
    const safetyMultiplier = Number(body.cashSafetyBufferMultiplier ?? 1.2);
    const maxYieldPct = Number(body.maxYieldAllocationPct ?? 80);
    const minSweepUsdc = Number(body.minSweepThresholdUsdc ?? 50);
    const hysteresisUsdc = Number(body.hysteresisBandUsdc ?? 25);

    if (!Number.isFinite(monthlyBurn) || monthlyBurn < 0) {
      sendJson(400, { success: false, error: "VALIDATION_ERROR", message: "Monthly operating burn cannot be negative." });
      return true;
    }
    if (!Number.isFinite(minRunwayMonths) || minRunwayMonths < 1 || minRunwayMonths > 24) {
      sendJson(400, { success: false, error: "VALIDATION_ERROR", message: "Runway target must be between 1 and 24 months." });
      return true;
    }
    if (!Number.isFinite(safetyMultiplier) || safetyMultiplier < 1.0 || safetyMultiplier > 3.0) {
      sendJson(400, { success: false, error: "VALIDATION_ERROR", message: "Safety buffer multiplier must be between 1.0 and 3.0." });
      return true;
    }
    if (!Number.isFinite(maxYieldPct) || maxYieldPct < 0 || maxYieldPct > 95) {
      sendJson(400, { success: false, error: "VALIDATION_ERROR", message: "Max USYC yield allocation must be between 0% and 95%." });
      return true;
    }

    try {
      const existingProfile = await CompanyProfileRepo.getProfileById(tenantId).catch(() => null);
      const validPaths = new Set(["MANUAL", "GOOGLE_WORKSPACE", "MICROSOFT_365", "ODOO", "ERPNEXT"]);
      const entryPath = validPaths.has(String(body.entryPath || "").toUpperCase())
        ? (String(body.entryPath).toUpperCase() as
            | "MANUAL"
            | "GOOGLE_WORKSPACE"
            | "MICROSOFT_365"
            | "ODOO"
            | "ERPNEXT")
        : "MANUAL";

      const mathematicalRules = {
        ...(existingProfile?.inferred_policies?.mathematicalRules || {}),
        monthlyOperatingBurnUsdc: roundUsdc(monthlyBurn),
        minRunwayMonths,
        revenueVolatility: String(body.revenueVolatility || "MEDIUM").toUpperCase(),
        cashSafetyBufferMultiplier: roundUsdc(safetyMultiplier),
        maxYieldAllocationPct: roundUsdc(maxYieldPct),
        usycYieldSweepRatio: roundUsdc(maxYieldPct / 100),
        minSweepThresholdUsdc: roundUsdc(Math.max(0, minSweepUsdc)),
        hysteresisBandUsdc: roundUsdc(Math.max(0, hysteresisUsdc)),
        autoSweepEnabled: body.autoSweepEnabled !== undefined ? Boolean(body.autoSweepEnabled) : true,
        autoRecallEnabled: body.autoRecallEnabled !== undefined ? Boolean(body.autoRecallEnabled) : true,
      };

      const profile = await CompanyProfileRepo.upsertProfile({
        company_id: tenantId,
        company_name: companyName,
        business_description:
          typeof body.businessDescription === "string" && body.businessDescription.trim()
            ? body.businessDescription.trim()
            : existingProfile?.business_description,
        connected_apps: existingProfile?.connected_apps || (entryPath === "MANUAL" ? [] : [entryPath]),
        discovered_cost_centers: existingProfile?.discovered_cost_centers || [],
        inferred_policies: {
          mathematicalRules,
          declaredPolicies: {
            ...(existingProfile?.inferred_policies?.declaredPolicies || {}),
            businessType: String(body.businessType || "LLC"),
            taxId: typeof body.taxId === "string" ? body.taxId.trim() : "",
            jurisdiction: String(body.jurisdiction || "US"),
            reportingCurrency: String(body.reportingCurrency || "USD"),
          },
        },
        activation_status: existingProfile?.activation_status || "PENDING_ACTIVATION",
      });

      await GovernanceRepo.setDynamicPolicy(
        `TENANT_${tenantId}`,
        {
          businessType: String(body.businessType || "LLC"),
          ...mathematicalRules,
        },
        tenantId
      );

      await MathRulesQaRepo.recordBatch([
        {
          company_id: tenantId,
          category: "GENERAL_MATH",
          question_id: "GM_MONTHLY_BURN",
          question_text: "Estimated 30-day operating expenses (USDC)",
          user_answer: String(monthlyBurn),
          derived_parameter_name: "monthlyOperatingBurnUsdc",
          derived_value: roundUsdc(monthlyBurn),
        },
        {
          company_id: tenantId,
          category: "GENERAL_MATH",
          question_id: "GM_RUNWAY_MONTHS",
          question_text: "Minimum liquid runway target (months)",
          user_answer: String(minRunwayMonths),
          derived_parameter_name: "minRunwayMonths",
          derived_value: minRunwayMonths,
        },
        {
          company_id: tenantId,
          category: "INVESTMENT_MATH",
          question_id: "IM_USYC_SWEEP_RATIO",
          question_text: "Maximum USYC yield allocation (%)",
          user_answer: String(maxYieldPct),
          derived_parameter_name: "usycYieldSweepRatio",
          derived_value: roundUsdc(maxYieldPct / 100),
        },
      ]).catch(() => {});

      const session = await getOrCreateWizardSession(ctx, tenantId, entryPath);
      const updatedDraft = {
        ...(session.draft_payload || {}),
        step1_profile: {
          ...(session.draft_payload?.step1_profile || {}),
          companyName,
          businessType: String(body.businessType || "LLC"),
          taxId: typeof body.taxId === "string" ? body.taxId.trim() : "",
          jurisdiction: String(body.jurisdiction || "US"),
          reportingCurrency: String(body.reportingCurrency || "USD"),
          businessDescription:
            typeof body.businessDescription === "string" ? body.businessDescription.trim() : "",
          revenueVolatility: String(body.revenueVolatility || "MEDIUM").toUpperCase(),
          adminEmail: ctx.auth.user?.email || session.draft_payload?.step1_profile?.adminEmail,
        },
        step2_math_rules: {
          derivedParameters: mathematicalRules,
        },
      };

      const savedSession = await WizardSessionRepo.updateStepDraft({
        sessionId: session.session_id,
        currentStep: Math.max(session.current_step, 2),
        draftPayload: updatedDraft,
        completedStep: 1,
      });

      sendJson(200, {
        success: true,
        profile,
        orgPolicies: mathematicalRules,
        session: {
          sessionId: savedSession.session_id,
          currentStep: savedSession.current_step,
          completedSteps: savedSession.completed_steps,
          status: savedSession.status,
        },
      });
      return true;
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "PROFILE_SAVE_FAILED",
        message: err?.message || "Failed to save organization profile.",
      });
      return true;
    }
  }

  // --------------------------------------------------------------------------
  // 4. POST /api/onboarding/accounts — Per-Account Creation + Caps/Floors + Funding Options
  // --------------------------------------------------------------------------
  if (method === "POST" && pathname === "/api/onboarding/accounts") {
    if (!enforceMutationRbac(ctx)) return true;

    const body = await parseBody<Record<string, any>>();
    if (!body || typeof body !== "object") {
      sendJson(400, { success: false, error: "INVALID_BODY", message: "Request body must be a JSON object." });
      return true;
    }

    const name = String(body.name || "").trim();
    if (!name) {
      sendJson(400, {
        success: false,
        error: "VALIDATION_ERROR",
        message: "Account display name is required.",
      });
      return true;
    }

    const requestedId =
      typeof body.accountId === "string" && body.accountId.trim().length > 0
        ? body.accountId.trim()
        : slugifyId("acc", name, 48);
    const role = String(body.role || "OPERATING").trim().toUpperCase().slice(0, 32) || "OPERATING";

    const minFloor = Number(body.minOperatingFloorUsdc ?? 0);
    const safetyRatio = Number(body.safetyBufferRatio ?? 1.2);
    const perTxCap = Number(body.perTxCapUsdc ?? 1000);
    const dailyCap = Number(body.dailyCapUsdc ?? 5000);
    const weeklyCap = Number(body.weeklyCapUsdc ?? Math.max(dailyCap * 3, 15000));
    const monthlyCap = Number(body.monthlyCapUsdc ?? Math.max(weeklyCap * 3, 50000));
    const allowYieldSweep =
      body.allowYieldSweep !== undefined
        ? Boolean(body.allowYieldSweep)
        : Number(body.maxAutonomousSweepUsdc ?? 0) > 0;
    const maxSweep = allowYieldSweep ? Math.max(0, Number(body.maxAutonomousSweepUsdc ?? 0)) : 0;
    const excludeFromWaterfall = Boolean(body.excludeFromWaterfall);
    const authorizedCategories = Array.isArray(body.authorizedCategories)
      ? body.authorizedCategories.map((c: any) => String(c).trim()).filter(Boolean)
      : [];

    if (!Number.isFinite(minFloor) || minFloor < 0) {
      sendJson(400, { success: false, error: "VALIDATION_ERROR", message: "Operating floor must be >= 0." });
      return true;
    }
    if (!Number.isFinite(safetyRatio) || safetyRatio < 1.0 || safetyRatio > 5.0) {
      sendJson(400, { success: false, error: "VALIDATION_ERROR", message: "Safety buffer multiplier must be between 1.0 and 5.0." });
      return true;
    }
    if (!Number.isFinite(perTxCap) || perTxCap < 0 || !Number.isFinite(dailyCap) || dailyCap < 0) {
      sendJson(400, { success: false, error: "VALIDATION_ERROR", message: "Transaction caps must be non-negative." });
      return true;
    }

    try {
      const existingSameTenant = await TreasuryAccountsRepo.getAccountByIdAndCompany(requestedId, tenantId);
      const existingGlobal = existingSameTenant ? existingSameTenant : await TreasuryAccountsRepo.getAccountById(requestedId);

      if (existingGlobal && existingGlobal.company_id && existingGlobal.company_id !== tenantId) {
        sendJson(409, {
          success: false,
          error: "ACCOUNT_CONFLICT",
          message: `Account ID '${requestedId}' belongs to another organization.`,
        });
        return true;
      }

      let saved: TreasuryAccountRecord;
      let statusCode = 201;

      if (existingSameTenant) {
        statusCode = 200;
        saved = await accountService.updateAccount(tenantId, requestedId, {
          name,
          minOperatingFloorUsdc: roundUsdc(minFloor),
          safetyBufferRatio: roundUsdc(safetyRatio),
          perTxCapUsdc: roundUsdc(perTxCap),
          dailyCapUsdc: roundUsdc(dailyCap),
          weeklyCapUsdc: roundUsdc(weeklyCap),
          monthlyCapUsdc: roundUsdc(monthlyCap),
          authorizedCategories,
          maxAutonomousSweepUsdc: roundUsdc(maxSweep),
          excludeFromWaterfall,
          accountDeclaredPolicies: {
            ...(existingSameTenant.account_declared_policies || {}),
            allowYieldSweep,
            configuredVia: "ONBOARDING",
          },
        });
      } else {
        const walletAddrRaw =
          typeof body.walletAddress === "string" && body.walletAddress.trim()
            ? body.walletAddress.trim()
            : undefined;
        saved = await accountService.createAccount(tenantId, {
          accountId: requestedId,
          name,
          role,
          walletAddress: walletAddrRaw as `0x${string}` | undefined,
          minOperatingFloorUsdc: roundUsdc(minFloor),
          safetyBufferRatio: roundUsdc(safetyRatio),
          perTxCapUsdc: roundUsdc(perTxCap),
          dailyCapUsdc: roundUsdc(dailyCap),
          weeklyCapUsdc: roundUsdc(weeklyCap),
          monthlyCapUsdc: roundUsdc(monthlyCap),
          authorizedCategories,
          allowYieldSweep,
          maxAutonomousSweepUsdc: roundUsdc(maxSweep),
          excludeFromWaterfall,
          accountDeclaredPolicies: {
            allowYieldSweep,
            configuredVia: "ONBOARDING",
          },
        });
      }

      // Sync Arc L1 event listener so deposits to the newly opened wallet trigger reactive balancing
      await ctx.daemon?.arcListener?.refreshAccounts().catch(() => {});

      const session = await getOrCreateWizardSession(ctx, tenantId);
      const syncedSession = await syncWizardAccountsAndLiabilities(tenantId, session);
      await WizardSessionRepo.updateStepDraft({
        sessionId: syncedSession.session_id,
        currentStep: Math.max(syncedSession.current_step, 2),
        draftPayload: syncedSession.draft_payload,
        completedStep: 2,
      });

      const enriched = await enrichAccountForOnboarding(saved, fundingService);

      ctx.server?.broadcastSseEvent?.(
        "ACCOUNT_PROVISIONED",
        { companyId: tenantId, accountId: saved.account_id, name: saved.name, timestamp: Date.now() },
        tenantId
      );

      sendJson(statusCode, {
        success: true,
        account: enriched,
        fundingOptions: enriched.fundingOptions,
      });
      return true;
    } catch (err: any) {
      const msg = err?.message || "Failed to create treasury account.";
      const status = msg.startsWith("WALLET_ADDRESS_REQUIRED") || msg.startsWith("INVALID_") ? 400 : 400;
      sendJson(status, {
        success: false,
        error: msg.split(":")[0] || "ACCOUNT_CREATION_FAILED",
        message: msg,
      });
      return true;
    }
  }

  // --------------------------------------------------------------------------
  // 5. DELETE /api/onboarding/accounts/:accountId
  // --------------------------------------------------------------------------
  const deleteAccountMatch = pathname.match(/^\/api\/onboarding\/accounts\/([^/]+)$/);
  if (method === "DELETE" && deleteAccountMatch) {
    if (!enforceMutationRbac(ctx)) return true;
    const accountId = decodeURIComponent(deleteAccountMatch[1]);

    try {
      const acc = await TreasuryAccountsRepo.getAccountByIdAndCompany(accountId, tenantId);
      if (!acc) {
        sendJson(404, { success: false, error: "NOT_FOUND", message: `Account '${accountId}' not found.` });
        return true;
      }

      const trip = await DEFAULT_DYNAMIC_RECORDS.getTripartiteBalance(accountId).catch(() => null);
      if (trip && Number.parseFloat(trip.availableBalanceUsdc) > 0.000001) {
        sendJson(409, {
          success: false,
          error: "NON_ZERO_BALANCE",
          message: `Account '${acc.name}' holds ${trip.availableBalanceUsdc} USDC. Transfer funds before removing it.`,
        });
        return true;
      }

      const profile = await CompanyProfileRepo.getProfileById(tenantId).catch(() => null);
      if (profile?.activation_status === "ACTIVATED") {
        const res = await accountService.deactivateAccount(tenantId, accountId);
        const session = await getOrCreateWizardSession(ctx, tenantId);
        await syncWizardAccountsAndLiabilities(tenantId, session);
        await ctx.daemon?.arcListener?.refreshAccounts().catch(() => {});
        sendJson(200, res);
        return true;
      }

      await DbClient.withTransaction(async (client) => {
        await client.query(
          `DELETE FROM math_rules_qa_responses WHERE company_id = $1 AND account_id = $2;`,
          [tenantId, accountId]
        );
        await client.query(
          `DELETE FROM account_liabilities WHERE company_id = $1 AND account_id = $2 AND status <> 'DISBURSED';`,
          [tenantId, accountId]
        );
        await client.query(`DELETE FROM dynamic_safe_to_invest WHERE account_id = $1;`, [accountId]);
        await client.query(`DELETE FROM account_agent_audit_log WHERE account_id = $1;`, [accountId]);
        await client.query(`DELETE FROM erp_sync_state WHERE account_id = $1;`, [accountId]);
        await client.query(
          `DELETE FROM treasury_accounts WHERE account_id = $1 AND company_id = $2;`,
          [accountId, tenantId]
        );
      });

      const session = await getOrCreateWizardSession(ctx, tenantId);
      await syncWizardAccountsAndLiabilities(tenantId, session);
      await ctx.daemon?.arcListener?.refreshAccounts().catch(() => {});

      sendJson(200, { success: true, message: `Account '${acc.name}' removed.` });
      return true;
    } catch (err: any) {
      sendJson(400, {
        success: false,
        error: "ACCOUNT_DELETE_FAILED",
        message: err?.message || "Failed to remove account.",
      });
      return true;
    }
  }

  // --------------------------------------------------------------------------
  // 6. POST /api/onboarding/liabilities — Per-Account Liability + Liability Automation Math
  // --------------------------------------------------------------------------
  if (method === "POST" && pathname === "/api/onboarding/liabilities") {
    if (!enforceMutationRbac(ctx)) return true;

    const body = await parseBody<Record<string, any>>();
    if (!body || typeof body !== "object") {
      sendJson(400, { success: false, error: "INVALID_BODY", message: "Request body must be a JSON object." });
      return true;
    }

    const accountId = String(body.accountId || "").trim();
    const title = String(body.title || "").trim();
    const amountUsdc = Number(body.amountUsdc);
    const vendorNameRaw = String(body.vendorName || "").trim();
    const vendorIdRaw = String(body.vendorId || "").trim();

    if (!accountId) {
      sendJson(400, { success: false, error: "VALIDATION_ERROR", message: "accountId is required." });
      return true;
    }
    if (!title) {
      sendJson(400, { success: false, error: "VALIDATION_ERROR", message: "Liability title is required." });
      return true;
    }
    if (!Number.isFinite(amountUsdc) || amountUsdc <= 0) {
      sendJson(400, { success: false, error: "VALIDATION_ERROR", message: "amountUsdc must be greater than 0." });
      return true;
    }
    if (!vendorNameRaw && !vendorIdRaw) {
      sendJson(400, {
        success: false,
        error: "VALIDATION_ERROR",
        message: "Select an existing vendor or enter a vendor name.",
      });
      return true;
    }

    try {
      const account = await TreasuryAccountsRepo.getAccountByIdAndCompany(accountId, tenantId);
      if (!account) {
        sendJson(404, {
          success: false,
          error: "ACCOUNT_NOT_FOUND",
          message: `Account '${accountId}' does not belong to this organization.`,
        });
        return true;
      }

      const rawRail = String(body.preferredPaymentRail || "DISBURSAL_VAULT").toUpperCase();
      const preferredRail = rawRail === "MODULAR_SESSION_KEYS" ? "MODULAR_SESSION_KEY" : rawRail;
      if (!VALID_RAILS.has(preferredRail)) {
        sendJson(400, {
          success: false,
          error: "VALIDATION_ERROR",
          message: `Invalid payment rail '${rawRail}'.`,
        });
        return true;
      }

      const isFiat = preferredRail === "FIAT_PAYOUT";
      const payoutAddrInput =
        typeof body.payoutAddress === "string" && body.payoutAddress.trim()
          ? body.payoutAddress.trim()
          : typeof body.cryptoDetails?.walletAddress === "string"
          ? body.cryptoDetails.walletAddress.trim()
          : "";
      const serviceUrlInput =
        typeof body.serviceUrl === "string" ? body.serviceUrl.trim() : "";

      if (!isFiat && preferredRail !== "GATEWAY_X402" && payoutAddrInput && !isValidHexAddress(payoutAddrInput)) {
        sendJson(400, {
          success: false,
          error: "INVALID_PAYOUT_ADDRESS",
          message: "On-chain vendor payout address must be a valid 0x address (42 hex chars).",
        });
        return true;
      }
      if (isFiat) {
        const fiat = body.fiatDetails || {};
        if (!fiat.accountHolderName || !fiat.ibanOrAccountNumber || !fiat.routingOrSwift) {
          sendJson(400, {
            success: false,
            error: "FIAT_DETAILS_REQUIRED",
            message: "Fiat payouts require beneficiary name, account/IBAN number, and routing/SWIFT code.",
          });
          return true;
        }
      }

      const vendorId =
        vendorIdRaw && vendorIdRaw !== "__new__"
          ? vendorIdRaw
          : slugifyId("vnd", vendorNameRaw, 48);

      const existingVendor = await VendorMasterRepo.getVendorById(vendorId);
      if (existingVendor && existingVendor.company_id && existingVendor.company_id !== tenantId) {
        sendJson(409, {
          success: false,
          error: "VENDOR_CONFLICT",
          message: `Vendor '${vendorId}' belongs to another organization.`,
        });
        return true;
      }

      const resolvedVendorName = vendorNameRaw || existingVendor?.name || vendorId;
      const verifiedAddress = isValidHexAddress(payoutAddrInput)
        ? (payoutAddrInput.toLowerCase() as `0x${string}`)
        : existingVendor?.verified_payout_address || null;

      if (!isFiat && preferredRail !== "GATEWAY_X402" && !verifiedAddress) {
        sendJson(400, {
          success: false,
          error: "PAYOUT_ADDRESS_REQUIRED",
          message: "Crypto settlement rails require a valid 0x vendor payout address.",
        });
        return true;
      }

      const vendor = await VendorMasterRepo.registerVendor({
        vendor_id: vendorId,
        company_id: tenantId,
        name: resolvedVendorName,
        verified_payout_address: verifiedAddress,
        verified_by_admin: ctx.auth.user?.email || "ONBOARDING_ADMIN",
        last_verified_at: new Date(),
        change_lock: true,
      });

      let bankAccountId: string | undefined;
      const preferredSubMethod = isFiat
        ? String(body.preferredSubMethod || body.fiatDetails?.paymentSubMethod || "FEDWIRE").toUpperCase()
        : null;

      if (isFiat && body.fiatDetails) {
        const fiat = body.fiatDetails;
        const bankRecord = await VendorBankRepo.createBankAccount({
          vendor_id: vendorId,
          company_id: tenantId,
          account_holder_name: String(fiat.accountHolderName).trim(),
          iban_account_number: String(fiat.ibanOrAccountNumber).trim(),
          routing_swift: String(fiat.routingOrSwift).trim(),
          bank_name: fiat.bankName ? String(fiat.bankName).trim() : undefined,
          bank_country: String(fiat.bankCountry || "US").trim().toUpperCase(),
          payment_sub_method: preferredSubMethod || "FEDWIRE",
          is_verified: true,
          verified_by_admin: ctx.auth.user?.email || "ONBOARDING_ADMIN",
        });
        bankAccountId = bankRecord.bank_account_id;
      }

      await VendorPaymentPreferenceRepo.setPreference({
        vendor_id: vendorId,
        preferred_rail: preferredRail as PaymentRailType,
        preferred_sub_method: preferredSubMethod,
        crypto_wallet_address: verifiedAddress,
        crypto_chain_id: Number(process.env.ARC_CHAIN_ID || 5042002),
        crypto_token_symbol: "USDC",
        bank_account_id: bankAccountId || null,
        service_endpoint_url: serviceUrlInput || null,
        configuration_payload: {
          fiatDetails: isFiat ? body.fiatDetails : undefined,
        },
      });

      // Liability & Invoice Automation Math (per-liability rules attached during creation)
      const rulesInput = body.disbursalRules || {};
      const expectedBaseline = Number(
        rulesInput.historicalAverageInvoiceUsdc ?? body.historicalAverageInvoiceUsdc ?? amountUsdc
      );
      const priceCreepTolerancePct = Number(
        rulesInput.stealthPriceCreepTolerancePct ?? body.stealthPriceCreepTolerancePct ?? 5
      );
      const autoPayCeiling = Number(
        rulesInput.autoPayThresholdUsdc ?? body.autoPayThresholdUsdc ?? roundUsdc(amountUsdc * 1.1)
      );
      const preFlightLeadHours = Number(
        rulesInput.preFlightLeadTimeHours ?? body.preFlightLeadTimeHours ?? 48
      );
      const requireThreeWayMatch =
        rulesInput.requireThreeWayMatch !== undefined
          ? Boolean(rulesInput.requireThreeWayMatch)
          : body.requireThreeWayMatch !== undefined
          ? Boolean(body.requireThreeWayMatch)
          : true;
      const autoFreezeOnPayeeChange =
        rulesInput.autoFreezeOnPayeeChange !== undefined
          ? Boolean(rulesInput.autoFreezeOnPayeeChange)
          : true;
      const earlyPayDiscountPct = Number(
        rulesInput.earlyPayDiscountPct ?? body.earlyPayDiscountPct ?? 0
      );

      const disbursalRules = {
        historicalAverageInvoiceUsdc: roundUsdc(Math.max(0, expectedBaseline)),
        stealthPriceCreepTolerancePct: Math.max(0, Math.min(100, priceCreepTolerancePct)),
        autoPayThresholdUsdc: roundUsdc(Math.max(0, autoPayCeiling)),
        preFlightLeadTimeHours: Math.max(1, Math.min(336, preFlightLeadHours)),
        requireThreeWayMatch,
        autoFreezeOnPayeeChange,
        earlyPayDiscountPct: Math.max(0, Math.min(50, earlyPayDiscountPct)),
      };

      const invHash = keccak256(stringToHex(`INV:${tenantId}:${accountId}:${title}:${amountUsdc}:${Date.now()}`));
      const dueDate = body.dueDate ? new Date(body.dueDate) : new Date(Date.now() + 7 * 86400 * 1000);
      if (Number.isNaN(dueDate.getTime())) {
        sendJson(400, { success: false, error: "INVALID_DATE", message: "Invalid dueDate." });
        return true;
      }

      const savedLiability = await LiabilityRepo.createLiability({
        company_id: tenantId,
        account_id: accountId,
        vendor_id: vendorId,
        title,
        category: (String(body.category || "GENERAL_OPERATIONS").toUpperCase() as LiabilityCategory),
        amount_usdc: roundUsdc(amountUsdc),
        due_date: dueDate,
        frequency_cron: body.frequencyCron ? String(body.frequencyCron) : "0 0 1 * *",
        payout_address: isFiat ? bankAccountId || null : verifiedAddress,
        source_invoice_hash: invHash,
        status: "SCHEDULED",
        preferred_payment_rail: preferredRail,
        payment_sub_method: preferredSubMethod,
        payment_rail_config: {
          subMethod: preferredSubMethod,
          bankAccountId,
          serviceUrl: serviceUrlInput || undefined,
          beneficiaryBank: isFiat ? body.fiatDetails : undefined,
        },
        disbursal_rules: disbursalRules,
      });

      await MathRulesQaRepo.recordBatch([
        {
          company_id: tenantId,
          account_id: accountId,
          liability_id: savedLiability.liability_id,
          category: "LIABILITY_MATH",
          question_id: "LM_HISTORICAL_INVOICE_AVG",
          question_text: "Expected baseline invoice amount (USDC)",
          user_answer: String(disbursalRules.historicalAverageInvoiceUsdc),
          derived_parameter_name: "historicalAverageInvoiceUsdc",
          derived_value: disbursalRules.historicalAverageInvoiceUsdc,
        },
        {
          company_id: tenantId,
          account_id: accountId,
          liability_id: savedLiability.liability_id,
          category: "LIABILITY_MATH",
          question_id: "LM_STEALTH_CREEP_TOLERANCE_PCT",
          question_text: "Maximum tolerated vendor price variance (%)",
          user_answer: String(disbursalRules.stealthPriceCreepTolerancePct),
          derived_parameter_name: "stealthPriceCreepTolerancePct",
          derived_value: disbursalRules.stealthPriceCreepTolerancePct,
        },
        {
          company_id: tenantId,
          account_id: accountId,
          liability_id: savedLiability.liability_id,
          category: "LIABILITY_MATH",
          question_id: "liab_auto_pay_ceiling",
          question_text: "Automated payment ceiling without human sign-off (USDC)",
          user_answer: String(disbursalRules.autoPayThresholdUsdc),
          derived_parameter_name: "auto_pay_ceiling_usdc",
          derived_value: disbursalRules.autoPayThresholdUsdc,
        },
        {
          company_id: tenantId,
          account_id: accountId,
          liability_id: savedLiability.liability_id,
          category: "LIABILITY_MATH",
          question_id: "LM_PREFLIGHT_LEAD_HOURS",
          question_text: "Pre-flight preparation window prior to due date (hours)",
          user_answer: String(disbursalRules.preFlightLeadTimeHours),
          derived_parameter_name: "preFlightLeadTimeHours",
          derived_value: disbursalRules.preFlightLeadTimeHours,
        },
      ]).catch(() => {});

      const session = await getOrCreateWizardSession(ctx, tenantId);
      const synced = await syncWizardAccountsAndLiabilities(tenantId, session);
      await WizardSessionRepo.updateStepDraft({
        sessionId: synced.session_id,
        currentStep: Math.max(synced.current_step, 3),
        draftPayload: synced.draft_payload,
        completedStep: 3,
      });

      // Reactive State Machine Hand-off (Machine 2 -> Machine 3): Recalculate Safe-to-Invest
      await ctx.orchestrator?.yieldMachine.recalculateForAccount(accountId).catch(() => {});

      ctx.server?.broadcastSseEvent?.(
        "LIABILITY_MUTATED",
        {
          companyId: tenantId,
          accountId,
          liabilityId: savedLiability.liability_id,
          action: "CREATED_IN_ONBOARDING",
          timestamp: Date.now(),
        },
        tenantId
      );

      sendJson(201, {
        success: true,
        liability: {
          liabilityId: savedLiability.liability_id,
          companyId: savedLiability.company_id,
          accountId: savedLiability.account_id,
          vendorId: savedLiability.vendor_id,
          title: savedLiability.title,
          category: savedLiability.category,
          amountUsdc: Number(savedLiability.amount_usdc),
          dueDate: savedLiability.due_date ? new Date(savedLiability.due_date).toISOString() : null,
          frequencyCron: savedLiability.frequency_cron,
          payoutAddress: savedLiability.payout_address,
          status: savedLiability.status,
          preferredPaymentRail: savedLiability.preferred_payment_rail,
          preferredSubMethod: savedLiability.payment_sub_method,
          paymentRailConfig: savedLiability.payment_rail_config,
          disbursalRules: savedLiability.disbursal_rules,
        },
        vendor: {
          vendorId: vendor.vendor_id,
          name: vendor.name,
          verifiedPayoutAddress: vendor.verified_payout_address || null,
        },
      });
      return true;
    } catch (err: any) {
      sendJson(400, {
        success: false,
        error: "LIABILITY_CREATION_FAILED",
        message: err?.message || "Failed to attach liability.",
      });
      return true;
    }
  }

  // --------------------------------------------------------------------------
  // 7. DELETE /api/onboarding/liabilities/:liabilityId
  // --------------------------------------------------------------------------
  const deleteLiabMatch = pathname.match(/^\/api\/onboarding\/liabilities\/([^/]+)$/);
  if (method === "DELETE" && deleteLiabMatch) {
    if (!enforceMutationRbac(ctx)) return true;
    const liabilityId = decodeURIComponent(deleteLiabMatch[1]);

    try {
      const existing = await LiabilityRepo.getLiabilityByIdAndCompany(liabilityId, tenantId);
      if (!existing) {
        sendJson(404, { success: false, error: "NOT_FOUND", message: `Liability '${liabilityId}' not found.` });
        return true;
      }
      if (existing.status === "DISBURSED") {
        sendJson(409, { success: false, error: "ALREADY_DISBURSED", message: "Disbursed liabilities cannot be deleted." });
        return true;
      }

      await DbClient.withTransaction(async (client) => {
        await client.query(
          `DELETE FROM math_rules_qa_responses WHERE company_id = $1 AND liability_id = $2::uuid;`,
          [tenantId, liabilityId]
        );
        await client.query(
          `DELETE FROM account_liabilities WHERE liability_id = $1 AND company_id = $2;`,
          [liabilityId, tenantId]
        );
      });

      const session = await getOrCreateWizardSession(ctx, tenantId);
      await syncWizardAccountsAndLiabilities(tenantId, session);
      await ctx.orchestrator?.yieldMachine.recalculateForAccount(existing.account_id).catch(() => {});

      sendJson(200, { success: true, message: "Liability removed." });
      return true;
    } catch (err: any) {
      sendJson(400, {
        success: false,
        error: "LIABILITY_DELETE_FAILED",
        message: err?.message || "Failed to remove liability.",
      });
      return true;
    }
  }

  // --------------------------------------------------------------------------
  // 8. POST /api/onboarding/governance — Step 4 Approver & Yield Vault Registration
  // --------------------------------------------------------------------------
  if (method === "POST" && pathname === "/api/onboarding/governance") {
    if (!enforceMutationRbac(ctx)) return true;

    const body = await parseBody<Record<string, any>>();
    if (!body || typeof body !== "object") {
      sendJson(400, { success: false, error: "INVALID_BODY", message: "Request body must be a JSON object." });
      return true;
    }

    const approverWallet = typeof body.approverWallet === "string" ? body.approverWallet.trim() : "";
    if (approverWallet && !isValidHexAddress(approverWallet)) {
      sendJson(400, {
        success: false,
        error: "INVALID_ADDRESS",
        message: "Approver wallet must be a valid 0x address (42 characters).",
      });
      return true;
    }

    const vaultAddressRaw = typeof body.vaultAddress === "string" ? body.vaultAddress.trim() : "";
    if (vaultAddressRaw && !isValidHexAddress(vaultAddressRaw)) {
      sendJson(400, {
        success: false,
        error: "INVALID_ADDRESS",
        message: "Yield vault address must be a valid 0x contract address.",
      });
      return true;
    }

    const vaultRegistered = Boolean(body.vaultRegistered ?? body.registerVault);

    try {
      const existingProfile = await CompanyProfileRepo.getProfileById(tenantId).catch(() => null);
      const tenant = await TenantRepo.getTenantById(tenantId).catch(() => null);

      await CompanyProfileRepo.upsertProfile({
        company_id: tenantId,
        company_name: existingProfile?.company_name || tenant?.name || tenantId,
        business_description: existingProfile?.business_description,
        connected_apps: existingProfile?.connected_apps || [],
        discovered_cost_centers: existingProfile?.discovered_cost_centers || [],
        inferred_policies: {
          mathematicalRules: existingProfile?.inferred_policies?.mathematicalRules || {},
          declaredPolicies: {
            ...(existingProfile?.inferred_policies?.declaredPolicies || {}),
            approverWallet: approverWallet || undefined,
            vaultRegistered,
          },
        },
        activation_status: existingProfile?.activation_status || "PENDING_ACTIVATION",
      });

      const resolvedVaultAddr =
        vaultAddressRaw || process.env.CENTRAL_TREASURY_VAULT_ADDRESS || null;
      await GovernanceRepo.setVaultOverride(resolvedVaultAddr, vaultRegistered, tenantId);

      const session = await getOrCreateWizardSession(ctx, tenantId);
      const updatedDraft = {
        ...(session.draft_payload || {}),
        step1_profile: {
          ...(session.draft_payload?.step1_profile || {}),
          approverWallet: approverWallet || undefined,
        },
        step6_review: {
          ...(session.draft_payload?.step6_review || {}),
          approverWallet: approverWallet || undefined,
          vaultRegistered,
        },
      };

      await WizardSessionRepo.updateStepDraft({
        sessionId: session.session_id,
        currentStep: Math.max(session.current_step, 4),
        draftPayload: updatedDraft,
        completedStep: 4,
      });

      sendJson(200, {
        success: true,
        approverWallet: approverWallet || null,
        vaultRegistered,
        vaultAddress: resolvedVaultAddr,
      });
      return true;
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "GOVERNANCE_SAVE_FAILED",
        message: err?.message || "Failed to save governance and vault settings.",
      });
      return true;
    }
  }

  // --------------------------------------------------------------------------
  // 9. POST /api/onboarding/propose-policy — Org-level policy summary
  // --------------------------------------------------------------------------
  if (method === "POST" && pathname === "/api/onboarding/propose-policy") {
    if (!enforceMutationRbac(ctx)) return true;

    const body = await parseBody<{
      companyProfile?: Record<string, any>;
      answers?: Record<string, any> | Array<{ questionId: string; answer: any }>;
    }>();

    if (!body || typeof body !== "object") {
      sendJson(400, { success: false, error: "INVALID_BODY", message: "Request body must be a JSON object." });
      return true;
    }

    const qaEngine = MathRulesQAEngine.getInstance();
    const answerList = normalizeAnswersInput(body.answers);
    const evaluated: AnswerEvaluationResult[] = [];
    for (const item of answerList) {
      try {
        evaluated.push(...qaEngine.evaluateAnswers([item]));
      } catch {
        // Ignore invalid optional item
      }
    }

    const derivedParameters: Record<string, number> = {};
    for (const r of evaluated) {
      derivedParameters[r.derivedParameterName] = r.derivedValue;
    }

    const companyName =
      String(
        body.companyProfile?.companyName ||
          body.companyProfile?.company_name ||
          body.companyProfile?.name ||
          "Organization"
      ).trim() || "Organization";

    const monthlyBurn =
      derivedParameters.monthlyOperatingBurnUsdc ??
      Number(body.companyProfile?.monthlyOperatingBurnUsdc || 0);
    const runwayMonths = derivedParameters.minRunwayMonths ?? 3;
    const volatility = derivedParameters.revenueVolatilityBuffer ?? 0.2;
    const safetyMultiplier = derivedParameters.cashSafetyBufferMultiplier ?? 1.2;
    const maxAllocationRatio = roundUsdc(
      Math.min(0.95, Math.max(0.0, derivedParameters.usycYieldSweepRatio ?? 0.8))
    );
    const minSweepUsdc = roundUsdc(derivedParameters.minSweepBatchUsdc ?? 50);
    const hysteresisBandUsdc = roundUsdc(derivedParameters.investHysteresisBandUsdc ?? 25);
    const totalReserveFloorUsdc = roundUsdc(monthlyBurn * runwayMonths * (1 + volatility));

    const llmCfg = getLlmRuntimeConfig(tenantId);
    let summary = `${companyName} treasury posture: targets a $${totalReserveFloorUsdc.toLocaleString("en-US", { maximumFractionDigits: 2 })} reserve floor with a ${safetyMultiplier.toFixed(2)}x buffer and up to ${(maxAllocationRatio * 100).toFixed(0)}% USYC yield sweep allocation.`;

    if (llmCfg.mode === "live") {
      try {
        const llmRes = await runWithLlmTenantContext(tenantId, () =>
          llmEngine.chatCompletion(
            [
              {
                role: "system",
                content:
                  "You are BizArc's Treasury Policy Architect. Summarize the proposed organization treasury posture in 2 plain business sentences without math symbols or code jargon.",
              },
              {
                role: "user",
                content: JSON.stringify({
                  companyName,
                  totalReserveFloorUsdc,
                  safetyMultiplier,
                  maxAllocationRatio,
                  minSweepUsdc,
                }),
              },
            ],
            undefined,
            { maxTokens: 160, temperature: 0.2 }
          )
        );
        if (llmRes.content && llmRes.content.trim().length > 20) {
          summary = llmRes.content.trim();
        }
      } catch {
        // Fallback to deterministic summary
      }
    }

    sendJson(200, {
      success: true,
      proposal: {
        summary,
        derivedParameters: {
          ...derivedParameters,
          totalOperatingReserveFloorUsdc: totalReserveFloorUsdc,
        },
        investmentRules: {
          maxAllocationRatio,
          minSweepUsdc,
          hysteresisBandUsdc,
          autoSweep: true,
          autoRecall: true,
        },
        llmMode: llmCfg.mode,
      },
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // 10. POST /api/onboarding/activate & POST /api/onboarding/complete
  // --------------------------------------------------------------------------
  if (
    method === "POST" &&
    (pathname === "/api/onboarding/activate" || pathname === "/api/onboarding/complete")
  ) {
    if (!enforceMutationRbac(ctx)) return true;

    const body = await parseBody<Record<string, any>>().catch(() => ({} as Record<string, any>));
    const targetCompanyId = ctx.resolveTenantId
      ? ctx.resolveTenantId(body?.companyId || url.searchParams.get("companyId"))
      : tenantId;

    try {
      const explicitSessionId = typeof body?.sessionId === "string" ? body.sessionId.trim() : "";
      const session = explicitSessionId
        ? await WizardSessionRepo.getSession(explicitSessionId)
        : await getOrCreateWizardSession(ctx, targetCompanyId);

      if (!session) {
        sendJson(404, {
          success: false,
          error: "WIZARD_NOT_FOUND",
          message: `Onboarding session '${explicitSessionId}' not found.`,
        });
        return true;
      }

      if (session.company_id && session.company_id !== targetCompanyId) {
        sendJson(403, {
          success: false,
          error: "FORBIDDEN",
          message: "Onboarding session does not belong to the active organization.",
        });
        return true;
      }

      const persistedAccounts = (
        await TreasuryAccountsRepo.getAccountsByCompany(session.company_id || targetCompanyId)
      ).filter((a) => a.is_active !== false);
      const draftAccounts = Array.isArray(session.draft_payload?.step4_accounts)
        ? session.draft_payload.step4_accounts
        : [];

      if (persistedAccounts.length === 0 && draftAccounts.length === 0) {
        sendJson(400, {
          success: false,
          error: "NO_ACCOUNTS_CONFIGURED",
          message: "Create at least one treasury account before activating your organization.",
        });
        return true;
      }

      const syncedSession =
        persistedAccounts.length > 0
          ? await syncWizardAccountsAndLiabilities(session.company_id || targetCompanyId, session)
          : session;

      const activationRes = ctx.orchestrator?.onboardingMachine
        ? await ctx.orchestrator.onboardingMachine.activateOrganization(syncedSession.session_id)
        : {
            success: true,
            data: await FALLBACK_WIZARD_SERVICE.activateOrganization(syncedSession.session_id),
          };

      await ctx.daemon?.arcListener?.refreshAccounts().catch(() => {});

      const finalAccounts = await TreasuryAccountsRepo.getAccountsByCompany(
        session.company_id || targetCompanyId
      );
      const finalLiabilities = await LiabilityRepo.getLiabilitiesByCompany(
        session.company_id || targetCompanyId
      );

      ctx.server?.broadcastSseEvent?.(
        "state_machine:transition",
        {
          machine: "OnboardingStateMachine",
          trigger: "activateOrganization",
          sessionId: syncedSession.session_id,
          companyId: session.company_id || targetCompanyId,
          timestamp: Date.now(),
        },
        session.company_id || targetCompanyId
      );

      sendJson(200, {
        success: true,
        companyId: session.company_id || targetCompanyId,
        data: activationRes.data,
        accountsCount: finalAccounts.filter((a) => a.is_active !== false).length,
        liabilitiesCount: finalLiabilities.filter((l) => l.status !== "CANCELLED").length,
        completedAt: new Date().toISOString(),
        status: "ACTIVE",
      });
      return true;
    } catch (err: any) {
      const msg = err?.message || "Failed to activate organization.";
      const status = msg.startsWith("FORBIDDEN") ? 403 : 400;
      sendJson(status, {
        success: false,
        error: msg.split(":")[0] || "ACTIVATION_FAILED",
        message: msg,
      });
      return true;
    }
  }

  // --------------------------------------------------------------------------
  // 11. GET /api/onboarding/status — Pure PostgreSQL checklist
  // --------------------------------------------------------------------------
  if (method === "GET" && pathname === "/api/onboarding/status") {
    const [profile, sessions, rawAccounts, rawLiabilities, vaultOverride] = await Promise.all([
      CompanyProfileRepo.getProfileById(tenantId).catch(() => null),
      WizardSessionRepo.getSessionsByCompany(tenantId).catch(() => []),
      TreasuryAccountsRepo.getAccountsByCompany(tenantId).catch(() => []),
      LiabilityRepo.getLiabilitiesByCompany(tenantId).catch(() => []),
      GovernanceRepo.getVaultOverride(tenantId).catch(() => ({
        active_vault_override: null,
        is_vault_allowlisted: false,
      })),
    ]);

    const accounts = rawAccounts.filter((a) => a.is_active !== false);
    const activeLiabilities = rawLiabilities.filter((l) => l.status !== "CANCELLED");

    let totalLiquidUsdc = 0;
    for (const acc of accounts) {
      try {
        const trip = await DEFAULT_DYNAMIC_RECORDS.getTripartiteBalance(acc.account_id);
        totalLiquidUsdc += Number.parseFloat(trip.liquidCashUsdc) || 0;
      } catch {
        // Non-fatal
      }
    }
    totalLiquidUsdc = roundUsdc(totalLiquidUsdc);

    const activeSession = sessions[0];
    const declaredPolicies = profile?.inferred_policies?.declaredPolicies || {};
    const mathRules = profile?.inferred_policies?.mathematicalRules || {};

    const profileDone = Boolean(profile?.company_name) || Object.keys(mathRules).length > 0;
    const accountsConfigured = accounts.length > 0;
    const liabilitiesConfigured = activeLiabilities.length > 0;
    const approverOrVaultConfigured =
      Boolean(declaredPolicies.approverWallet) ||
      Boolean(declaredPolicies.vaultRegistered) ||
      Boolean(vaultOverride.is_vault_allowlisted);
    const activated =
      profile?.activation_status === "ACTIVATED" || activeSession?.status === "COMPLETED";

    let currentStep = "COMPLETE";
    if (!profileDone) {
      currentStep = "PROFILE";
    } else if (!accountsConfigured) {
      currentStep = "ACCOUNTS_AND_FUNDING";
    } else if (!activated) {
      currentStep = "REVIEW_AND_ACTIVATE";
    }

    sendJson(200, {
      success: true,
      companyId: tenantId,
      isComplete: activated && accountsConfigured,
      currentStep,
      checklist: {
        companyProfile: profileDone,
        accountsConfigured,
        liabilitiesConfigured,
        approverConfigured: approverOrVaultConfigured,
        activated,
        funded: totalLiquidUsdc >= 1,
      },
      accountsCount: accounts.length,
      liabilitiesCount: activeLiabilities.length,
      totalLiquidUsdc,
      fundedThresholdMet: totalLiquidUsdc >= 1,
    });
    return true;
  }

  return false;
};
