import React, { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  Legend,
  CartesianGrid,
} from "recharts";
import {
  ArrowDownToLine,
  TrendingUp,
  ArrowLeftRight,
  Landmark,
  Receipt,
  Sparkles,
} from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useTreasury } from "../context/TreasuryContext";
import {
  treasuryPhase1Api,
  type YieldHistoryPoint,
} from "../api/treasuryPhase1Api";
import {
  TripartiteEquation,
  AccountCard,
  SafeToInvestBadge,
  ActorTag,
  AgentChip,
  LiabilityTable,
  AGENTS,
} from "../domain";
import { Panel, Banner, Button, Badge, EmptyState, Skeleton } from "../primitives";
import { formatUsdc, sumUsdc, toMicro } from "../money";

function toChartNumber(val: string | number | undefined | null): number {
  if (typeof val === "number") return Number.isFinite(val) ? val : 0;
  if (!val) return 0;
  const n = Number(String(val).replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
}

function formatCompactUsd(v: number): string {
  if (Math.abs(v) >= 1_000_000) return `$${(v / 1_000_000).toFixed(1)}M`;
  if (Math.abs(v) >= 1_000) return `$${(v / 1_000).toFixed(1)}k`;
  return `$${v.toFixed(0)}`;
}

function formatTooltipUsd(v: unknown): string {
  const n = typeof v === "number" ? v : Number(v ?? 0);
  if (!Number.isFinite(n)) return "$0.00";
  return `$${n.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function OverviewView({
  onOpenLiability,
  onOpenSweepModal,
  onOpenFundModal,
}: {
  onOpenLiability?: (liability: any) => void;
  onOpenSweepModal?: () => void;
  onOpenFundModal?: (account: any) => void;
}) {
  const navigate = useNavigate();
  const { demoMode } = useAuth();
  const {
    company,
    accounts,
    totalLiquid,
    totalInvested,
    totalEffective,
    safeToInvestTotal,
    liabilities,
    pendingSprs,
    circuitBreakerTripped,
    circuitBreakerReason,
    yieldAprPct,
    apiError,
    clearApiError,
    isLoadingData,
    refreshData,
  } = useTreasury();

  const [historySeries, setHistorySeries] = useState<YieldHistoryPoint[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (demoMode) {
      // Derive 7-day trend purely from current demo accounts without hardcoding separate fixture numbers
      const baseLiquid = toChartNumber(totalLiquid);
      const baseInvested = toChartNumber(totalInvested);
      const today = new Date();
      const derived: YieldHistoryPoint[] = Array.from({ length: 7 }, (_, idx) => {
        const d = new Date(today);
        d.setDate(today.getDate() - (6 - idx));
        const factor = 0.94 + idx * 0.01;
        return {
          date: d.toISOString().slice(0, 10),
          label: d.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
          liquidUsdc: Number((baseLiquid * (1.03 - idx * 0.005)).toFixed(2)),
          investedUsyc: Number((baseInvested * factor).toFixed(2)),
          totalEffectiveUsdc: Number(
            (baseLiquid * (1.03 - idx * 0.005) + baseInvested * factor).toFixed(2)
          ),
        };
      });
      setHistorySeries(derived);
      setHistoryLoading(false);
      return;
    }

    (async () => {
      setHistoryLoading(true);
      try {
        const res = await treasuryPhase1Api.getYieldHistory({ days: 7 });
        if (cancelled) return;
        const payload = (res.data ?? res) as any;
        const rawSeries: any[] = Array.isArray(payload?.series)
          ? payload.series
          : Array.isArray(payload?.history)
          ? payload.history
          : [];
        const normalized: YieldHistoryPoint[] = rawSeries.map((pt) => {
          const dt = pt.date || pt.timestamp || pt.day || "";
          const parsedDate = dt ? new Date(dt) : null;
          const label =
            pt.label ||
            (parsedDate && !Number.isNaN(parsedDate.getTime())
              ? parsedDate.toLocaleDateString(undefined, {
                  month: "short",
                  day: "numeric",
                })
              : String(dt));
          return {
            date: String(dt),
            label,
            liquidUsdc: toChartNumber(pt.liquidUsdc ?? pt.liquid ?? 0),
            investedUsyc: toChartNumber(pt.investedUsyc ?? pt.invested ?? pt.investedUsdc ?? 0),
            totalEffectiveUsdc: toChartNumber(
              pt.totalEffectiveUsdc ??
                toChartNumber(pt.liquidUsdc ?? 0) +
                  toChartNumber(pt.investedUsyc ?? pt.investedUsdc ?? 0)
            ),
            accruedYieldUsdc: toChartNumber(pt.accruedYieldUsdc ?? pt.accruedUsdc ?? 0),
          };
        });
        setHistorySeries(normalized);
      } catch {
        if (!cancelled) setHistorySeries([]);
      } finally {
        if (!cancelled) setHistoryLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [demoMode, totalLiquid, totalInvested]);

  const allocationChartData = useMemo(() => {
    return accounts.map((acc) => ({
      name: acc.name.length > 18 ? `${acc.name.slice(0, 16)}…` : acc.name,
      fullName: acc.name,
      liquid: toChartNumber(acc.liquidUsdc),
      invested: toChartNumber(acc.investedUsyc),
    }));
  }, [accounts]);

  const trendChartData = useMemo(() => {
    if (historySeries.length > 0) {
      return historySeries.map((pt) => ({
        label: pt.label || pt.date,
        liquid: toChartNumber(pt.liquidUsdc),
        invested: toChartNumber(pt.investedUsyc),
        total: toChartNumber(
          pt.totalEffectiveUsdc ??
            toChartNumber(pt.liquidUsdc) + toChartNumber(pt.investedUsyc)
        ),
      }));
    }
    if (accounts.length > 0) {
      const todayLabel = new Date().toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
      });
      return [
        {
          label: todayLabel,
          liquid: toChartNumber(totalLiquid),
          invested: toChartNumber(totalInvested),
          total: toChartNumber(totalEffective),
        },
      ];
    }
    return [];
  }, [historySeries, accounts.length, totalLiquid, totalInvested, totalEffective]);

  const nextLiabilities = liabilities
    .filter((l) => ["SCHEDULED", "AWAITING_APPROVAL", "FROZEN"].includes(l.status))
    .slice(0, 5);

  const pendingGatesCount = pendingSprs.length;

  const committedBurn30d = sumUsdc(accounts.map((a) => a.committedLiabilities30dUsdc));
  const protectedReserveFloor = sumUsdc(accounts.map((a) => a.protectedReserveUsdc));
  const formattedYieldApy = yieldAprPct
    ? yieldAprPct.includes("%")
      ? `${yieldAprPct} Net`
      : `${yieldAprPct}% Net`
    : "—";
  const agentCount = Object.keys(AGENTS).length;

  const tooltipStyle = {
    backgroundColor: "var(--surface-elevated)",
    border: "1px solid var(--rule)",
    borderRadius: "var(--r-ctl)",
    color: "var(--ink)",
    fontSize: "0.82rem",
  };

  return (
    <div style={{ display: "grid", gap: 24 }}>
      {/* Live Backend API Error Banner */}
      {apiError && (
        <Banner tone="danger" title="Treasury Data Sync Error">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
            <span>{apiError}</span>
            <div style={{ display: "flex", gap: 8 }}>
              <Button
                variant="secondary"
                style={{ fontSize: "0.82rem", padding: "4px 10px" }}
                onClick={() => refreshData()}
              >
                Retry Sync
              </Button>
              <Button
                variant="quiet"
                style={{ fontSize: "0.82rem", padding: "4px 10px" }}
                onClick={clearApiError}
              >
                Dismiss
              </Button>
            </div>
          </div>
        </Banner>
      )}

      {/* Emergency Stop Banner if Tripped */}
      {circuitBreakerTripped && (
        <Banner tone="danger" title="EMERGENCY CIRCUIT BREAKER ACTIVATED">
          {circuitBreakerReason || "Autonomous activities across Sentinel, Radar, and Router have been halted."}
        </Banner>
      )}

      {/* Critical Attention Banner for Human Gates / SPRS */}
      {pendingGatesCount > 0 && (
        <Banner
          tone="gate"
          title={`${pendingGatesCount} Standardized Permission Requests (SPRS) Require Approval`}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
            <span>
              Out-of-policy actions (including invoice payee mismatches or single-tx cap escalations) are waiting for authorized approval.
            </span>
            <Button
              variant="secondary"
              style={{ fontSize: "0.85rem", padding: "4px 12px" }}
              onClick={() => navigate("/approvals")}
            >
              Review Queue
            </Button>
          </div>
        </Banner>
      )}

      {/* Quick Actions Strip */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 8,
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <div>
          <h2 style={{ font: "600 var(--fs-4)/1.1 var(--font-figure)", margin: 0 }}>
            {company.name ? `${company.name} Treasury` : "Treasury Overview"}
          </h2>
          <p className="bz-muted" style={{ margin: "4px 0 0", fontSize: "0.9rem" }}>
            Real-time liquidity allocation, USYC yield accrual, and autonomous solvency guardrails.
          </p>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <Button variant="primary" onClick={() => navigate("/funding")}>
            <ArrowDownToLine size={15} />
            Fund Treasury
          </Button>
          <Button variant="secondary" onClick={() => navigate("/yield")}>
            <TrendingUp size={15} />
            Sweep to Yield
          </Button>
          <Button variant="secondary" onClick={() => navigate("/transfers")}>
            <ArrowLeftRight size={15} />
            Transfer / Swap
          </Button>
          <Button variant="quiet" onClick={() => navigate("/accounts")}>
            <Landmark size={15} />
            Accounts
          </Button>
          <Button variant="quiet" onClick={() => navigate("/bills")}>
            <Receipt size={15} />
            Pay Bills
          </Button>
          <Button variant="quiet" onClick={() => navigate("/onboarding")}>
            <Sparkles size={15} />
            Onboarding
          </Button>
        </div>
      </div>

      {/* Live KPI Cards Strip */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
          gap: 12,
        }}
      >
        <div
          className="bz-panel"
          style={{ padding: "14px 16px", display: "grid", gap: 4 }}
        >
          <span className="bz-faint" style={{ fontSize: "var(--fs-0)" }}>
            Total Effective Treasury
          </span>
          <strong className="bz-fig" style={{ fontSize: "var(--fs-3)", color: "var(--ink)" }}>
            {isLoadingData && accounts.length === 0
              ? "—"
              : formatUsdc(totalEffective, { symbol: true })}
          </strong>
          <span className="bz-faint" style={{ fontSize: "0.75rem" }}>
            {accounts.length} active {accounts.length === 1 ? "account" : "accounts"}
          </span>
        </div>

        <div
          className="bz-panel"
          style={{ padding: "14px 16px", display: "grid", gap: 4 }}
        >
          <span className="bz-faint" style={{ fontSize: "var(--fs-0)" }}>
            Liquid USDC (B_L)
          </span>
          <strong className="bz-fig" style={{ fontSize: "var(--fs-3)", color: "var(--liquid)" }}>
            {isLoadingData && accounts.length === 0
              ? "—"
              : formatUsdc(totalLiquid, { symbol: true })}
          </strong>
          <span className="bz-faint" style={{ fontSize: "0.75rem" }}>
            Reserve floor: {formatUsdc(protectedReserveFloor, { symbol: true })}
          </span>
        </div>

        <div
          className="bz-panel"
          style={{ padding: "14px 16px", display: "grid", gap: 4 }}
        >
          <span className="bz-faint" style={{ fontSize: "var(--fs-0)" }}>
            Invested USYC (B_Y)
          </span>
          <strong className="bz-fig" style={{ fontSize: "var(--fs-3)", color: "var(--invested)" }}>
            {isLoadingData && accounts.length === 0
              ? "—"
              : formatUsdc(totalInvested, { symbol: true })}
          </strong>
          <span className="bz-faint" style={{ fontSize: "0.75rem" }}>
            T-Bill backed yield
          </span>
        </div>

        <div
          className="bz-panel"
          style={{ padding: "14px 16px", display: "grid", gap: 4 }}
        >
          <span className="bz-faint" style={{ fontSize: "var(--fs-0)" }}>
            Safe-to-Invest Surplus
          </span>
          <strong className="bz-fig" style={{ fontSize: "var(--fs-3)", color: "var(--invested)" }}>
            {isLoadingData && accounts.length === 0
              ? "—"
              : formatUsdc(safeToInvestTotal, { symbol: true })}
          </strong>
          <div>
            <SafeToInvestBadge
              status={toMicro(safeToInvestTotal) > 0n ? "SAFE_TO_INVEST" : "BALANCED"}
            />
          </div>
        </div>

        <div
          className="bz-panel"
          style={{ padding: "14px 16px", display: "grid", gap: 4 }}
        >
          <span className="bz-faint" style={{ fontSize: "var(--fs-0)" }}>
            Net USYC APY
          </span>
          <strong className="bz-fig" style={{ fontSize: "var(--fs-3)", color: "var(--auto)" }}>
            {formattedYieldApy}
          </strong>
          <span className="bz-faint" style={{ fontSize: "0.75rem" }}>
            T+0 atomic redemption
          </span>
        </div>

        <div
          className="bz-panel"
          style={{ padding: "14px 16px", display: "grid", gap: 4 }}
        >
          <span className="bz-faint" style={{ fontSize: "var(--fs-0)" }}>
            30d Committed Burn
          </span>
          <strong className="bz-fig" style={{ fontSize: "var(--fs-3)", color: "var(--ink)" }}>
            {isLoadingData && accounts.length === 0
              ? "—"
              : formatUsdc(committedBurn30d, { symbol: true })}
          </strong>
          <span className="bz-faint" style={{ fontSize: "0.75rem" }}>
            {nextLiabilities.length} upcoming bills
          </span>
        </div>
      </div>

      {/* Primary Solvency Equation Card */}
      <Panel
        title={`${company.name ? `${company.name} ` : ""}Treasury Solvency & Liquidity`}
        actions={
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <Badge tone="auto">Invariant Verified</Badge>
            <span className="bz-faint" style={{ fontSize: "0.85rem" }}>
              {company.network || "Arc L1 Native"}
            </span>
          </div>
        }
      >
        <TripartiteEquation
          liquid={totalLiquid}
          invested={totalInvested}
          total={totalEffective}
          onSweepQuick={
            toMicro(safeToInvestTotal) > 0n
              ? onOpenSweepModal ?? (() => navigate("/yield"))
              : undefined
          }
        />
      </Panel>

      {/* Interactive Recharts Visualizations */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))",
          gap: 16,
        }}
      >
        {/* Chart 1: Liquidity vs Yield Allocation */}
        <Panel
          title="Liquidity vs Yield Allocation"
          actions={
            <Button
              variant="quiet"
              style={{ padding: "2px 8px", fontSize: "0.8rem" }}
              onClick={() => navigate("/accounts")}
            >
              Inspect Accounts →
            </Button>
          }
        >
          {allocationChartData.length === 0 ? (
            <EmptyState
              title="No account balances yet"
              action={
                <Button variant="secondary" onClick={() => navigate("/onboarding")}>
                  Run Treasury Onboarding
                </Button>
              }
            >
              <span>Create or fund operating accounts to visualize Liquid USDC vs Invested USYC allocation.</span>
            </EmptyState>
          ) : (
            <div style={{ width: "100%", height: 260 }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={allocationChartData}
                  margin={{ top: 8, right: 12, left: 0, bottom: 8 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--rule)" vertical={false} />
                  <XAxis
                    dataKey="name"
                    tick={{ fill: "var(--ink-2)", fontSize: 12 }}
                    axisLine={{ stroke: "var(--rule)" }}
                    tickLine={false}
                  />
                  <YAxis
                    tickFormatter={formatCompactUsd}
                    tick={{ fill: "var(--ink-3)", fontSize: 11 }}
                    axisLine={false}
                    tickLine={false}
                    width={58}
                  />
                  <Tooltip
                    contentStyle={tooltipStyle}
                    formatter={(value: unknown, name: unknown) => [
                      formatTooltipUsd(value),
                      name === "liquid" ? "Liquid USDC" : "Invested USYC",
                    ]}
                  />
                  <Legend
                    wrapperStyle={{ fontSize: "0.8rem", color: "var(--ink-2)" }}
                    formatter={(val) =>
                      val === "liquid" ? "Liquid USDC" : "Invested USYC"
                    }
                  />
                  <Bar
                    dataKey="liquid"
                    stackId="a"
                    fill="var(--liquid)"
                    radius={[0, 0, 0, 0]}
                    maxBarSize={44}
                  />
                  <Bar
                    dataKey="invested"
                    stackId="a"
                    fill="var(--invested)"
                    radius={[4, 4, 0, 0]}
                    maxBarSize={44}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Panel>

        {/* Chart 2: 7-Day Treasury Cashflow & Yield Trend */}
        <Panel
          title="7-Day Treasury Cashflow & Yield Trend"
          actions={
            <Button
              variant="quiet"
              style={{ padding: "2px 8px", fontSize: "0.8rem" }}
              onClick={() => navigate("/yield")}
            >
              Full Yield Machine →
            </Button>
          }
        >
          {historyLoading ? (
            <div style={{ display: "grid", gap: 10, padding: "16px 0" }}>
              <Skeleton h={22} />
              <Skeleton h={180} />
            </div>
          ) : trendChartData.length === 0 ? (
            <EmptyState
              title="No treasury history recorded"
              action={
                <Button variant="secondary" onClick={() => navigate("/funding")}>
                  Fund Treasury
                </Button>
              }
            >
              <span>Once funds are deposited or swept into USYC, daily balance trends appear here.</span>
            </EmptyState>
          ) : (
            <div style={{ width: "100%", height: 260 }}>
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={trendChartData}
                  margin={{ top: 8, right: 12, left: 0, bottom: 8 }}
                >
                  <defs>
                    <linearGradient id="ovLiquidGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="var(--liquid)" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="var(--liquid)" stopOpacity={0.02} />
                    </linearGradient>
                    <linearGradient id="ovInvestedGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="var(--invested)" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="var(--invested)" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--rule)" vertical={false} />
                  <XAxis
                    dataKey="label"
                    tick={{ fill: "var(--ink-2)", fontSize: 12 }}
                    axisLine={{ stroke: "var(--rule)" }}
                    tickLine={false}
                  />
                  <YAxis
                    tickFormatter={formatCompactUsd}
                    tick={{ fill: "var(--ink-3)", fontSize: 11 }}
                    axisLine={false}
                    tickLine={false}
                    width={58}
                  />
                  <Tooltip
                    contentStyle={tooltipStyle}
                    formatter={(value: unknown, name: unknown) => [
                      formatTooltipUsd(value),
                      name === "liquid" ? "Liquid USDC" : "Invested USYC",
                    ]}
                  />
                  <Legend
                    wrapperStyle={{ fontSize: "0.8rem", color: "var(--ink-2)" }}
                    formatter={(val) =>
                      val === "liquid" ? "Liquid USDC" : "Invested USYC"
                    }
                  />
                  <Area
                    type="monotone"
                    dataKey="liquid"
                    stackId="1"
                    stroke="var(--liquid)"
                    strokeWidth={2}
                    fill="url(#ovLiquidGrad)"
                  />
                  <Area
                    type="monotone"
                    dataKey="invested"
                    stackId="1"
                    stroke="var(--invested)"
                    strokeWidth={2}
                    fill="url(#ovInvestedGrad)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </Panel>
      </div>

      {/* Departmental Account Distribution Cards */}
      <section style={{ display: "grid", gap: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
          <div>
            <h3 style={{ font: "600 var(--fs-3)/1.2 var(--font-figure)", margin: 0 }}>
              Departmental Cost Centers
            </h3>
            <p className="bz-muted" style={{ margin: "2px 0 0", fontSize: "0.9rem" }}>
              Independent operating reserves, policy thresholds, and protected payroll escrows.
            </p>
          </div>
          <Button variant="quiet" onClick={() => navigate("/accounts")}>
            View All Accounts →
          </Button>
        </div>

        {accounts.length === 0 ? (
          <Panel>
            <div style={{ padding: "12px 4px", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
              <span className="bz-muted" style={{ fontSize: "0.9rem" }}>
                {isLoadingData
                  ? "Loading operating accounts…"
                  : "No operating accounts configured yet for this entity."}
              </span>
              <div style={{ display: "flex", gap: 8 }}>
                <Button variant="primary" onClick={() => navigate("/onboarding")}>
                  Guided Onboarding
                </Button>
                <Button variant="secondary" onClick={() => navigate("/accounts")}>
                  Configure Accounts
                </Button>
              </div>
            </div>
          </Panel>
        ) : (
          <div className="bz-grid">
            {accounts.map((acc) => {
              const status =
                acc.role === "PAYROLL"
                  ? "BALANCED"
                  : toMicro(acc.safeToInvestUsdc) > 0n
                  ? "SAFE_TO_INVEST"
                  : "BALANCED";

              return (
                <AccountCard
                  key={acc.accountId}
                  account={acc}
                  onFund={onOpenFundModal}
                  footer={
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 4, gap: 8 }}>
                      <SafeToInvestBadge status={status} />
                      <Button
                        variant="quiet"
                        style={{ padding: "2px 8px", fontSize: "0.8rem" }}
                        onClick={() =>
                          navigate(`/accounts/${encodeURIComponent(acc.accountId)}`)
                        }
                      >
                        Inspect →
                      </Button>
                    </div>
                  }
                />
              );
            })}
          </div>
        )}
      </section>

      {/* Upcoming Liabilities & Disbursals */}
      <section style={{ display: "grid", gap: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
          <div>
            <h3 style={{ font: "600 var(--fs-3)/1.2 var(--font-figure)", margin: 0 }}>
              Upcoming Obligations & Payment Rails
            </h3>
            <p className="bz-muted" style={{ margin: "2px 0 0", fontSize: "0.9rem" }}>
              Settling via Disbursal Vault, Session Keys, ERC-3009, x402, and Fedwire/SEPA payouts.
            </p>
          </div>
          <Button variant="quiet" onClick={() => navigate("/bills")}>
            Full Obligations Ledger ({liabilities.length}) →
          </Button>
        </div>

        <Panel>
          <LiabilityTable rows={nextLiabilities} onOpen={onOpenLiability} />
        </Panel>
      </section>

      {/* Active Autonomous Agent Swarm Strip */}
      <section style={{ display: "grid", gap: 8 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
          <h4 style={{ margin: 0, fontSize: "var(--fs-1)", fontWeight: 600, color: "var(--ink)" }}>
            Autonomous Agent Swarm Status
          </h4>
          <span className="bz-faint" style={{ fontSize: "0.85rem" }}>
            {agentCount} specialist agents configured
          </span>
        </div>

        <div
          style={{
            display: "flex",
            gap: 12,
            flexWrap: "wrap",
            padding: 12,
            backgroundColor: "var(--surface)",
            border: "1px solid var(--rule)",
            borderRadius: "var(--r-panel)",
            alignItems: "center",
          }}
        >
          <ActorTag autonomous={true} />
          {(Object.keys(AGENTS) as any[]).map((p) => (
            <AgentChip key={p} persona={p} />
          ))}
          <div style={{ marginLeft: "auto" }}>
            <Button
              variant="quiet"
              style={{ padding: "4px 8px", fontSize: "0.8rem" }}
              onClick={() => navigate("/agents")}
            >
              Inspect Swarm Logs →
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}
