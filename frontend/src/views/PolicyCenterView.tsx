import React, { useCallback, useEffect, useState } from "react";
import {
  Sliders,
  Layers,
  Save,
  RefreshCw,
  ArrowUp,
  ArrowDown,
  ShieldAlert,
} from "lucide-react";
import {
  getPolicies,
  updatePolicies,
  getWaterfallPolicy,
  updateWaterfallPolicy,
  type GovernancePolicyProfile,
  type RedemptionLatencyTier,
  type WaterfallAccountEntry,
} from "../api/governancePhase3Api";
import {
  Panel,
  Button,
  Badge,
  Field,
  TextInput,
  UsdcInput,
  Select,
  Switch,
  Tabs,
  Banner,
  EmptyState,
  Skeleton,
  type Tone,
} from "../primitives";
import { formatUsdc, isUsdc } from "../money";
import { useAuth } from "../context/AuthContext";

interface PolicyFormState {
  dailyHardCapUsdc: string;
  singleTxHumanGateUsdc: string;
  targetVault: string;
  maxCompanyAllocationRatio: string;
  minSweepAmountUsdc: string;
  redemptionLatencyTier: RedemptionLatencyTier;
  autoSweepEnabled: boolean;
  autoRecallEnabled: boolean;
  maxPriceHikePct: string;
  flagUnregisteredVendors: boolean;
  requireThreeWayMatch: boolean;
  taxHoldbackPct: string;
}

const DEFAULT_FORM: PolicyFormState = {
  dailyHardCapUsdc: "0.000000",
  singleTxHumanGateUsdc: "0.000000",
  targetVault: "",
  maxCompanyAllocationRatio: "0.80",
  minSweepAmountUsdc: "0.000000",
  redemptionLatencyTier: "TIER_A_INSTANT",
  autoSweepEnabled: false,
  autoRecallEnabled: false,
  maxPriceHikePct: "10",
  flagUnregisteredVendors: true,
  requireThreeWayMatch: true,
  taxHoldbackPct: "0",
};

function hydrateFormFromProfile(p: GovernancePolicyProfile): PolicyFormState {
  const sl = p.spending_limits || (p as any).spendingLimits || {};
  const ir = p.investment_rules || (p as any).investmentRules || {};
  const dp = p.declared_policies || (p as any).declaredPolicies || {};
  const dpAt = dp.anomaly_tolerances || dp.anomalyTolerances || {};
  const topAt = p.anomaly_tolerances || (p as any).anomalyTolerances || {};

  const tierRaw = String(
    ir.redemption_latency_tier || ir.redemptionLatencyTier || "TIER_A_INSTANT"
  );
  const validTier: RedemptionLatencyTier =
    tierRaw === "TIER_B_BATCH_T0" || tierRaw === "TIER_C_BATCH_T1"
      ? tierRaw
      : "TIER_A_INSTANT";

  return {
    dailyHardCapUsdc: String(
      sl.daily_hard_cap_usdc ?? sl.dailyHardCapUsdc ?? "0"
    ),
    singleTxHumanGateUsdc: String(
      sl.single_tx_human_gate_threshold_usdc ?? sl.singleTxHumanGateThresholdUsdc ?? "0"
    ),
    targetVault: String(ir.target_vault ?? ir.targetVault ?? ""),
    maxCompanyAllocationRatio: String(
      ir.max_company_allocation_ratio ?? ir.maxCompanyAllocationRatio ?? "0.8"
    ),
    minSweepAmountUsdc: String(
      ir.min_sweep_amount_usdc ?? ir.minSweepAmountUsdc ?? "0"
    ),
    redemptionLatencyTier: validTier,
    autoSweepEnabled: Boolean(ir.auto_sweep_enabled ?? ir.autoSweepEnabled ?? false),
    autoRecallEnabled: Boolean(ir.auto_recall_enabled ?? ir.autoRecallEnabled ?? false),
    maxPriceHikePct: String(
      dpAt.max_price_hike_percentage ??
        dpAt.max_price_hike_pct ??
        dpAt.maxPriceHikePercentage ??
        dpAt.maxPriceHikePct ??
        topAt.max_price_hike_percentage ??
        topAt.max_price_hike_pct ??
        topAt.maxPriceHikePct ??
        dp.max_price_hike_percentage ??
        dp.max_price_hike_pct ??
        dp.maxPriceHikePct ??
        "15"
    ),
    flagUnregisteredVendors: Boolean(
      dpAt.flag_unregistered_vendors ??
        dpAt.flagUnregisteredVendors ??
        topAt.flag_unregistered_vendors ??
        topAt.flagUnregisteredVendors ??
        dp.flag_unregistered_vendors ??
        true
    ),
    requireThreeWayMatch: Boolean(
      dpAt.require_three_way_match ??
        dpAt.requireThreeWayMatch ??
        topAt.require_three_way_match ??
        topAt.requireThreeWayMatch ??
        dp.require_three_way_match ??
        true
    ),
    taxHoldbackPct: String(
      dp.tax_holdback_percentage ??
        dp.tax_holdback_pct ??
        dp.taxHoldbackPercentage ??
        dp.taxHoldbackPct ??
        "0"
    ),
  };
}

