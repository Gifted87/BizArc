import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  Legend,
  CartesianGrid,
} from "recharts";
import { TrendingUp, ArrowDownLeft, RefreshCw, X } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useTreasury } from "../context/TreasuryContext";
import {
  treasuryPhase1Api,
  type YieldHistoryPoint,
  type YieldMoveItem,
  type YieldPosition,
} from "../api/treasuryPhase1Api";
import { SafeToInvestBadge } from "../domain";
import {
  Panel,
  Badge,
  Banner,
  Button,
  CopyChip,
  DataTable,
  EmptyState,
  Field,
  Skeleton,
  UsdcInput,
  type Column,
} from "../primitives";
import { formatUsdc, isUsdc, sumUsdc, toMicro } from "../money";

function toChartNumber(val: string | number | undefined | null): number {
  if (typeof val === "number") return Number.isFinite(val) ? val : 0;
  if (!val) return 0;
  const n = Number(String(val).replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
}

function toUsdcString(val: string | number | undefined | null): string {
  if (val === undefined || val === null || val === "") return "0.000000";
  if (typeof val === "number") {
    return Number.isFinite(val) ? val.toFixed(6) : "0.000000";
  }
  const s = String(val).trim();
  if (isUsdc(s)) return s;
  const n = Number(s);
  return Number.isFinite(n) ? n.toFixed(6) : "0.000000";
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

export function YieldView() {
  const navigate = useNavigate();
  const { demoMode, role } = useAuth();
  const {
    accounts,
    totalLiquid,
    totalInvested,
    safeToInvestTotal,
    yieldAprPct,
    refreshData,
    sweepExcessLiquidity,
    recallLiquidity,
  } = useTreasury();

  const upperRole = (role || "").toUpperCase();
  const isReadOnly =
    !demoMode &&
    (upperRole === "AUDITOR" || upperRole === "VIEWER" || upperRole === "AUDITOR_VIEWER");

  const [days, setDays] = useState<7 | 30 | 90>(30);
  const [positions, setPositions] = useState<YieldPosition[]>([]);
  const [summaryApy, setSummaryApy] = useState<string | null>(null);
  const [totalAccrued, setTotalAccrued] = useState<string>("0.000000");
  const [series, setSeries] = useState<YieldHistoryPoint[]>([]);
  const [moves, setMoves] = useState<YieldMoveItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Modal state for Sweep / Recall
  const [modalAction, setModalAction] = useState<{
    kind: "sweep" | "recall";
    position: YieldPosition;
  } | null>(null);
  const [modalAmount, setModalAmount] = useState<string>("");
  const [modalBusy, setModalBusy] = useState<boolean>(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const loadYieldData = useCallback(async () => {
    if (demoMode) {
      // Build positions from current demo TreasuryContext accounts
      const demoPositions: YieldPosition[] = accounts.map((a) => ({
        accountId: a.accountId,
        accountName: a.name,
        role: a.role,
        address: a.address,
        liquidUsdc: a.liquidUsdc,
        investedUsyc: a.investedUsyc,
        totalEffectiveUsdc: a.totalEffectiveUsdc,
        protectedReserveUsdc: a.protectedReserveUsdc,
        committedLiabilities30dUsdc: a.committedLiabilities30dUsdc,
        safeToInvestUsdc: a.safeToInvestUsdc,
        apyPct: yieldAprPct || "5.12%",
        accruedYieldUsdc: "0.000000",
        excludeFromWaterfall: a.excludeFromWaterfall,
        status:
          a.role === "PAYROLL"
            ? "BALANCED"
            : toMicro(a.safeToInvestUsdc) > 0n
            ? "SAFE_TO_INVEST"
            : "BALANCED",
      }));
      setPositions(demoPositions);
      setSummaryApy(yieldAprPct || "5.12%");

      const baseLiquid = toChartNumber(totalLiquid);
      const baseInvested = toChartNumber(totalInvested);
      const apyDecimal = 0.0512;
      const estimatedAccrued = (baseInvested * apyDecimal * (days / 365)).toFixed(6);
      setTotalAccrued(estimatedAccrued);

      const today = new Date();
      const count = days === 7 ? 7 : days === 30 ? 15 : 18;
      const stepDays = Math.max(1, Math.floor(days / count));
      const pts: YieldHistoryPoint[] = Array.from({ length: count }, (_, idx) => {
        const d = new Date(today);
        d.setDate(today.getDate() - (count - 1 - idx) * stepDays);
        const progress = count > 1 ? idx / (count - 1) : 1;
        return {
          date: d.toISOString().slice(0, 10),
          label: d.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
          liquidUsdc: Number((baseLiquid * (1.04 - progress * 0.04)).toFixed(2)),
          investedUsyc: Number((baseInvested * (0.9 + progress * 0.1)).toFixed(2)),
          accruedYieldUsdc: Number(((baseInvested * apyDecimal * (days / 365)) * progress).toFixed(2)),
        };
      });
      setSeries(pts);
      setMoves([]);
      setLoading(false);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const [posRes, histRes] = await Promise.all([
        treasuryPhase1Api.getYieldPositions(),
        treasuryPhase1Api.getYieldHistory({ days }),
      ]);

      if (posRes.success) {
        const pData = (posRes.data ?? posRes) as any;
        const rawPos: any[] = Array.isArray(pData?.positions)
          ? pData.positions
          : Array.isArray(pData)
          ? pData
          : [];
        const normalizedPos: YieldPosition[] = rawPos.map((p) => ({
          ...p,
          accountId: String(p.accountId || p.id || ""),
          accountName: String(p.accountName || p.name || p.accountId || ""),
          liquidUsdc: toUsdcString(p.liquidUsdc ?? p.liquid_usdc),
          investedUsyc: toUsdcString(p.investedUsyc ?? p.investedUsdc ?? p.investedYieldUsdc ?? p.invested_usyc),
          totalEffectiveUsdc: toUsdcString(p.totalEffectiveUsdc ?? p.total_effective_usdc),
          protectedReserveUsdc: toUsdcString(p.protectedReserveUsdc ?? p.protected_reserve_usdc),
          committedLiabilities30dUsdc: toUsdcString(
            p.committedLiabilities30dUsdc ?? p.committed_liabilities_30d_usdc
          ),
          safeToInvestUsdc: toUsdcString(p.safeToInvestUsdc ?? p.safe_to_invest_usdc),
          accruedYieldUsdc: toUsdcString(p.accruedYieldUsdc ?? p.accrued_yield_usdc),
          apyPct: p.apyPct ?? pData?.summary?.weightedApyPct ?? pData?.apyPct ?? yieldAprPct ?? undefined,
        }));
        setPositions(normalizedPos);

        const apyVal =
          pData?.summary?.weightedApyPct ??
          pData?.weightedApyPct ??
          pData?.apyPct ??
          yieldAprPct ??
          null;
        setSummaryApy(apyVal !== null && apyVal !== undefined ? String(apyVal) : null);

        const accruedVal =
          pData?.summary?.totalAccruedYieldUsdc ??
          pData?.totalAccruedYieldUsdc ??
          sumUsdc(normalizedPos.map((x) => toUsdcString(x.accruedYieldUsdc)));
        setTotalAccrued(toUsdcString(accruedVal));
      } else {
        setError(posRes.error || "Failed to load USYC yield positions.");
      }

      if (histRes.success) {
        const hData = (histRes.data ?? histRes) as any;
        const rawSeries: any[] = Array.isArray(hData?.series)
          ? hData.series
          : Array.isArray(hData?.history)
          ? hData.history
          : [];
        const normalizedSeries: YieldHistoryPoint[] = rawSeries.map((pt) => {
          const dt = pt.date || pt.timestamp || pt.day || "";
          const parsed = dt ? new Date(dt) : null;
          const label =
            pt.label ||
            (parsed && !Number.isNaN(parsed.getTime())
              ? parsed.toLocaleDateString(undefined, { month: "short", day: "numeric" })
              : String(dt));
          return {
            date: String(dt),
            label,
            liquidUsdc: toChartNumber(pt.liquidUsdc ?? pt.liquid ?? 0),
            investedUsyc: toChartNumber(pt.investedUsyc ?? pt.investedUsdc ?? pt.invested ?? 0),
            accruedYieldUsdc: toChartNumber(pt.accruedYieldUsdc ?? pt.accruedUsdc ?? 0),
          };
        });
        setSeries(normalizedSeries);

        const rawMoves: any[] = Array.isArray(hData?.moves)
          ? hData.moves
          : Array.isArray(hData?.recentMoves)
          ? hData.recentMoves
          : [];
        setMoves(rawMoves);
      }
    } catch (err: any) {
      setError(err?.message || "Failed to connect to yield engine.");
    } finally {
      setLoading(false);
    }
  }, [demoMode, accounts, totalLiquid, totalInvested, yieldAprPct, days]);

  useEffect(() => {
    loadYieldData();
  }, [loadYieldData]);

  // Fallback positions from TreasuryContext if live endpoint returned empty but accounts exist
  const effectivePositions: YieldPosition[] = useMemo(() => {
    if (positions.length > 0) return positions;
    return accounts.map((a) => ({
      accountId: a.accountId,
      accountName: a.name,
      role: a.role,
      address: a.address,
      liquidUsdc: a.liquidUsdc,
      investedUsyc: a.investedUsyc,
      totalEffectiveUsdc: a.totalEffectiveUsdc,
      protectedReserveUsdc: a.protectedReserveUsdc,
      committedLiabilities30dUsdc: a.committedLiabilities30dUsdc,
      safeToInvestUsdc: a.safeToInvestUsdc,
      apyPct: summaryApy ?? yieldAprPct ?? undefined,
      accruedYieldUsdc: "0.000000",
      excludeFromWaterfall: a.excludeFromWaterfall,
    }));
  }, [positions, accounts, summaryApy, yieldAprPct]);

  const kpiInvested = useMemo(
    () =>
      effectivePositions.length > 0
        ? sumUsdc(effectivePositions.map((p) => toUsdcString(p.investedUsyc)))
        : totalInvested,
    [effectivePositions, totalInvested]
  );

  const kpiLiquid = useMemo(
    () =>
      effectivePositions.length > 0
        ? sumUsdc(effectivePositions.map((p) => toUsdcString(p.liquidUsdc)))
        : totalLiquid,
    [effectivePositions, totalLiquid]
  );

  const kpiSafeToInvest = useMemo(
    () =>
      effectivePositions.length > 0
        ? sumUsdc(effectivePositions.map((p) => toUsdcString(p.safeToInvestUsdc)))
        : safeToInvestTotal,
    [effectivePositions, safeToInvestTotal]
  );

  const formattedApy = useMemo(() => {
    const raw = summaryApy ?? yieldAprPct;
    if (!raw) return "—";
    const s = String(raw).trim();
    return s.includes("%") ? `${s} Net` : `${s}% Net`;
  }, [summaryApy, yieldAprPct]);

  const chartData = useMemo(() => {
    return series.map((pt) => ({
      label: pt.label || pt.date,
      invested: toChartNumber(pt.investedUsyc),
      liquid: toChartNumber(pt.liquidUsdc),
      accrued: toChartNumber(pt.accruedYieldUsdc),
    }));
  }, [series]);

  const openModal = (kind: "sweep" | "recall", position: YieldPosition) => {
    setModalAction({ kind, position });
    setModalAmount("");
    setModalError(null);
  };

  const closeModal = () => {
    if (modalBusy) return;
    setModalAction(null);
    setModalAmount("");
    setModalError(null);
  };

  const handleModalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modalAction) return;
    setModalError(null);

    const trimmed = modalAmount.trim();
    if (!isUsdc(trimmed) || toMicro(trimmed) <= 0n) {
      setModalError("Enter a valid positive USDC amount (max 6 decimal places).");
      return;
    }

    const maxAllowed =
      modalAction.kind === "sweep"
        ? toUsdcString(modalAction.position.safeToInvestUsdc)
        : toUsdcString(modalAction.position.investedUsyc);

    if (toMicro(trimmed) > toMicro(maxAllowed)) {
      setModalError(
        modalAction.kind === "sweep"
          ? `Exceeds Safe-to-Invest limit of ${formatUsdc(maxAllowed, { symbol: true })}.`
          : `Exceeds Invested USYC balance of ${formatUsdc(maxAllowed, { symbol: true })}.`
      );
      return;
    }

    setModalBusy(true);
    try {
      if (demoMode) {
        if (modalAction.kind === "sweep") {
          await sweepExcessLiquidity(modalAction.position.accountId, trimmed);
        } else {
          await recallLiquidity(modalAction.position.accountId, trimmed);
        }
      } else {
        const res =
          modalAction.kind === "sweep"
            ? await treasuryPhase1Api.executeSweep(modalAction.position.accountId, trimmed)
            : await treasuryPhase1Api.executeRecall(modalAction.position.accountId, trimmed);
        if (!res.success) {
          throw new Error(res.error || `Failed to execute ${modalAction.kind}.`);
        }
        await Promise.all([loadYieldData(), refreshData()]);
      }

      setToastMsg(
        modalAction.kind === "sweep"
          ? `Swept ${formatUsdc(trimmed, { symbol: true })} from ${modalAction.position.accountName} into USYC.`
          : `Recalled ${formatUsdc(trimmed, { symbol: true })} from USYC back to ${modalAction.position.accountName}.`
      );
      setModalAction(null);
      setModalAmount("");
    } catch (err: any) {
      setModalError(err?.message || `Failed to execute ${modalAction.kind}.`);
    } finally {
      setModalBusy(false);
    }
  };

  const positionColumns: Column<YieldPosition>[] = [
    {
      key: "acct",
      header: "Operating Account",
      render: (p) => (
        <div style={{ display: "grid", gap: 2 }}>
          <button
            type="button"
            className="bz-btn"
            data-v="quiet"
            style={{ padding: 0, fontWeight: 600, color: "var(--ink)", textAlign: "left", justifyContent: "flex-start" }}
            onClick={() => navigate(`/accounts/${encodeURIComponent(p.accountId)}`)}
          >
            {p.accountName}
          </button>
          <span className="bz-faint" style={{ fontSize: "0.78rem" }}>
            {(p.role || "OPERATING").replace(/_/g, " ")}
          </span>
        </div>
      ),
    },
    {
      key: "liquid",
      header: "Liquid USDC",
      align: "r",
      render: (p) => (
        <span className="bz-fig" style={{ color: "var(--liquid)", fontWeight: 600 }}>
          {formatUsdc(toUsdcString(p.liquidUsdc), { symbol: true })}
        </span>
      ),
    },
    {
      key: "invested",
      header: "Invested USYC",
      align: "r",
      render: (p) => (
        <span className="bz-fig" style={{ color: "var(--invested)", fontWeight: 600 }}>
          {formatUsdc(toUsdcString(p.investedUsyc), { symbol: true })}
        </span>
      ),
    },
    {
      key: "reserve",
      header: "Protected Reserve",
      align: "r",
      render: (p) => (
        <div style={{ display: "inline-flex", flexDirection: "column", alignItems: "flex-end", gap: 2 }}>
          <span className="bz-fig">
            {formatUsdc(toUsdcString(p.protectedReserveUsdc), { symbol: true })}
          </span>
          <span className="bz-faint" style={{ fontSize: "0.74rem" }}>
            30d Liab: {formatUsdc(toUsdcString(p.committedLiabilities30dUsdc), { symbol: true })}
          </span>
        </div>
      ),
    },
    {
      key: "safe",
      header: "Safe-to-Invest",
      align: "r",
      render: (p) => {
        const sti = toUsdcString(p.safeToInvestUsdc);
        const status =
          p.role === "PAYROLL"
            ? "BALANCED"
            : toMicro(sti) > 0n
            ? "SAFE_TO_INVEST"
            : "BALANCED";
        return (
          <div style={{ display: "inline-flex", flexDirection: "column", alignItems: "flex-end", gap: 4 }}>
            <strong className="bz-fig" style={{ color: toMicro(sti) > 0n ? "var(--invested)" : "var(--ink-2)" }}>
              {formatUsdc(sti, { symbol: true })}
            </strong>
            <SafeToInvestBadge status={status} />
          </div>
        );
      },
    },
    {
      key: "apy",
      header: "APY",
      align: "r",
      render: (p) => {
        const raw = p.apyPct ?? summaryApy ?? yieldAprPct;
        return (
          <span className="bz-fig" style={{ color: "var(--auto)" }}>
            {raw ? (String(raw).includes("%") ? String(raw) : `${raw}%`) : "—"}
          </span>
        );
      },
    },
    {
      key: "actions",
      header: "Actions",
      align: "r",
      render: (p) => {
        const canSweep = !isReadOnly && toMicro(toUsdcString(p.safeToInvestUsdc)) > 0n;
        const canRecall = !isReadOnly && toMicro(toUsdcString(p.investedUsyc)) > 0n;
        return (
          <div style={{ display: "inline-flex", gap: 6, justifyContent: "flex-end" }}>
            <Button
              variant="primary"
              style={{ padding: "4px 10px", fontSize: "0.8rem" }}
              disabled={!canSweep}
              onClick={() => openModal("sweep", p)}
            >
              <TrendingUp size={13} />
              Sweep
            </Button>
            <Button
              variant="secondary"
              style={{ padding: "4px 10px", fontSize: "0.8rem" }}
              disabled={!canRecall}
              onClick={() => openModal("recall", p)}
            >
              <ArrowDownLeft size={13} />
              Recall
            </Button>
          </div>
        );
      },
    },
  ];

  const moveColumns: Column<YieldMoveItem>[] = [
    {
      key: "at",
      header: "Timestamp",
      render: (m) => {
        const ts = m.at || m.createdAt || m.timestamp;
        return (
          <span className="bz-faint" style={{ fontSize: "0.82rem", whiteSpace: "nowrap" }}>
            {ts ? new Date(ts).toLocaleString() : "—"}
          </span>
        );
      },
    },
    {
      key: "kind",
      header: "Operation",
      render: (m) => {
        const k = String(m.kind || m.actionType || "SWEEP").toUpperCase();
        const isRecall = k.includes("RECALL") || k.includes("REDEEM");
        return (
          <Badge tone={isRecall ? "liquid" : "invested"}>
            {isRecall ? "Recall to USDC" : "Sweep to USYC"}
          </Badge>
        );
      },
    },
    {
      key: "acct",
      header: "Account",
      render: (m) => (
        <span style={{ fontWeight: 500 }}>
          {m.accountName || m.accountId}
        </span>
      ),
    },
    {
      key: "reason",
      header: "Reason / Actor",
      render: (m) => (
        <span className="bz-muted" style={{ fontSize: "0.84rem" }}>
          {m.reason || m.actor || (m.autonomous ? "TreasurySentinelAgent" : "Manual Operator")}
        </span>
      ),
    },
    {
      key: "tx",
      header: "Tx Hash",
      render: (m) =>
        m.txHash ? (
          <CopyChip value={m.txHash} label="transaction hash" />
        ) : (
          <span className="bz-faint">—</span>
        ),
    },
    {
      key: "amt",
      header: "Amount (USDC)",
      align: "r",
      render: (m) => (
        <strong className="bz-fig">
          {formatUsdc(toUsdcString(m.amountUsdc), { symbol: true })}
        </strong>
      ),
    },
  ];

  const tooltipStyle = {
    backgroundColor: "var(--surface-elevated)",
    border: "1px solid var(--rule)",
    borderRadius: "var(--r-ctl)",
    color: "var(--ink)",
    fontSize: "0.82rem",
  };

  return (
    <div style={{ display: "grid", gap: 24 }}>
      {/* Header */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "baseline",
          flexWrap: "wrap",
          gap: 12,
        }}
      >
        <div>
          <h2 style={{ font: "600 var(--fs-4)/1.1 var(--font-figure)", margin: 0 }}>
            Yield Machine (USYC)
          </h2>
          <p className="bz-muted" style={{ margin: "4px 0 0", maxWidth: "74ch" }}>
            Short-duration US Treasury Bill yield via Hashnote USYC on Arc L1. Sweep surplus liquidity above departmental reserve floors and recall at T+0.
          </p>
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <Button
            variant="secondary"
            loading={loading}
            onClick={() => loadYieldData()}
          >
            <RefreshCw size={14} />
            Refresh Yield
          </Button>
        </div>
      </div>

      {error && (
        <Banner tone="danger" title="Yield Engine Sync Error">
          {error}
        </Banner>
      )}

      {toastMsg && (
        <Banner tone="auto" title="Yield Operation Completed">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <span>{toastMsg}</span>
            <Button
              variant="quiet"
              style={{ padding: "2px 8px", fontSize: "0.8rem" }}
              onClick={() => setToastMsg(null)}
            >
              Dismiss
            </Button>
          </div>
        </Banner>
      )}

      {/* USYC Vault Overview KPI Strip */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(185px, 1fr))",
          gap: 12,
        }}
      >
        <div className="bz-panel" style={{ padding: "14px 16px", display: "grid", gap: 4 }}>
          <span className="bz-faint" style={{ fontSize: "var(--fs-0)" }}>Total Invested USYC</span>
          <strong className="bz-fig" style={{ fontSize: "var(--fs-3)", color: "var(--invested)" }}>
            {formatUsdc(kpiInvested, { symbol: true })}
          </strong>
          <span className="bz-faint" style={{ fontSize: "0.75rem" }}>Active T-Bill vault balance</span>
        </div>

        <div className="bz-panel" style={{ padding: "14px 16px", display: "grid", gap: 4 }}>
          <span className="bz-faint" style={{ fontSize: "var(--fs-0)" }}>Total Liquid USDC</span>
          <strong className="bz-fig" style={{ fontSize: "var(--fs-3)", color: "var(--liquid)" }}>
            {formatUsdc(kpiLiquid, { symbol: true })}
          </strong>
          <span className="bz-faint" style={{ fontSize: "0.75rem" }}>Immediate operating cash</span>
        </div>

        <div className="bz-panel" style={{ padding: "14px 16px", display: "grid", gap: 4 }}>
          <span className="bz-faint" style={{ fontSize: "var(--fs-0)" }}>Total Safe-to-Invest</span>
          <strong className="bz-fig" style={{ fontSize: "var(--fs-3)", color: "var(--invested)" }}>
            {formatUsdc(kpiSafeToInvest, { symbol: true })}
          </strong>
          <span className="bz-faint" style={{ fontSize: "0.75rem" }}>Eligible above reserve floors</span>
        </div>

        <div className="bz-panel" style={{ padding: "14px 16px", display: "grid", gap: 4 }}>
          <span className="bz-faint" style={{ fontSize: "var(--fs-0)" }}>Weighted Net APY</span>
          <strong className="bz-fig" style={{ fontSize: "var(--fs-3)", color: "var(--auto)" }}>
            {formattedApy}
          </strong>
          <span className="bz-faint" style={{ fontSize: "0.75rem" }}>USYC oracle net yield</span>
        </div>

        <div className="bz-panel" style={{ padding: "14px 16px", display: "grid", gap: 4 }}>
          <span className="bz-faint" style={{ fontSize: "var(--fs-0)" }}>Accrued Yield ({days}d)</span>
          <strong className="bz-fig" style={{ fontSize: "var(--fs-3)", color: "var(--auto)" }}>
            {formatUsdc(totalAccrued, { symbol: true })}
          </strong>
          <span className="bz-faint" style={{ fontSize: "0.75rem" }}>Realized & accrued</span>
        </div>
      </div>

      {/* Recharts Yield History & Allocation Chart */}
      <Panel
        title="USYC Allocation & Yield History"
        actions={
          <div style={{ display: "flex", gap: 6 }}>
            {([7, 30, 90] as const).map((d) => (
              <Button
                key={d}
                variant={days === d ? "primary" : "secondary"}
                style={{ padding: "4px 10px", fontSize: "0.8rem" }}
                onClick={() => setDays(d)}
              >
                {d}d
              </Button>
            ))}
          </div>
        }
      >
        {loading && chartData.length === 0 ? (
          <div style={{ display: "grid", gap: 10, padding: "16px 0" }}>
            <Skeleton h={20} w="40%" />
            <Skeleton h={220} />
          </div>
        ) : chartData.length === 0 ? (
          <EmptyState
            title="No yield history points available yet"
            action={
              <Button variant="secondary" onClick={() => navigate("/funding")}>
                Fund Treasury Accounts
              </Button>
            }
          >
            <span>Sweep surplus USDC into USYC to track daily yield balances and accruals.</span>
          </EmptyState>
        ) : (
          <div style={{ width: "100%", height: 280 }}>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={chartData}
                margin={{ top: 8, right: 16, left: 0, bottom: 8 }}
              >
                <defs>
                  <linearGradient id="yieldInvestedGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="var(--invested)" stopOpacity={0.38} />
                    <stop offset="95%" stopColor="var(--invested)" stopOpacity={0.02} />
                  </linearGradient>
                  <linearGradient id="yieldLiquidGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="var(--liquid)" stopOpacity={0.32} />
                    <stop offset="95%" stopColor="var(--liquid)" stopOpacity={0.02} />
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
                  width={60}
                />
                <Tooltip
                  contentStyle={tooltipStyle}
                  formatter={(value: unknown, name: unknown) => [
                    formatTooltipUsd(value),
                    name === "invested"
                      ? "Invested USYC"
                      : name === "liquid"
                      ? "Liquid USDC"
                      : "Accrued Yield",
                  ]}
                />
                <Legend
                  wrapperStyle={{ fontSize: "0.8rem", color: "var(--ink-2)" }}
                  formatter={(val) =>
                    val === "invested"
                      ? "Invested USYC"
                      : val === "liquid"
                      ? "Liquid USDC"
                      : "Accrued Yield"
                  }
                />
                <Area
                  type="monotone"
                  dataKey="invested"
                  stroke="var(--invested)"
                  strokeWidth={2}
                  fill="url(#yieldInvestedGrad)"
                />
                <Area
                  type="monotone"
                  dataKey="liquid"
                  stroke="var(--liquid)"
                  strokeWidth={2}
                  fill="url(#yieldLiquidGrad)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </Panel>

      {/* Safe-to-Invest Calculator per Account */}
      <Panel
        title="Safe-to-Invest Calculator per Account"
        actions={
          <Badge tone="invested" hollow>
            {effectivePositions.length}{" "}
            {effectivePositions.length === 1 ? "Account" : "Accounts"}
          </Badge>
        }
      >
        <DataTable
          columns={positionColumns}
          rows={effectivePositions}
          rowKey={(p) => p.accountId}
          empty={
            <EmptyState
              title="No operating accounts configured"
              action={
                <Button variant="primary" onClick={() => navigate("/onboarding")}>
                  Run Treasury Onboarding
                </Button>
              }
            >
              <span>Create operating accounts to calculate Safe-to-Invest surplus and execute USYC sweeps.</span>
            </EmptyState>
          }
        />
      </Panel>

      {/* Recent Yield Moves Log */}
      <Panel
        title={`Recent Yield Moves (${moves.length})`}
        actions={
          <span className="bz-faint" style={{ fontSize: "0.82rem" }}>
            Autonomous & manual USYC mints / redemptions
          </span>
        }
      >
        <DataTable
          columns={moveColumns}
          rows={moves}
          rowKey={(m) => m.id || `${m.accountId}-${m.at || m.createdAt}-${m.amountUsdc}`}
          empty={
            <EmptyState title="No recent USYC sweeps or recalls">
              <span>Executed sweeps and T+0 recalls will appear here with onchain transaction hashes.</span>
            </EmptyState>
          }
        />
      </Panel>

      {/* Interactive Sweep / Recall Modal */}
      {modalAction && (
        <div
          className="bz-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={
            modalAction.kind === "sweep" ? "Sweep USDC to USYC" : "Recall USYC to USDC"
          }
          onClick={(e) => {
            if (e.target === e.currentTarget) closeModal();
          }}
        >
          <div className="bz-modal">
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                padding: "14px 18px",
                borderBottom: "1px solid var(--rule)",
              }}
            >
              <div>
                <h3 style={{ margin: 0, font: "600 var(--fs-2)/1.2 var(--font-figure)" }}>
                  {modalAction.kind === "sweep"
                    ? `Sweep to USYC · ${modalAction.position.accountName}`
                    : `Recall to Liquid USDC · ${modalAction.position.accountName}`}
                </h3>
                <span className="bz-faint" style={{ fontSize: "0.82rem" }}>
                  Account ID: <span className="bz-hash">{modalAction.position.accountId}</span>
                </span>
              </div>
              <Button
                variant="quiet"
                style={{ padding: 6 }}
                onClick={closeModal}
                aria-label="Close modal"
              >
                <X size={16} />
              </Button>
            </div>

            <form
              onSubmit={handleModalSubmit}
              style={{ padding: 18, display: "grid", gap: 16 }}
            >
              <dl className="bz-kv" style={{ fontSize: "0.9rem" }}>
                <dt>Current Liquid USDC</dt>
                <dd style={{ color: "var(--liquid)", fontWeight: 600 }}>
                  {formatUsdc(toUsdcString(modalAction.position.liquidUsdc), { symbol: true })}
                </dd>
                <dt>Current Invested USYC</dt>
                <dd style={{ color: "var(--invested)", fontWeight: 600 }}>
                  {formatUsdc(toUsdcString(modalAction.position.investedUsyc), { symbol: true })}
                </dd>
                <dt>
                  {modalAction.kind === "sweep"
                    ? "Max Safe-to-Invest"
                    : "Max Recallable USYC"}
                </dt>
                <dd>
                  <strong>
                    {formatUsdc(
                      modalAction.kind === "sweep"
                        ? toUsdcString(modalAction.position.safeToInvestUsdc)
                        : toUsdcString(modalAction.position.investedUsyc),
                      { symbol: true }
                    )}
                  </strong>
                </dd>
              </dl>

              <Field
                label={
                  modalAction.kind === "sweep"
                    ? "Amount to Sweep into USYC (USDC)"
                    : "Amount to Recall to Liquid USDC (USDC)"
                }
                hint="Exact 6-decimal USDC string (e.g. 5000.000000)."
              >
                {(fid, d) => (
                  <div style={{ display: "flex", gap: 8 }}>
                    <div style={{ flex: 1 }}>
                      <UsdcInput
                        id={fid}
                        describedBy={d}
                        value={modalAmount}
                        onChange={(v) => setModalAmount(v)}
                      />
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      style={{ padding: "6px 10px", fontSize: "0.82rem" }}
                      onClick={() =>
                        setModalAmount(
                          modalAction.kind === "sweep"
                            ? toUsdcString(modalAction.position.safeToInvestUsdc)
                            : toUsdcString(modalAction.position.investedUsyc)
                        )
                      }
                    >
                      Max
                    </Button>
                  </div>
                )}
              </Field>

              {modalError && <Banner tone="danger">{modalError}</Banner>}

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={modalBusy}
                  onClick={closeModal}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  loading={modalBusy}
                  disabled={!modalAmount.trim()}
                >
                  {modalAction.kind === "sweep" ? "Confirm Sweep" : "Confirm Recall"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
