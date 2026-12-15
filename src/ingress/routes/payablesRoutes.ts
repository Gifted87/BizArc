import type { DomainRouter, RouteContext } from "./types.js";
import { DbClient } from "../../database/dbClient.js";
import { LiabilityRepo } from "../../database/repos/liabilityRepo.js";
import { VendorMasterRepo } from "../../database/repos/vendorMasterRepo.js";
import { VendorBankRepo, type VendorBankAccountRecord } from "../../database/repos/vendorBankRepo.js";
import { VendorPaymentPreferenceRepo } from "../../database/repos/vendorPaymentPreferenceRepo.js";
import { FiatPayoutRepo, type FiatPayoutRecord } from "../../database/repos/fiatPayoutRepo.js";
import { TokenSwapRepo } from "../../database/repos/tokenSwapRepo.js";
import { RecurringProposalRepo } from "../../database/repos/recurringProposalRepo.js";
import { TreasuryAccountsRepo } from "../../database/repos/treasuryAccountsRepo.js";
import { MasterJournalRepo } from "../../database/repos/masterJournalRepo.js";
import { PermissionRequestRepo } from "../../database/repos/permissionRequestRepo.js";
import { DynamicRecordsService } from "../../records/dynamicRecordsService.js";
import { VendorLifecycleService } from "../../services/vendorLifecycleService.js";
import {
  UniversalPaymentRouter,
  type RoutablePaymentRail,
  type RouterDisbursalIntent,
} from "../../payments/universalPaymentRouter.js";

const BLOCKED_MUTATION_ROLES = new Set(["AUDITOR_VIEWER", "AUDITOR", "VIEWER"]);
const ALLOWED_MUTATION_ROLES = new Set([
  "OWNER",
  "CFO",
  "ADMIN",
  "TREASURY_OFFICER",
  "AP_SPECIALIST",
  "MASTER_ADMIN",
  "OPERATOR",
  "APPROVER",
  "API_SERVICE",
]);

export interface PriceCreepAlert {
  alertId: string;
  liabilityId: string;
  vendorId: string;
  vendorName: string;
  title: string;
  baselineAmountUsdc: number;
  currentAmountUsdc: number;
  deltaUsdc: number;
  deltaPct: number;
  detectedAt: string;
  severity: "WARNING" | "CRITICAL";
}

export interface FiatPayoutItem {
  payoutId: string;
  accountId: string;
  companyId: string;
  vendorId: string;
  vendorName?: string;
  amountUsdc: number;
  feeUsdc: number;
  status: FiatPayoutRecord["status"];
  beneficiaryBankId: string | null;
  circlePayoutRef: string | null;
  burnTxHash: string | null;
  sprsRequestId: string | null;
  invoiceRef: string | null;
  estimatedArrival: string | null;
  subMethod: string;
  cardPayoutRef: string | null;
  imadOmadTrace: string | null;
  createdAt: string;
  settledAt: string | null;
}

export interface UnifiedPaymentItem {
  paymentId: string;
  source: "FIAT_PAYOUT" | "JOURNAL" | "LIABILITY" | "TOKEN_SWAP";
  accountId: string;
  vendorId: string;
  vendorName: string;
  amountUsdc: number;
  feeUsdc: number;
  rail: string;
  subMethod: string | null;
  status: string;
  reference: string | null;
  txHash: string | null;
  sprsRequestId: string | null;
  createdAt: string;
  settledAt: string | null;
}

function resolveCompanyId(ctx: RouteContext): string {
  return (
    ctx.tenantId ||
    ctx.auth.tenant?.tenant_id ||
    ctx.auth.session?.companyId ||
    "default_org"
  );
}

function resolveActorId(ctx: RouteContext): string {
  return (
    ctx.auth.user?.email ||
    ctx.auth.user?.user_id ||
    ctx.auth.session?.operatorId ||
    "ADMIN"
  );
}

function enforceMutationRbac(ctx: RouteContext, actionDescription: string): boolean {
  const normalizedRole = (ctx.auth.role || ctx.auth.session?.role || "").toUpperCase();
  if (BLOCKED_MUTATION_ROLES.has(normalizedRole) || !ALLOWED_MUTATION_ROLES.has(normalizedRole)) {
    ctx.sendJson(403, {
      success: false,
      error: "FORBIDDEN",
      message: `Role '${normalizedRole || "UNKNOWN"}' is not permitted to ${actionDescription}.`,
    });
    return false;
  }
  return true;
}

function round6(value: number): number {
  return Number(value.toFixed(6));
}

function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }
  return sorted[mid];
}

function mapFiatPayout(r: FiatPayoutRecord, companyId: string, vendorName?: string): FiatPayoutItem {
  return {
    payoutId: r.payout_id,
    accountId: r.account_id,
    companyId: r.company_id || companyId,
    vendorId: r.vendor_id,
    vendorName: vendorName || r.vendor_id,
    amountUsdc: Number(r.amount_usdc),
    feeUsdc: Number(r.fee_usdc || 0),
    status: r.status,
    beneficiaryBankId: r.beneficiary_bank_id || null,
    circlePayoutRef: r.circle_payout_ref || null,
    burnTxHash: r.burn_tx_hash || null,
    sprsRequestId: r.sprs_request_id || null,
    invoiceRef: r.invoice_ref || null,
    estimatedArrival: r.estimated_arrival ? new Date(r.estimated_arrival).toISOString() : null,
    subMethod: r.sub_method || "FEDWIRE",
    cardPayoutRef: r.card_payout_ref || null,
    imadOmadTrace: r.imad_omad_trace || null,
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
    settledAt: r.settled_at ? new Date(r.settled_at).toISOString() : null,
  };
}

function mapBankOrCard(r: VendorBankAccountRecord) {
  return {
    bankAccountId: r.bank_account_id,
    vendorId: r.vendor_id,
    companyId: r.company_id || "default_org",
    accountHolderName: r.account_holder_name,
    ibanAccountNumber: r.iban_account_number,
    routingSwift: r.routing_swift,
    bankName: r.bank_name || null,
    bankCountry: r.bank_country || "US",
    isVerified: Boolean(r.is_verified),
    verifiedByAdmin: r.verified_by_admin,
    paymentSubMethod: r.payment_sub_method || "FEDWIRE",
    cardLast4: r.card_last4 || null,
    cardToken: r.card_token || null,
    cardNetwork: r.card_network || null,
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : null,
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null,
  };
}

function isCardRecord(r: VendorBankAccountRecord): boolean {
  return (
    String(r.payment_sub_method || "").toUpperCase() === "PUSH_TO_CARD" ||
    Boolean(r.card_last4)
  );
}