export function PolicyCenterView() {
  const { role, demoMode, can } = useAuth();
  const upperRole = (role || "").trim().toUpperCase();
  const isReadOnlyRole =
    !demoMode &&
    (!upperRole ||
      upperRole === "VIEWER" ||
      upperRole === "AUDITOR" ||
      upperRole === "AUDITOR_VIEWER");
  const isAdminRole =
    demoMode || ["OWNER", "ADMIN", "CFO", "MASTER_ADMIN"].includes(upperRole);
  const isPolicyReadOnly =
    isReadOnlyRole ||
    !(demoMode || can("POLICY_MANAGE") || isAdminRole || upperRole === "TREASURY_OFFICER");

  const [tab, setTab] = useState<"policies" | "waterfall">("policies");

  // Policies state
  const [policyLoaded, setPolicyLoaded] = useState(false);
  const [policyLoading, setPolicyLoading] = useState(true);
  const [policyError, setPolicyError] = useState<string | null>(null);
  const [profileName, setProfileName] = useState<string>("");
  const [form, setForm] = useState<PolicyFormState>(DEFAULT_FORM);
  const [savingPolicy, setSavingPolicy] = useState(false);

  // Waterfall state
  const [waterfallLoading, setWaterfallLoading] = useState(true);
  const [waterfallError, setWaterfallError] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<WaterfallAccountEntry[]>([]);
  const [savingWaterfall, setSavingWaterfall] = useState(false);

  const [banner, setBanner] = useState<{ tone: Tone; title: string; detail: string } | null>(
    null
  );

  const loadPolicies = useCallback(async () => {
    setPolicyLoading(true);
    setPolicyError(null);
    const res = await getPolicies();
    if (!res.success) {
      setPolicyError(res.error || "Failed to fetch governance policies.");
      setPolicyLoading(false);
      return;
    }
    const profile: GovernancePolicyProfile | undefined =
      res.data || (res as any).policies || undefined;
    if (profile && typeof profile === "object") {
      setProfileName(String(profile.profile_name || profile.profileName || "ACTIVE"));
      setForm(hydrateFormFromProfile(profile));
      setPolicyLoaded(true);
    } else {
      setPolicyLoaded(false);
    }
    setPolicyLoading(false);
  }, []);

  const loadWaterfall = useCallback(async () => {
    setWaterfallLoading(true);
    setWaterfallError(null);
    const res = await getWaterfallPolicy();
    if (!res.success) {
      setWaterfallError(res.error || "Failed to fetch liquidity waterfall configuration.");
      setWaterfallLoading(false);
      return;
    }
    const payload = res.data || (res as any).waterfall || res;
    const rawList: any[] = Array.isArray(payload?.accounts)
      ? payload.accounts
      : Array.isArray(payload)
      ? payload
      : [];

    const normalized: WaterfallAccountEntry[] = rawList
      .map((a, idx) => {
        const accountId = String(a.accountId || a.account_id || `acct-${idx}`);
        const name = String(a.name || a.accountName || a.account_name || accountId);
        const role = String(a.role || a.accountType || a.account_type || a.type || "OPEX");
        return {
          accountId,
          name,
          role,
          accountName: name,
          accountType: role,
          priority: Number.isFinite(Number(a.priority)) ? Number(a.priority) : idx + 1,
          excludeFromWaterfall: Boolean(
            a.excludeFromWaterfall ?? a.exclude_from_waterfall ?? false
          ),
          minFloorUsdc: String(a.minFloorUsdc ?? a.min_floor_usdc ?? "0"),
          maxBorrowRatioPct: Number(
            a.maxBorrowRatioPct ?? a.max_borrow_ratio_pct ?? 50
          ),
          approvalThresholdUsdc: String(
            a.approvalThresholdUsdc ?? a.approval_threshold_usdc ?? "0"
          ),
          isPayrollProtected: Boolean(
            a.isPayrollProtected ??
              a.is_payroll_protected ??
              String(role || name)
                .toUpperCase()
                .includes("PAYROLL")
          ),
          liquidBalanceUsdc:
            a.liquidBalanceUsdc !== undefined
              ? String(a.liquidBalanceUsdc)
              : a.liquid_balance_usdc !== undefined
              ? String(a.liquid_balance_usdc)
              : undefined,
        };
      })
      .sort((a, b) => a.priority - b.priority);

    setAccounts(normalized);
    setWaterfallLoading(false);
  }, []);

  useEffect(() => {
    loadPolicies();
    loadWaterfall();
  }, [loadPolicies, loadWaterfall]);

  const handleSavePolicies = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isPolicyReadOnly) return;
    setBanner(null);

    if (
      !isUsdc(form.dailyHardCapUsdc) ||
      !isUsdc(form.singleTxHumanGateUsdc) ||
      !isUsdc(form.minSweepAmountUsdc)
    ) {
      setBanner({
        tone: "danger",
        title: "Validation Error",
        detail: "All USDC cap and sweep fields must be valid exact decimal amounts (max 6 decimals).",
      });
      return;
    }

    setSavingPolicy(true);
    const res = await updatePolicies({
      spending_limits: {
        daily_hard_cap_usdc: form.dailyHardCapUsdc,
        single_tx_human_gate_threshold_usdc: form.singleTxHumanGateUsdc,
      },
      investment_rules: {
        target_vault: form.targetVault.trim(),
        max_company_allocation_ratio: Number(form.maxCompanyAllocationRatio),
        min_sweep_amount_usdc: form.minSweepAmountUsdc,
        redemption_latency_tier: form.redemptionLatencyTier,
        auto_sweep_enabled: form.autoSweepEnabled,
        auto_recall_enabled: form.autoRecallEnabled,
      },
      declared_policies: {
        tax_holdback_percentage: Number(form.taxHoldbackPct),
        tax_holdback_pct: Number(form.taxHoldbackPct),
        anomaly_tolerances: {
          max_price_hike_percentage: Number(form.maxPriceHikePct),
          flag_unregistered_vendors: form.flagUnregisteredVendors,
          require_three_way_match: form.requireThreeWayMatch,
        },
      },
    });

    setSavingPolicy(false);
    if (!res.success) {
      setBanner({
        tone: "danger",
        title: "Failed to save policies",
        detail: res.error || "Server rejected the policy update.",
      });
      return;
    }

    setBanner({
      tone: "auto",
      title: "Policies Updated",
      detail: "Spending caps, investment rules, and anomaly tolerances have been persisted.",
    });
    await loadPolicies();
  };

  const moveAccount = (index: number, delta: -1 | 1) => {
    if (isPolicyReadOnly) return;
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= accounts.length) return;
    const copy = [...accounts];
    const [moved] = copy.splice(index, 1);
    copy.splice(nextIdx, 0, moved);
    setAccounts(copy.map((item, i) => ({ ...item, priority: i + 1 })));
  };

  const updateAccountField = <K extends keyof WaterfallAccountEntry>(
    index: number,
    key: K,
    value: WaterfallAccountEntry[K]
  ) => {
    if (isPolicyReadOnly) return;
    setAccounts((prev) =>
      prev.map((item, i) => (i === index ? { ...item, [key]: value } : item))
    );
  };

  const handleSaveWaterfall = async () => {
    if (isPolicyReadOnly) return;
    setBanner(null);
    for (const a of accounts) {
      if (!isUsdc(a.approvalThresholdUsdc)) {
        setBanner({
          tone: "danger",
          title: "Invalid Approval Threshold",
          detail: `Account "${a.accountName || a.accountId}" has an invalid USDC threshold.`,
        });
        return;
      }
    }

    setSavingWaterfall(true);
    const payload = accounts.map((a, idx) => ({
      ...a,
      name: a.name || a.accountName || a.accountId,
      role: a.role || a.accountType || (a.isPayrollProtected ? "PAYROLL" : "OPEX"),
      priority: idx + 1,
    }));
    const res = await updateWaterfallPolicy({ accounts: payload });
    setSavingWaterfall(false);

    if (!res.success) {
      setBanner({
        tone: "danger",
        title: "Failed to save waterfall",
        detail: res.error || "Server rejected the liquidity waterfall update.",
      });
      return;
    }

    setBanner({
      tone: "auto",
      title: "Liquidity Waterfall Saved",
      detail: `Updated priority ordering and borrow guardrails for ${payload.length} account(s).`,
    });
    await loadWaterfall();
  };

  return (
    <div style={{ display: "grid", gap: 20 }}>
      <header
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          alignItems: "flex-start",
          gap: 12,
        }}
      >
        <div>
          <h2 style={{ font: "600 var(--fs-4)/1.1 var(--font-figure)", margin: 0 }}>
            Policy &amp; Liquidity Waterfall Center
          </h2>
          <p className="bz-muted" style={{ margin: "6px 0 0", maxWidth: "74ch" }}>
            Configure deterministic spending caps, USYC yield sweep parameters, anomaly detection
            thresholds, and cross-account liquidity waterfall priorities.
          </p>
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          {profileName && <Badge tone="info">Profile: {profileName}</Badge>}
          <Button
            variant="secondary"
            loading={policyLoading || waterfallLoading}
            onClick={() => {
              loadPolicies();
              loadWaterfall();
            }}
          >
            <RefreshCw size={14} style={{ marginRight: 6 }} />
            Reload
          </Button>
        </div>
      </header>

      {isPolicyReadOnly && (
        <Banner
          tone="gate"
          title={isReadOnlyRole ? "Read-Only Policy Access" : "Policy Mutation Restricted"}
        >
          Your current role ({upperRole || "VIEWER"}) can inspect spending limits, yield rules,
          and liquidity waterfall priorities, but cannot modify or save policy configurations.
        </Banner>
      )}

      {banner && (
        <Banner tone={banner.tone} title={banner.title}>
          {banner.detail}
        </Banner>
      )}

      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "policies", label: "Spending & Investment Policies" },
          { id: "waterfall", label: "Liquidity Waterfall", count: accounts.length },
        ]}
      />

      {tab === "policies" && (
        <div style={{ display: "grid", gap: 16 }}>
          {policyError && (
            <Banner tone="danger" title="Could not load policy profile">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                <span>{policyError}</span>
                <Button variant="secondary" onClick={loadPolicies}>
                  Retry
                </Button>
              </div>
            </Banner>
          )}

          {policyLoading ? (
            <Panel title="Loading Policies…">
              <div style={{ display: "grid", gap: 12 }}>
                <Skeleton h={38} />
                <Skeleton h={38} />
                <Skeleton h={38} />
              </div>
            </Panel>
          ) : !policyLoaded ? (
            <EmptyState
              title="No active policy profile found"
              action={
                <Button variant="secondary" onClick={loadPolicies}>
                  Retry
                </Button>
              }
            >
              <p className="bz-muted">Ensure the backend policy service is reachable for this tenant.</p>
            </EmptyState>
          ) : (
            <form onSubmit={handleSavePolicies} style={{ display: "grid", gap: 18 }}>
              <Panel
                title={
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                    <Sliders size={16} />
                    Spending Limits &amp; Human Gate Thresholds
                  </span>
                }
              >
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
                    gap: 16,
                  }}
                >
                  <Field
                    label="Daily Hard Cap (USDC)"
                    hint="Absolute 24h autonomous disbursal limit before hard deny."
                  >
                    {(id, d) => (
                      <UsdcInput
                        id={id}
                        describedBy={d}
                        disabled={isPolicyReadOnly}
                        value={form.dailyHardCapUsdc}
                        onChange={(v) => setForm((f) => ({ ...f, dailyHardCapUsdc: v }))}
                      />
                    )}
                  </Field>

                  <Field
                    label="Single-Tx Human Gate Threshold (USDC)"
                    hint="Disbursals above this amount escalate to SPRS EIP-712 approval."
                  >
                    {(id, d) => (
                      <UsdcInput
                        id={id}
                        describedBy={d}
                        disabled={isPolicyReadOnly}
                        value={form.singleTxHumanGateUsdc}
                        onChange={(v) => setForm((f) => ({ ...f, singleTxHumanGateUsdc: v }))}
                      />
                    )}
                  </Field>

                  <Field
                    label="Tax Holdback (%)"
                    hint="Percentage reserved for statutory tax obligations."
                  >
                    {(id, d) => (
                      <TextInput
                        id={id}
                        aria-describedby={d}
                        disabled={isPolicyReadOnly}
                        type="number"
                        step="0.1"
                        min="0"
                        max="100"
                        value={form.taxHoldbackPct}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, taxHoldbackPct: e.target.value }))
                        }
                      />
                    )}
                  </Field>
                </div>
              </Panel>

              <Panel title="Yield &amp; Investment Rules (USYC)">
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
                    gap: 16,
                  }}
                >
                  <Field label="Target Vault" hint="Allowlisted USYC or Treasury yield vault.">
                    {(id, d) => (
                      <TextInput
                        id={id}
                        aria-describedby={d}
                        disabled={isPolicyReadOnly}
                        value={form.targetVault}
                        onChange={(e) => setForm((f) => ({ ...f, targetVault: e.target.value }))}
                        placeholder="0x... or USYC_PRODUCTION_VAULT"
                      />
                    )}
                  </Field>

                  <Field
                    label="Max Company Allocation Ratio (0–1)"
                    hint="Maximum share of total treasury equity allowed in yield."
                  >
                    {(id, d) => (
                      <TextInput
                        id={id}
                        aria-describedby={d}
                        disabled={isPolicyReadOnly}
                        type="number"
                        step="0.01"
                        min="0"
                        max="1"
                        value={form.maxCompanyAllocationRatio}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, maxCompanyAllocationRatio: e.target.value }))
                        }
                      />
                    )}
                  </Field>

                  <Field label="Min Sweep Amount (USDC)" hint="Minimum excess cash to trigger sweep.">
                    {(id, d) => (
                      <UsdcInput
                        id={id}
                        describedBy={d}
                        disabled={isPolicyReadOnly}
                        value={form.minSweepAmountUsdc}
                        onChange={(v) => setForm((f) => ({ ...f, minSweepAmountUsdc: v }))}
                      />
                    )}
                  </Field>

                  <Field label="Redemption Latency Tier">
                    {(id) => (
                      <Select<RedemptionLatencyTier>
                        id={id}
                        disabled={isPolicyReadOnly}
                        value={form.redemptionLatencyTier}
                        onChange={(v) => setForm((f) => ({ ...f, redemptionLatencyTier: v }))}
                        options={[
                          { value: "TIER_A_INSTANT", label: "TIER_A_INSTANT (15 min / 900s)" },
                          { value: "TIER_B_BATCH_T0", label: "TIER_B_BATCH_T0 (8h / T+0 Batch)" },
                          { value: "TIER_C_BATCH_T1", label: "TIER_C_BATCH_T1 (24h / T+1 Batch)" },
                        ]}
                      />
                    )}
                  </Field>
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", gap: 24, marginTop: 16 }}>
                  <Switch
                    disabled={isPolicyReadOnly}
                    checked={form.autoSweepEnabled}
                    onChange={(v) => setForm((f) => ({ ...f, autoSweepEnabled: v }))}
                    label="Enable Autonomous Yield Sweeps"
                  />
                  <Switch
                    disabled={isPolicyReadOnly}
                    checked={form.autoRecallEnabled}
                    onChange={(v) => setForm((f) => ({ ...f, autoRecallEnabled: v }))}
                    label="Enable 48h Pre-Flight Auto-Recall"
                  />
                </div>
              </Panel>

              <Panel title="Anomaly Detection &amp; Vendor Safeguards">
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
                    gap: 16,
                    alignItems: "end",
                  }}
                >
                  <Field
                    label="Max Price Hike Tolerance (%)"
                    hint="Invoice increases above this % trigger anomaly escalation."
                  >
                    {(id, d) => (
                      <TextInput
                        id={id}
                        aria-describedby={d}
                        disabled={isPolicyReadOnly}
                        type="number"
                        step="0.5"
                        min="0"
                        max="500"
                        value={form.maxPriceHikePct}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, maxPriceHikePct: e.target.value }))
                        }
                      />
                    )}
                  </Field>

                  <div style={{ display: "grid", gap: 12 }}>
                    <Switch
                      disabled={isPolicyReadOnly}
                      checked={form.flagUnregisteredVendors}
                      onChange={(v) => setForm((f) => ({ ...f, flagUnregisteredVendors: v }))}
                      label="Flag & Escalate Unregistered Vendors"
                    />
                    <Switch
                      disabled={isPolicyReadOnly}
                      checked={form.requireThreeWayMatch}
                      onChange={(v) => setForm((f) => ({ ...f, requireThreeWayMatch: v }))}
                      label="Require Three-Way Invoice Match"
                    />
                  </div>
                </div>
              </Panel>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={isPolicyReadOnly}
                  onClick={loadPolicies}
                >
                  Reset Changes
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={isPolicyReadOnly}
                  loading={savingPolicy}
                >
                  <Save size={15} style={{ marginRight: 6 }} />
                  Save Policy Profile
                </Button>
              </div>
            </form>
          )}
        </div>
      )}

      {tab === "waterfall" && (
        <div style={{ display: "grid", gap: 16 }}>
          {waterfallError && (
            <Banner tone="danger" title="Could not load liquidity waterfall">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                <span>{waterfallError}</span>
                <Button variant="secondary" onClick={loadWaterfall}>
                  Retry
                </Button>
              </div>
            </Banner>
          )}

          <Panel
            title={
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                <Layers size={16} />
                Cross-Account Liquidity Waterfall Order
              </span>
            }
            actions={
              <Button
                variant="primary"
                loading={savingWaterfall}
                disabled={isPolicyReadOnly || waterfallLoading || accounts.length === 0}
                onClick={handleSaveWaterfall}
              >
                <Save size={14} style={{ marginRight: 6 }} />
                Save Waterfall
              </Button>
            }
          >
            {waterfallLoading ? (
              <div style={{ display: "grid", gap: 10 }}>
                <Skeleton h={64} />
                <Skeleton h={64} />
              </div>
            ) : accounts.length === 0 ? (
              <EmptyState title="No treasury accounts in waterfall">
                <p className="bz-muted">
                  Create treasury accounts first to configure cross-account liquidity draw priority.
                </p>
              </EmptyState>
            ) : (
              <div style={{ display: "grid", gap: 12 }}>
                {accounts.map((acct, idx) => (
                  <div
                    key={acct.accountId}
                    style={{
                      display: "grid",
                      gap: 12,
                      padding: 14,
                      borderRadius: "var(--r-panel)",
                      border: "1px solid var(--rule)",
                      background: acct.excludeFromWaterfall ? "var(--sunken)" : "var(--paper)",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 12,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                        <Badge tone="info">Priority #{idx + 1}</Badge>
                        <strong>{acct.accountName || acct.accountId}</strong>
                        <span className="bz-hash bz-muted">{acct.accountId}</span>
                        {acct.isPayrollProtected && (
                          <Badge tone="danger">
                            <ShieldAlert size={12} style={{ marginRight: 4 }} />
                            Payroll Protected
                          </Badge>
                        )}
                        {acct.excludeFromWaterfall && (
                          <Badge tone="gate">Excluded from Draw</Badge>
                        )}
                      </div>

                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <Button
                          variant="secondary"
                          disabled={isPolicyReadOnly || idx === 0}
                          onClick={() => moveAccount(idx, -1)}
                          aria-label={`Move ${acct.accountName || acct.accountId} up`}
                        >
                          <ArrowUp size={14} />
                        </Button>
                        <Button
                          variant="secondary"
                          disabled={isPolicyReadOnly || idx === accounts.length - 1}
                          onClick={() => moveAccount(idx, 1)}
                          aria-label={`Move ${acct.accountName || acct.accountId} down`}
                        >
                          <ArrowDown size={14} />
                        </Button>
                      </div>
                    </div>

                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))",
                        gap: 14,
                        alignItems: "end",
                      }}
                    >
                      <div>
                        <div className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
                          Minimum Floor (USDC)
                        </div>
                        <div
                          style={{
                            marginTop: 6,
                            fontFamily: "var(--font-figure)",
                            fontSize: "var(--fs-2)",
                            fontWeight: 600,
                          }}
                        >
                          {formatUsdc(String(acct.minFloorUsdc ?? "0"), { symbol: true })}
                        </div>
                      </div>

                      <Field label="Max Borrow Ratio (%)">
                        {(id) => (
                          <TextInput
                            id={id}
                            disabled={isPolicyReadOnly}
                            type="number"
                            min="0"
                            max="100"
                            step="1"
                            value={String(acct.maxBorrowRatioPct)}
                            onChange={(e) =>
                              updateAccountField(
                                idx,
                                "maxBorrowRatioPct",
                                Math.max(0, Math.min(100, Number(e.target.value) || 0))
                              )
                            }
                          />
                        )}
                      </Field>

                      <Field label="Approval Threshold (USDC)">
                        {(id) => (
                          <UsdcInput
                            id={id}
                            disabled={isPolicyReadOnly}
                            value={acct.approvalThresholdUsdc}
                            onChange={(v) =>
                              updateAccountField(idx, "approvalThresholdUsdc", v)
                            }
                          />
                        )}
                      </Field>

                      <div style={{ paddingBottom: 6 }}>
                        <Switch
                          disabled={isPolicyReadOnly}
                          checked={acct.excludeFromWaterfall}
                          onChange={(v) => updateAccountField(idx, "excludeFromWaterfall", v)}
                          label="Exclude from Waterfall"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Panel>
        </div>
      )}
    </div>
  );
}

export default PolicyCenterView;