export const payablesRouter: DomainRouter = async (ctx: RouteContext): Promise<boolean> => {
  const { pathname, method, url, parseBody, sendJson } = ctx;
  const companyId = resolveCompanyId(ctx);

  // ---------------------------------------------------------------------------
  // 1. GET /api/payables/radar (?hours=48)
  // ---------------------------------------------------------------------------
  if (pathname === "/api/payables/radar" && method === "GET") {
    try {
      const hoursParam = Number(url.searchParams.get("hours"));
      const windowHours =
        Number.isFinite(hoursParam) && hoursParam > 0 && hoursParam <= 8760
          ? Math.floor(hoursParam)
          : 48;

      const nowMs = Date.now();
      const dynamicRecords = new DynamicRecordsService();

      const [liabilitiesRes, accounts] = await Promise.all([
        DbClient.query(
          `SELECT al.*, v.name AS vendor_name
           FROM account_liabilities al
           LEFT JOIN vendor_master_registry v
             ON v.vendor_id = al.vendor_id AND v.company_id = al.company_id
           WHERE al.company_id = $1
             AND al.status IN ('SCHEDULED', 'AWAITING_APPROVAL')
             AND al.due_date <= NOW() + ($2 || ' hours')::INTERVAL
           ORDER BY al.due_date ASC;`,
          [companyId, windowHours]
        ),
        TreasuryAccountsRepo.getAccountsByCompany(companyId),
      ]);

      const accountNameMap = new Map(accounts.map((a) => [a.account_id, a.name]));
      const accountBalances = new Map<string, { liquidCashUsdc: number; investedUsycUsdc: number }>();

      for (const acc of accounts) {
        let liquidCashUsdc = 0;
        let investedUsycUsdc = 0;
        try {
          const trip = await dynamicRecords.getTripartiteBalance(acc.account_id);
          liquidCashUsdc = Number(trip.liquidCashUsdc || 0);
          investedUsycUsdc = Number(trip.investedYieldUsdc || 0);
        } catch {
          liquidCashUsdc = 0;
          investedUsycUsdc = 0;
        }
        accountBalances.set(acc.account_id, { liquidCashUsdc, investedUsycUsdc });
      }

      const upcomingLiabilities = liabilitiesRes.rows.map((row: any) => {
        const dueDate = new Date(row.due_date);
        const hoursUntilDue = Number(((dueDate.getTime() - nowMs) / 3_600_000).toFixed(2));
        const amountNum = round6(Number(row.amount_usdc) || 0);
        const rail = row.preferred_payment_rail || "DISBURSAL_VAULT";
        const bal = accountBalances.get(row.account_id);
        const liquidCashUsdc = bal?.liquidCashUsdc ?? 0;
        const shortfallNum = round6(Math.max(0, amountNum - liquidCashUsdc));
        return {
          liabilityId: row.liability_id,
          accountId: row.account_id,
          accountName: accountNameMap.get(row.account_id) || row.account_id,
          vendorId: row.vendor_id,
          vendorName: row.vendor_name || row.vendor_id,
          title: row.title,
          category: row.category,
          amountUsdc: amountNum.toFixed(6),
          dueDate: dueDate.toISOString(),
          status: row.status,
          preferredPaymentRail: rail,
          preferredRail: rail,
          paymentSubMethod: row.payment_sub_method || null,
          cashReady: shortfallNum === 0,
          shortfallUsdc: shortfallNum.toFixed(6),
          isOverdue: dueDate.getTime() < nowMs,
          hoursUntilDue,
        };
      });

      const byAccount = new Map<string, typeof upcomingLiabilities>();
      for (const lia of upcomingLiabilities) {
        const list = byAccount.get(lia.accountId) || [];
        list.push(lia);
        byAccount.set(lia.accountId, list);
      }

      const accountShortfalls = [];
      let totalDueUsdc = 0;
      let totalShortfallUsdc = 0;
      let totalRecommendedRecallUsdc = 0;

      for (const acc of accounts) {
        const accLiabilities = byAccount.get(acc.account_id) || [];
        const bal = accountBalances.get(acc.account_id) || { liquidCashUsdc: 0, investedUsycUsdc: 0 };
        const liquidCashUsdc = bal.liquidCashUsdc;
        const investedUsycUsdc = bal.investedUsycUsdc;

        const accDue = round6(accLiabilities.reduce((sum, item) => sum + Number(item.amountUsdc), 0));
        const shortfallUsdc = round6(Math.max(0, accDue - liquidCashUsdc));
        const requiresRecall = shortfallUsdc > 0;
        const canCoverFromUsyc = investedUsycUsdc >= shortfallUsdc;
        const recommendedRecallUsdc = requiresRecall
          ? round6(Math.min(shortfallUsdc, investedUsycUsdc))
          : 0;

        totalDueUsdc = round6(totalDueUsdc + accDue);
        totalShortfallUsdc = round6(totalShortfallUsdc + shortfallUsdc);
        totalRecommendedRecallUsdc = round6(totalRecommendedRecallUsdc + recommendedRecallUsdc);

        accountShortfalls.push({
          accountId: acc.account_id,
          accountName: acc.name,
          role: acc.role,
          liquidCashUsdc: round6(liquidCashUsdc).toFixed(6),
          investedUsycUsdc: round6(investedUsycUsdc).toFixed(6),
          totalDueUsdc: accDue.toFixed(6),
          shortfallUsdc: shortfallUsdc.toFixed(6),
          recommendedRecallUsdc: recommendedRecallUsdc.toFixed(6),
          cashReady: !requiresRecall,
          requiresRecall,
          canCoverFromUsyc,
          liabilitiesCount: accLiabilities.length,
        });
      }

      sendJson(200, {
        success: true,
        data: {
          windowHours,
          upcomingLiabilities,
          accountShortfalls,
          totalDueUsdc: totalDueUsdc.toFixed(6),
          totalShortfallUsdc: totalShortfallUsdc.toFixed(6),
          totalRecommendedRecallUsdc: totalRecommendedRecallUsdc.toFixed(6),
        },
      });
      return true;
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "RADAR_FAILED",
        message: err?.message || "Failed to compute payables radar.",
      });
      return true;
    }
  }

  // ---------------------------------------------------------------------------
  // 2. POST /api/liabilities/discover
  // ---------------------------------------------------------------------------
  if (pathname === "/api/liabilities/discover" && method === "POST") {
    if (!enforceMutationRbac(ctx, "run liability discovery")) return true;
    try {
      const body = (await parseBody<{ source?: string; accountId?: string }>()) || {};
      const accounts = await TreasuryAccountsRepo.getAccountsByCompany(companyId);

      if (body.accountId) {
        const owned = accounts.find((a) => a.account_id === body.accountId);
        if (!owned) {
          sendJson(404, {
            success: false,
            error: "ACCOUNT_NOT_FOUND",
            message: `Account '${body.accountId}' not found for this organization.`,
          });
          return true;
        }
      }

      const [liabilities, existingPending] = await Promise.all([
        LiabilityRepo.getLiabilitiesByCompany(
          companyId,
          body.accountId ? { accountId: body.accountId } : undefined
        ),
        RecurringProposalRepo.getPendingProposals(companyId),
      ]);

      const pendingKeySet = new Set<string>();
      for (const prop of existingPending) {
        const d = typeof prop.details === "string" ? JSON.parse(prop.details) : prop.details;
        const key = `${prop.account_id}::${prop.vendor_id}::${String(d?.title || "").trim().toLowerCase()}`;
        pendingKeySet.add(key);
      }

      const scheduledKeySet = new Set<string>();
      for (const lia of liabilities) {
        if (lia.status === "SCHEDULED" || lia.status === "AWAITING_APPROVAL") {
          const key = `${lia.account_id}::${lia.vendor_id}::${lia.title.trim().toLowerCase()}`;
          scheduledKeySet.add(key);
        }
      }

      let discoveredCount = 0;
      const seenCandidateKeys = new Set<string>();

      for (const lia of liabilities) {
        const freq = String(lia.frequency_cron || "").toUpperCase();
        const isRecurring = Boolean(freq) && freq !== "ONE_OFF";
        const isSettled = lia.status === "DISBURSED" || lia.status === "SETTLED";
        if (!isRecurring || !isSettled) continue;

        const key = `${lia.account_id}::${lia.vendor_id}::${lia.title.trim().toLowerCase()}`;
        if (pendingKeySet.has(key) || scheduledKeySet.has(key) || seenCandidateKeys.has(key)) {
          continue;
        }
        seenCandidateKeys.add(key);

        const nextDue = new Date(lia.due_date);
        if (freq.includes("WEEK")) {
          nextDue.setDate(nextDue.getDate() + 7);
        } else if (freq.includes("QUARTER")) {
          nextDue.setMonth(nextDue.getMonth() + 3);
        } else if (freq.includes("YEAR") || freq.includes("ANNUAL")) {
          nextDue.setFullYear(nextDue.getFullYear() + 1);
        } else {
          nextDue.setMonth(nextDue.getMonth() + 1);
        }
        if (nextDue.getTime() < Date.now()) {
          nextDue.setTime(Date.now() + 30 * 86_400_000);
        }

        await RecurringProposalRepo.submitProposal({
          actionType: "ADD",
          liabilityId: lia.liability_id,
          accountId: lia.account_id,
          vendorId: lia.vendor_id,
          proposedBy: body.source ? `LiabilityDiscovery:${body.source}` : "LiabilityRadarAgent",
          details: {
            title: lia.title,
            category: lia.category,
            amountUsdc: Number(lia.amount_usdc).toFixed(6),
            payoutAddress: lia.payout_address || "",
            frequencyCron: lia.frequency_cron || "MONTHLY",
            dueDateIso: nextDue.toISOString(),
            poReference: lia.source_po_hash || undefined,
            documentHash: lia.source_invoice_hash || undefined,
            rationale: `Detected recurring settled liability '${lia.title}' (${lia.frequency_cron}) without an upcoming scheduled cycle.`,
          },
          isHumanInitiated: false,
        });
        discoveredCount++;
      }

      const proposals = await RecurringProposalRepo.getPendingProposals(companyId);

      sendJson(200, {
        success: true,
        data: {
          discoveredCount,
          proposals,
          message:
            discoveredCount > 0
              ? `Discovered ${discoveredCount} new recurring liability proposal(s) awaiting review.`
              : `Discovery scan complete. ${proposals.length} pending proposal(s) in queue.`,
        },
      });
      return true;
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "DISCOVERY_FAILED",
        message: err?.message || "Failed to execute liability discovery.",
      });
      return true;
    }
  }

  // ---------------------------------------------------------------------------
  // 3. POST /api/liabilities/proposals/:id/approve | reject
  // ---------------------------------------------------------------------------
  const proposalDecisionMatch = pathname.match(/^\/api\/liabilities\/proposals\/([^/]+)\/(approve|reject)$/);
  if (proposalDecisionMatch && method === "POST") {
    if (!enforceMutationRbac(ctx, "decide recurring liability proposals")) return true;
    try {
      const proposalId = decodeURIComponent(proposalDecisionMatch[1]);
      const action = proposalDecisionMatch[2];
      const body =
        (await parseBody<{ instruction?: string; adminInstruction?: string; reason?: string }>()) || {};
      const instruction = body.adminInstruction || body.instruction || body.reason;

      const existing = await RecurringProposalRepo.getProposalById(proposalId);
      if (!existing) {
        sendJson(404, {
          success: false,
          error: "PROPOSAL_NOT_FOUND",
          message: `Proposal '${proposalId}' not found.`,
        });
        return true;
      }

      const ownedAccount = await TreasuryAccountsRepo.getAccountByIdAndCompany(
        existing.account_id,
        companyId
      );
      if (!ownedAccount) {
        sendJson(404, {
          success: false,
          error: "PROPOSAL_NOT_FOUND",
          message: `Proposal '${proposalId}' not found for this organization.`,
        });
        return true;
      }

      const proposal =
        action === "approve"
          ? await RecurringProposalRepo.approveProposal(proposalId, instruction)
          : await RecurringProposalRepo.rejectProposal(proposalId, instruction);

      sendJson(200, {
        success: true,
        data: { proposal },
      });
      return true;
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "PROPOSAL_DECISION_FAILED",
        message: err?.message || "Failed to process proposal decision.",
      });
      return true;
    }
  }

  // ---------------------------------------------------------------------------
  // 4. GET /api/liabilities/price-creep
  // ---------------------------------------------------------------------------
  if (pathname === "/api/liabilities/price-creep" && method === "GET") {
    try {
      const res = await DbClient.query(
        `SELECT al.liability_id, al.account_id, al.vendor_id, v.name AS vendor_name,
                al.title, al.category, al.amount_usdc, al.due_date, al.created_at, al.updated_at, al.status
         FROM account_liabilities al
         LEFT JOIN vendor_master_registry v
           ON v.vendor_id = al.vendor_id AND v.company_id = al.company_id
         WHERE al.company_id = $1
           AND al.status != 'CANCELLED'
         ORDER BY al.due_date ASC, al.created_at ASC;`,
        [companyId]
      );

      const groups = new Map<string, any[]>();
      for (const row of res.rows) {
        const descriptor = String(row.title || row.category || "").trim().toLowerCase();
        const key = `${row.vendor_id}::${descriptor}`;
        const list = groups.get(key) || [];
        list.push(row);
        groups.set(key, list);
      }

      const alerts: PriceCreepAlert[] = [];

      for (const records of groups.values()) {
        if (records.length < 2) continue;
        const latest = records[records.length - 1];
        const priorAmounts = records
          .slice(0, -1)
          .map((r) => Number(r.amount_usdc))
          .filter((n) => Number.isFinite(n) && n > 0);

        if (priorAmounts.length === 0) continue;

        const baseline = computeMedian(priorAmounts);
        const current = Number(latest.amount_usdc);
        if (baseline <= 0 || !Number.isFinite(current)) continue;

        const deltaUsdc = current - baseline;
        const deltaPct = (deltaUsdc / baseline) * 100;

        if (deltaPct >= 5) {
          alerts.push({
            alertId: `PC_${latest.liability_id}`,
            liabilityId: latest.liability_id,
            vendorId: latest.vendor_id,
            vendorName: latest.vendor_name || latest.vendor_id,
            title: latest.title,
            baselineAmountUsdc: round6(baseline),
            currentAmountUsdc: round6(current),
            deltaUsdc: round6(deltaUsdc),
            deltaPct: Number(deltaPct.toFixed(2)),
            detectedAt: new Date(latest.updated_at || latest.created_at || Date.now()).toISOString(),
            severity: deltaPct >= 15 ? "CRITICAL" : "WARNING",
          });
        }
      }

      alerts.sort((a, b) => b.deltaPct - a.deltaPct);

      sendJson(200, {
        success: true,
        data: { alerts },
      });
      return true;
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "PRICE_CREEP_SCAN_FAILED",
        message: err?.message || "Failed to analyze price-creep anomalies.",
      });
      return true;
    }
  }

  // ---------------------------------------------------------------------------
  // 5. POST /api/payables/pay
  // ---------------------------------------------------------------------------
  if (pathname === "/api/payables/pay" && method === "POST") {
    if (!enforceMutationRbac(ctx, "initiate vendor payments")) return true;
    try {
      const body = await parseBody<{
        vendorId?: string;
        primaryAccountId?: string;
        amountUsdc?: number | string;
        rail?: RoutablePaymentRail;
        subMethod?: string;
        invoiceRef?: string;
        poReference?: string;
        declaredReason?: string;
        payoutAddress?: string;
        bankAccountId?: string;
        paymentEndpointUrl?: string;
        adminSignature?: string;
        sprsRequestId?: string;
        clearanceCode?: string;
        dryRun?: boolean;
        category?: string;
        deliveryProofHash?: string;
      }>();

      if (!body || typeof body !== "object") {
        sendJson(400, {
          success: false,
          error: "INVALID_BODY",
          message: "Request body must be a JSON object.",
        });
        return true;
      }

      if (!body.vendorId || !body.primaryAccountId) {
        sendJson(400, {
          success: false,
          error: "MISSING_FIELDS",
          message: "vendorId and primaryAccountId are required.",
        });
        return true;
      }

      const amountNum = Number(body.amountUsdc);
      if (!Number.isFinite(amountNum) || amountNum <= 0) {
        sendJson(400, {
          success: false,
          error: "INVALID_AMOUNT",
          message: "amountUsdc must be a positive number.",
        });
        return true;
      }

      const decimalParts = String(body.amountUsdc).split(".");
      if (decimalParts.length === 2 && decimalParts[1].length > 6) {
        sendJson(400, {
          success: false,
          error: "PRECISION_VIOLATION",
          message: "amountUsdc cannot exceed 6 decimal places (Rule 5).",
        });
        return true;
      }

      const account = await TreasuryAccountsRepo.getAccountByIdAndCompany(
        body.primaryAccountId,
        companyId
      );
      if (!account) {
        sendJson(404, {
          success: false,
          error: "ACCOUNT_NOT_FOUND",
          message: `Account '${body.primaryAccountId}' not found for this organization.`,
        });
        return true;
      }

      const vendor = await VendorMasterRepo.getVendorById(body.vendorId, companyId);
      const isPayrollAccount =
        account.role === "PAYROLL" || account.account_id.toLowerCase().includes("payroll");
      const isPayrollVendor =
        String(body.category || "").toUpperCase() === "PAYROLL" ||
        String((vendor as any)?.authorized_category || "").toUpperCase() === "PAYROLL" ||
        body.vendorId.toLowerCase().includes("payroll");

      const resolvedRail: RoutablePaymentRail =
        body.rail || ((vendor as any)?.payout_rail as RoutablePaymentRail) || "DISBURSAL_VAULT";

      if (body.dryRun === true) {
        const dynamicRecords = new DynamicRecordsService();
        let liquidUsdc = 0;
        let availableUsdc = 0;
        try {
          const trip = await dynamicRecords.getTripartiteBalance(account.account_id);
          liquidUsdc = Number(trip.liquidCashUsdc || 0);
          availableUsdc = Number(trip.availableBalanceUsdc || 0);
        } catch {
          liquidUsdc = 0;
          availableUsdc = 0;
        }

        const balancePassed = availableUsdc >= amountNum;
        const needsRecall = liquidUsdc < amountNum && availableUsdc >= amountNum;

        const addressMismatch = Boolean(
          vendor &&
            body.payoutAddress &&
            vendor.verified_payout_address &&
            vendor.verified_payout_address.toLowerCase() !== body.payoutAddress.toLowerCase()
        );
        const vendorPassed = Boolean(vendor) && !addressMismatch;
        const payrollPassed = !(isPayrollAccount && !isPayrollVendor);
        const requiresThreeWay = amountNum >= 1000 && resolvedRail !== "GATEWAY_X402";
        const threeWayPassed = !requiresThreeWay || Boolean(body.poReference);

        const policyChecks = [
          {
            code: "ACCOUNT_BALANCE",
            label: "Account Liquidity & USYC Coverage",
            passed: balancePassed,
            detail: balancePassed
              ? needsRecall
                ? `Liquid cash ($${liquidUsdc.toFixed(2)}) requires auto-recall from USYC; total available $${availableUsdc.toFixed(2)} covers $${amountNum.toFixed(2)}.`
                : `Liquid cash ($${liquidUsdc.toFixed(2)}) covers $${amountNum.toFixed(2)}.`
              : `Insufficient available balance ($${availableUsdc.toFixed(2)}) for $${amountNum.toFixed(2)}.`,
          },
          {
            code: "VENDOR_VERIFIED",
            label: "Vendor Registry & Rule-3 Change Lock",
            passed: vendorPassed,
            detail: !vendor
              ? `Vendor '${body.vendorId}' is not registered for this organization.`
              : addressMismatch
                ? `Payout address mismatch against locked Vendor Master address (change_lock=${vendor.change_lock}).`
                : `Vendor verified in master registry (change_lock=${vendor.change_lock}).`,
          },
          {
            code: "PAYROLL_PROTECTION",
            label: "Payroll Ring-Fence Protection",
            passed: payrollPassed,
            detail: payrollPassed
              ? "Account role permits this vendor disbursement."
              : `Account '${account.account_id}' is a protected PAYROLL account; non-payroll payouts are blocked.`,
          },
          {
            code: "THREE_WAY_MATCH",
            label: "Three-Way Match Policy (>= $1,000)",
            passed: threeWayPassed,
            detail: !requiresThreeWay
              ? "Below $1,000 threshold or x402 rail; 3-way match not required."
              : threeWayPassed
                ? `PO reference '${body.poReference}' supplied for 3-way match.`
                : "PO reference is required for disbursements >= $1,000.",
          },
        ];

        const allPassed = policyChecks.every((c) => c.passed);

        sendJson(200, {
          success: true,
          data: {
            status: allPassed ? "PRECHECK_PASSED" : "PRECHECK_FAILED",
            railUsed: resolvedRail,
            policyChecks,
          },
        });
        return true;
      }

      if (isPayrollAccount && !isPayrollVendor) {
        sendJson(403, {
          success: false,
          error: "PAYROLL_PROTECTED",
          message: `Account '${account.account_id}' is a protected PAYROLL account and cannot disburse to non-payroll vendor '${body.vendorId}'.`,
        });
        return true;
      }

      let beneficiaryBank: RouterDisbursalIntent["beneficiaryBank"];
      if (body.bankAccountId) {
        const bankRecord = await VendorBankRepo.getBankAccountById(body.bankAccountId);
        if (
          !bankRecord ||
          bankRecord.vendor_id !== body.vendorId ||
          (bankRecord.company_id && bankRecord.company_id !== companyId)
        ) {
          sendJson(404, {
            success: false,
            error: "BANK_ACCOUNT_NOT_FOUND",
            message: `Bank account '${body.bankAccountId}' not found for vendor '${body.vendorId}'.`,
          });
          return true;
        }
        beneficiaryBank = {
          accountHolderName: bankRecord.account_holder_name,
          ibanOrAccountNumber: bankRecord.iban_account_number,
          routingOrSwift: bankRecord.routing_swift,
          bankCountry: bankRecord.bank_country || "US",
          bankName: bankRecord.bank_name,
          paymentSubMethod: body.subMethod || bankRecord.payment_sub_method || "FEDWIRE",
          cardLast4: bankRecord.card_last4 || undefined,
          cardToken: bankRecord.card_token || undefined,
          cardNetwork: bankRecord.card_network || undefined,
        };
      }

      const intent: RouterDisbursalIntent = {
        intentId: `PAY_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        primaryAccountId: account.account_id,
        vendorId: body.vendorId,
        vendorName: vendor?.name || body.vendorId,
        amountUsdc: amountNum,
        payoutAddress: body.payoutAddress || vendor?.verified_payout_address || undefined,
        serviceUrl: body.paymentEndpointUrl || (vendor as any)?.payment_endpoint_url || undefined,
        beneficiaryBank,
        declaredReason:
          body.declaredReason || `Guided AP payment to ${vendor?.name || body.vendorId}`,
        invoiceId: body.invoiceRef,
        poReference: body.poReference,
        category: body.category || (isPayrollVendor ? "PAYROLL" : "VENDOR_PAYMENT"),
        deliveryProofHash: body.deliveryProofHash,
        requireThreeWayMatch: Boolean(body.poReference && body.deliveryProofHash),
        sprsRequestId: body.sprsRequestId,
        companyId,
      };

      const router = new UniversalPaymentRouter();
      const result = await router.routeAndExecute({
        intent,
        overrideRail: body.rail,
        adminSignature: body.adminSignature as `0x${string}` | undefined,
        clearanceCode: body.clearanceCode,
        sprsRequestId: body.sprsRequestId,
      });

      sendJson(200, {
        success: true,
        data: {
          status: result.status,
          railUsed: result.rail,
          txHash: result.txHash || null,
          payoutId: result.fiatPayoutId || result.gatewaySettlementRef || result.intentId,
          sprsRequestId: result.sprsRequestId || null,
          clearanceCode: body.clearanceCode || null,
          routeType: result.subMethod || body.subMethod || result.rail,
          message:
            result.error ||
            (result.success
              ? `Payment ${result.status} via ${result.rail}.`
              : `Payment returned status ${result.status}.`),
          journalSequenceId: result.journalSequenceId || null,
        },
      });
      return true;
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "PAYMENT_EXECUTION_FAILED",
        message: err?.message || "Failed to execute vendor payment.",
      });
      return true;
    }
  }

  // ---------------------------------------------------------------------------
  // 6A. GET /api/fiat-payouts
  // ---------------------------------------------------------------------------
  if (pathname === "/api/fiat-payouts" && method === "GET") {
    try {
      const [records, vendors] = await Promise.all([
        FiatPayoutRepo.getPayoutsByCompany(companyId, 100),
        VendorMasterRepo.getAllVendors(companyId),
      ]);
      const vendorNameMap = new Map(vendors.map((v) => [v.vendor_id, v.name]));
      const payouts = records.map((r) =>
        mapFiatPayout(r, companyId, vendorNameMap.get(r.vendor_id))
      );

      sendJson(200, {
        success: true,
        data: { payouts },
      });
      return true;
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "FIAT_PAYOUTS_FAILED",
        message: err?.message || "Failed to load fiat payouts.",
      });
      return true;
    }
  }

  // ---------------------------------------------------------------------------
  // 6B. GET /api/payments
  // ---------------------------------------------------------------------------
  if (pathname === "/api/payments" && method === "GET") {
    try {
      const filterRail = url.searchParams.get("rail")?.toUpperCase() || null;
      const filterAccountId = url.searchParams.get("accountId") || null;
      const filterVendorId = url.searchParams.get("vendorId") || null;
      const filterStatus = url.searchParams.get("status")?.toUpperCase() || null;

      const [fiatRecords, journalEntries, settledLiabilitiesRes, swapRecords, vendors] =
        await Promise.all([
          FiatPayoutRepo.getPayoutsByCompany(companyId, 100),
          MasterJournalRepo.getEntriesByCompany(companyId, 200),
          DbClient.query(
            `SELECT * FROM account_liabilities
             WHERE company_id = $1 AND status IN ('DISBURSED', 'SETTLED')
             ORDER BY updated_at DESC
             LIMIT 100;`,
            [companyId]
          ),
          TokenSwapRepo.getSwapsByCompany(companyId, 100),
          VendorMasterRepo.getAllVendors(companyId),
        ]);

      const vendorNameMap = new Map(vendors.map((v) => [v.vendor_id, v.name]));
      const payments: UnifiedPaymentItem[] = [];

      for (const r of fiatRecords) {
        payments.push({
          paymentId: r.payout_id,
          source: "FIAT_PAYOUT",
          accountId: r.account_id,
          vendorId: r.vendor_id,
          vendorName: vendorNameMap.get(r.vendor_id) || r.vendor_id,
          amountUsdc: Number(r.amount_usdc),
          feeUsdc: Number(r.fee_usdc || 0),
          rail: "FIAT_PAYOUT",
          subMethod: r.sub_method || "FEDWIRE",
          status: r.status,
          reference: r.invoice_ref || r.circle_payout_ref || null,
          txHash: r.burn_tx_hash || null,
          sprsRequestId: r.sprs_request_id || null,
          createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
          settledAt: r.settled_at ? new Date(r.settled_at).toISOString() : null,
        });
      }

      for (const entry of journalEntries) {
        if (!entry.action_type || !entry.action_type.startsWith("DISBURSAL_")) continue;
        const rail = entry.action_type.replace(/^DISBURSAL_/, "");
        const debitParts = String(entry.debit_account || "").split(":");
        const vendorId = debitParts.length >= 3 ? debitParts[debitParts.length - 1] : "unknown";
        const ts = entry.timestamp ? new Date(entry.timestamp).toISOString() : new Date().toISOString();

        payments.push({
          paymentId: `JRN_${entry.sequence_id || entry.current_hash.slice(0, 12)}`,
          source: "JOURNAL",
          accountId: entry.account_id,
          vendorId,
          vendorName: vendorNameMap.get(vendorId) || vendorId,
          amountUsdc: Number(entry.amount_usdc),
          feeUsdc: 0,
          rail,
          subMethod: null,
          status: "SETTLED",
          reference: entry.document_ref || null,
          txHash: null,
          sprsRequestId: null,
          createdAt: ts,
          settledAt: ts,
        });
      }

      for (const row of settledLiabilitiesRes.rows) {
        const ts = new Date(row.updated_at || row.created_at || Date.now()).toISOString();
        payments.push({
          paymentId: `LIA_${row.liability_id}`,
          source: "LIABILITY",
          accountId: row.account_id,
          vendorId: row.vendor_id,
          vendorName: vendorNameMap.get(row.vendor_id) || row.vendor_id,
          amountUsdc: Number(row.amount_usdc),
          feeUsdc: 0,
          rail: row.preferred_payment_rail || "DISBURSAL_VAULT",
          subMethod: row.payment_sub_method || null,
          status: row.status,
          reference: row.source_invoice_hash || row.source_po_hash || row.title || null,
          txHash: null,
          sprsRequestId: null,
          createdAt: ts,
          settledAt: ts,
        });
      }

      for (const swap of swapRecords) {
        const ts = swap.created_at
          ? new Date(swap.created_at).toISOString()
          : new Date().toISOString();
        payments.push({
          paymentId: swap.swap_id,
          source: "TOKEN_SWAP",
          accountId: swap.account_id,
          vendorId: `SWAP_${swap.to_token}`,
          vendorName: `${swap.from_token} → ${swap.to_token} (${swap.route_aggregator})`,
          amountUsdc: Number(swap.from_amount),
          feeUsdc: 0,
          rail: "TOKEN_SWAP",
          subMethod: swap.route_aggregator || "LiFi",
          status: swap.status,
          reference: `${swap.from_chain}:${swap.from_token}->${swap.to_chain}:${swap.to_token}`,
          txHash: swap.tx_hash || null,
          sprsRequestId: null,
          createdAt: ts,
          settledAt: swap.status === "COMPLETED" ? ts : null,
        });
      }

      const filtered = payments
        .filter((p) => {
          if (filterRail && p.rail.toUpperCase() !== filterRail) return false;
          if (filterAccountId && p.accountId !== filterAccountId) return false;
          if (filterVendorId && p.vendorId !== filterVendorId) return false;
          if (filterStatus && p.status.toUpperCase() !== filterStatus) return false;
          return true;
        })
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      sendJson(200, {
        success: true,
        data: { payments: filtered },
      });
      return true;
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "PAYMENTS_QUERY_FAILED",
        message: err?.message || "Failed to load unified payment history.",
      });
      return true;
    }
  }

  // ---------------------------------------------------------------------------
  // 8A. DELETE /api/vendors/:id/banks/:bankId
  // ---------------------------------------------------------------------------
  const deleteBankMatch = pathname.match(/^\/api\/vendors\/([^/]+)\/banks\/([^/]+)$/);
  if (deleteBankMatch && method === "DELETE") {
    if (!enforceMutationRbac(ctx, "delete vendor bank accounts")) return true;
    try {
      const vendorId = decodeURIComponent(deleteBankMatch[1]);
      const bankId = decodeURIComponent(deleteBankMatch[2]);

      const vendor = await VendorMasterRepo.getVendorById(vendorId, companyId);
      if (!vendor) {
        sendJson(404, {
          success: false,
          error: "VENDOR_NOT_FOUND",
          message: `Vendor '${vendorId}' not found for this organization.`,
        });
        return true;
      }

      const res = await DbClient.query(
        `DELETE FROM vendor_bank_accounts
         WHERE bank_account_id = $1 AND vendor_id = $2 AND company_id = $3;`,
        [bankId, vendorId, companyId]
      );

      if ((res.rowCount ?? 0) === 0) {
        sendJson(404, {
          success: false,
          error: "BANK_ACCOUNT_NOT_FOUND",
          message: `Bank account '${bankId}' not found for vendor '${vendorId}'.`,
        });
        return true;
      }

      sendJson(200, {
        success: true,
        data: { deleted: true },
      });
      return true;
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "BANK_DELETE_FAILED",
        message: err?.message || "Failed to delete vendor bank account.",
      });
      return true;
    }
  }

  // ---------------------------------------------------------------------------
  // 8B. POST /api/vendors/:id/banks
  // ---------------------------------------------------------------------------
  const addBankMatch = pathname.match(/^\/api\/vendors\/([^/]+)\/banks$/);
  if (addBankMatch && method === "POST") {
    if (!enforceMutationRbac(ctx, "add vendor bank accounts")) return true;
    try {
      const vendorId = decodeURIComponent(addBankMatch[1]);
      const vendor = await VendorMasterRepo.getVendorById(vendorId, companyId);
      if (!vendor) {
        sendJson(404, {
          success: false,
          error: "VENDOR_NOT_FOUND",
          message: `Vendor '${vendorId}' not found for this organization.`,
        });
        return true;
      }

      const body = await parseBody<{
        accountHolderName?: string;
        ibanAccountNumber?: string;
        routingSwift?: string;
        bankName?: string;
        bankCountry?: string;
        paymentSubMethod?: string;
      }>();

      if (!body?.accountHolderName || !body?.ibanAccountNumber || !body?.routingSwift) {
        sendJson(400, {
          success: false,
          error: "MISSING_FIELDS",
          message: "accountHolderName, ibanAccountNumber, and routingSwift are required.",
        });
        return true;
      }

      const created = await VendorBankRepo.createBankAccount({
        vendor_id: vendorId,
        company_id: companyId,
        account_holder_name: body.accountHolderName,
        iban_account_number: body.ibanAccountNumber,
        routing_swift: body.routingSwift,
        bank_name: body.bankName,
        bank_country: body.bankCountry || "US",
        payment_sub_method: body.paymentSubMethod || "FEDWIRE",
        is_verified: true,
        verified_by_admin: resolveActorId(ctx),
      });

      sendJson(201, {
        success: true,
        data: { bank: mapBankOrCard(created) },
      });
      return true;
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "BANK_CREATE_FAILED",
        message: err?.message || "Failed to create vendor bank account.",
      });
      return true;
    }
  }

  // ---------------------------------------------------------------------------
  // 8C. POST /api/vendors/:id/cards
  // ---------------------------------------------------------------------------
  const addCardMatch = pathname.match(/^\/api\/vendors\/([^/]+)\/cards$/);
  if (addCardMatch && method === "POST") {
    if (!enforceMutationRbac(ctx, "add vendor push-to-card rails")) return true;
    try {
      const vendorId = decodeURIComponent(addCardMatch[1]);
      const vendor = await VendorMasterRepo.getVendorById(vendorId, companyId);
      if (!vendor) {
        sendJson(404, {
          success: false,
          error: "VENDOR_NOT_FOUND",
          message: `Vendor '${vendorId}' not found for this organization.`,
        });
        return true;
      }

      const body = await parseBody<{
        accountHolderName?: string;
        cardLast4?: string;
        cardNetwork?: string;
        cardToken?: string;
        bankCountry?: string;
      }>();

      const cardLast4 = String(body?.cardLast4 || "").trim();
      const cardNetwork = String(body?.cardNetwork || "").trim();

      if (!/^\d{4}$/.test(cardLast4) || !cardNetwork) {
        sendJson(400, {
          success: false,
          error: "INVALID_CARD_FIELDS",
          message: "cardLast4 (4 digits) and cardNetwork are required.",
        });
        return true;
      }

      const created = await VendorBankRepo.createBankAccount({
        vendor_id: vendorId,
        company_id: companyId,
        account_holder_name: body?.accountHolderName || vendor.name,
        iban_account_number: `CARD_${cardLast4}_${Date.now()}`,
        routing_swift: cardNetwork,
        bank_name: `${cardNetwork} Push-to-Card`,
        bank_country: body?.bankCountry || "US",
        payment_sub_method: "PUSH_TO_CARD",
        card_last4: cardLast4,
        card_network: cardNetwork,
        card_token:
          body?.cardToken ||
          `tok_${cardNetwork.toLowerCase().replace(/\s+/g, "_")}_${cardLast4}_${Date.now()}`,
        is_verified: true,
        verified_by_admin: resolveActorId(ctx),
      });

      sendJson(201, {
        success: true,
        data: { card: mapBankOrCard(created) },
      });
      return true;
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "CARD_CREATE_FAILED",
        message: err?.message || "Failed to add vendor push-to-card rail.",
      });
      return true;
    }
  }

  // ---------------------------------------------------------------------------
  // 8D. POST /api/vendors/:id/allowlist
  // ---------------------------------------------------------------------------
  const allowlistMatch = pathname.match(/^\/api\/vendors\/([^/]+)\/allowlist$/);
  if (allowlistMatch && method === "POST") {
    if (!enforceMutationRbac(ctx, "update vendor DisbursalVault allowlist")) return true;
    try {
      const vendorId = decodeURIComponent(allowlistMatch[1]);
      const vendor = await VendorMasterRepo.getVendorById(vendorId, companyId);
      if (!vendor) {
        sendJson(404, {
          success: false,
          error: "VENDOR_NOT_FOUND",
          message: `Vendor '${vendorId}' not found for this organization.`,
        });
        return true;
      }

      const body = await parseBody<{ allowlisted?: boolean }>();
      if (typeof body?.allowlisted !== "boolean") {
        sendJson(400, {
          success: false,
          error: "INVALID_PARAM",
          message: "allowlisted must be a boolean.",
        });
        return true;
      }

      const existingPref = await VendorPaymentPreferenceRepo.getPreference(vendorId).catch(() => null);
      await VendorPaymentPreferenceRepo.setPreference({
        vendor_id: vendorId,
        preferred_rail: existingPref?.preferred_rail || ((vendor as any).payout_rail as any) || "DISBURSAL_VAULT",
        preferred_sub_method: existingPref?.preferred_sub_method || null,
        crypto_wallet_address: existingPref?.crypto_wallet_address || vendor.verified_payout_address || null,
        crypto_chain_id: existingPref?.crypto_chain_id ?? 5042002,
        crypto_token_symbol: existingPref?.crypto_token_symbol || "USDC",
        bank_account_id: existingPref?.bank_account_id || null,
        service_endpoint_url: existingPref?.service_endpoint_url || (vendor as any).payment_endpoint_url || null,
        session_key_id: existingPref?.session_key_id || null,
        configuration_payload: {
          ...(existingPref?.configuration_payload || {}),
          allowlistedOnVault: body.allowlisted,
          allowlistUpdatedBy: resolveActorId(ctx),
          allowlistUpdatedAt: new Date().toISOString(),
        },
      });

      sendJson(200, {
        success: true,
        data: {
          vendorId,
          allowlisted: body.allowlisted,
        },
      });
      return true;
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "ALLOWLIST_UPDATE_FAILED",
        message: err?.message || "Failed to update vendor vault allowlist status.",
      });
      return true;
    }
  }

  // ---------------------------------------------------------------------------
  // 8E. POST /api/vendors/:id/unlock-rule3
  // ---------------------------------------------------------------------------
  const unlockRule3Match = pathname.match(/^\/api\/vendors\/([^/]+)\/unlock-rule3$/);
  if (unlockRule3Match && method === "POST") {
    if (!enforceMutationRbac(ctx, "unlock Rule-3 vendor change lock")) return true;
    try {
      const vendorId = decodeURIComponent(unlockRule3Match[1]);
      const vendor = await VendorMasterRepo.getVendorById(vendorId, companyId);
      if (!vendor) {
        sendJson(404, {
          success: false,
          error: "VENDOR_NOT_FOUND",
          message: `Vendor '${vendorId}' not found for this organization.`,
        });
        return true;
      }

      const body =
        (await parseBody<{
          reason?: string;
          adminSignature?: string;
          sprsRequestId?: string;
          newPayoutAddress?: string;
          newPaymentEndpointUrl?: string;
        }>()) || {};

      const actor = resolveActorId(ctx);
      const reason = body.reason || "Rule-3 payee substitution change lock unlock requested.";

      if (body.adminSignature || body.sprsRequestId) {
        const lifecycleRes = await VendorLifecycleService.proposeOrUpdateVendor({
          vendorId,
          companyId,
          newPayoutAddress: body.newPayoutAddress as `0x${string}` | undefined,
          newPaymentEndpointUrl: body.newPaymentEndpointUrl,
          reason,
          proposedBy: actor,
          adminSignature: body.adminSignature,
          sprsRequestId: body.sprsRequestId,
        });

        if (lifecycleRes.status === "UPDATED") {
          await VendorMasterRepo.setChangeLock(vendorId, false, companyId);
          sendJson(200, {
            success: true,
            data: {
              status: "UNLOCKED",
              sprsRequestId: body.sprsRequestId || null,
              message: lifecycleRes.message,
              changeLock: false,
            },
          });
          return true;
        }

        sendJson(200, {
          success: true,
          data: {
            status: lifecycleRes.status,
            sprsRequestId: lifecycleRes.sprsRequestId || null,
            message: lifecycleRes.message,
            changeLock: Boolean(vendor.change_lock),
          },
        });
        return true;
      }

      const sprsRequestId = `SPRS_RULE3_${vendorId}_${Date.now()}`;
      await PermissionRequestRepo.createRequest({
        request_id: sprsRequestId,
        company_id: companyId,
        action_type: "VENDOR_RULE3_UNLOCK",
        reason: `Rule-3 change lock unlock requested for vendor ${vendor.name} (${vendorId}) by ${actor}. Rationale: ${reason}`,
        amount_usdc: 0,
        status: "PENDING",
        payload: {
          companyId,
          vendorId,
          vendorName: vendor.name,
          requestedBy: actor,
          newPayoutAddress: body.newPayoutAddress || null,
          newPaymentEndpointUrl: body.newPaymentEndpointUrl || null,
        },
      });

      sendJson(200, {
        success: true,
        data: {
          status: "PENDING_HUMAN_APPROVAL",
          sprsRequestId,
          message: `Rule-3 unlock requires Layer-2 CFO approval. Created SPRS request ${sprsRequestId}.`,
          changeLock: Boolean(vendor.change_lock),
        },
      });
      return true;
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "RULE3_UNLOCK_FAILED",
        message: err?.message || "Failed to process Rule-3 unlock request.",
      });
      return true;
    }
  }

  // ---------------------------------------------------------------------------
  // 7. GET /api/vendors/:id
  // ---------------------------------------------------------------------------
  const vendorDetailMatch = pathname.match(/^\/api\/vendors\/([^/]+)$/);
  if (vendorDetailMatch && method === "GET") {
    try {
      const vendorId = decodeURIComponent(vendorDetailMatch[1]);
      const vendor = await VendorMasterRepo.getVendorById(vendorId, companyId);
      if (!vendor) {
        sendJson(404, {
          success: false,
          error: "VENDOR_NOT_FOUND",
          message: `Vendor '${vendorId}' not found for this organization.`,
        });
        return true;
      }

      const [bankRecords, pref, recentLiabilitiesRes, recentFiatRes] = await Promise.all([
        VendorBankRepo.getBankAccountsByVendor(vendorId, companyId),
        VendorPaymentPreferenceRepo.getPreference(vendorId).catch(() => null),
        DbClient.query(
          `SELECT * FROM account_liabilities
           WHERE company_id = $1 AND vendor_id = $2
           ORDER BY due_date DESC
           LIMIT 25;`,
          [companyId, vendorId]
        ),
        DbClient.query<FiatPayoutRecord>(
          `SELECT * FROM fiat_payout_records
           WHERE company_id = $1 AND vendor_id = $2
           ORDER BY created_at DESC
           LIMIT 25;`,
          [companyId, vendorId]
        ),
      ]);

      const banks = bankRecords.filter((r) => !isCardRecord(r)).map(mapBankOrCard);
      const cards = bankRecords.filter((r) => isCardRecord(r)).map(mapBankOrCard);

      const rawVendor = vendor as any;
      const allowlistedOnVault =
        rawVendor.allowlisted_on_vault !== undefined && rawVendor.allowlisted_on_vault !== null
          ? Boolean(rawVendor.allowlisted_on_vault)
          : Boolean(pref?.configuration_payload?.allowlistedOnVault);

      const mappedVendor = {
        vendorId: vendor.vendor_id,
        companyId: vendor.company_id || companyId,
        name: vendor.name,
        verifiedPayoutAddress: vendor.verified_payout_address || null,
        verifiedByAdmin: vendor.verified_by_admin,
        lastVerifiedAt: vendor.last_verified_at
          ? new Date(vendor.last_verified_at).toISOString()
          : null,
        changeLock: Boolean(vendor.change_lock),
        payoutRail: rawVendor.payout_rail || pref?.preferred_rail || "DISBURSAL_VAULT",
        paymentEndpointUrl: rawVendor.payment_endpoint_url || pref?.service_endpoint_url || null,
        authorizedCategory: rawVendor.authorized_category || null,
        taxId: rawVendor.tax_id || null,
        allowlistedOnVault,
      };

      const recentLiabilities = recentLiabilitiesRes.rows.map((row: any) => ({
        liabilityId: row.liability_id,
        accountId: row.account_id,
        vendorId: row.vendor_id,
        title: row.title,
        category: row.category,
        amountUsdc: Number(row.amount_usdc),
        dueDate: row.due_date ? new Date(row.due_date).toISOString() : null,
        frequencyCron: row.frequency_cron || null,
        status: row.status,
        preferredPaymentRail: row.preferred_payment_rail || "DISBURSAL_VAULT",
        paymentSubMethod: row.payment_sub_method || null,
        createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
      }));

      const recentPayments: UnifiedPaymentItem[] = [
        ...recentFiatRes.rows.map((r) => ({
          paymentId: r.payout_id,
          source: "FIAT_PAYOUT" as const,
          accountId: r.account_id,
          vendorId: r.vendor_id,
          vendorName: vendor.name,
          amountUsdc: Number(r.amount_usdc),
          feeUsdc: Number(r.fee_usdc || 0),
          rail: "FIAT_PAYOUT",
          subMethod: r.sub_method || "FEDWIRE",
          status: r.status,
          reference: r.invoice_ref || r.circle_payout_ref || null,
          txHash: r.burn_tx_hash || null,
          sprsRequestId: r.sprs_request_id || null,
          createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
          settledAt: r.settled_at ? new Date(r.settled_at).toISOString() : null,
        })),
        ...recentLiabilitiesRes.rows
          .filter((row: any) => row.status === "DISBURSED" || row.status === "SETTLED")
          .map((row: any) => {
            const ts = new Date(row.updated_at || row.created_at || Date.now()).toISOString();
            return {
              paymentId: `LIA_${row.liability_id}`,
              source: "LIABILITY" as const,
              accountId: row.account_id,
              vendorId: row.vendor_id,
              vendorName: vendor.name,
              amountUsdc: Number(row.amount_usdc),
              feeUsdc: 0,
              rail: row.preferred_payment_rail || "DISBURSAL_VAULT",
              subMethod: row.payment_sub_method || null,
              status: row.status,
              reference: row.source_invoice_hash || row.source_po_hash || row.title || null,
              txHash: null,
              sprsRequestId: null,
              createdAt: ts,
              settledAt: ts,
            };
          }),
      ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      sendJson(200, {
        success: true,
        data: {
          vendor: mappedVendor,
          banks,
          cards,
          recentLiabilities,
          recentPayments,
        },
      });
      return true;
    } catch (err: any) {
      sendJson(500, {
        success: false,
        error: "VENDOR_DETAIL_FAILED",
        message: err?.message || "Failed to load vendor detail.",
      });
      return true;
    }
  }

  return false;
};
