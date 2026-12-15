import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useTreasury } from "../context/TreasuryContext";
import { useAuth } from "../context/AuthContext";
import {
  getPreflightRadar,
  type PreflightRadarResponse,
  type RadarAccountShortfall,
  type RadarLiabilityItem,
} from "../api/payablesPhase2Api";
import { RailBadge } from "../domain";
import {
  Badge,
  Banner,
  Button,
  DataTable,
  EmptyState,
  Panel,
  Skeleton,
  type Column,
} from "../primitives";
import { formatUsdc, fromMicro, toMicro } from "../money";
import type * as T from "../types";

const WINDOWS = [
  { hours: 24, label: "24h" },
  { hours: 48, label: "48h" },
  { hours: 72, label: "72h" },
  { hours: 168, label: "7d (168h)" },
] as const;

function formatCountdown(hours: number): string {
  if (!Number.isFinite(hours)) return "—";
  if (hours <= 0) return `Overdue (${Math.abs(Math.round(hours))}h)`;
  if (hours < 24) return `${Math.max(1, Math.round(hours))}h left`;
  const days = Math.floor(hours / 24);
  const rem = Math.round(hours % 24);
  return rem > 0 ? `${days}d ${rem}h` : `${days}d`;
}

function buildDemoRadar(
  windowHours: number,
  liabilities: T.Liability[],
  accounts: T.AccountDistribution[]
): PreflightRadarResponse {
  const now = Date.now();
  const acctMap = new Map(accounts.map((a) => [a.accountId, a]));

  const upcoming: RadarLiabilityItem[] = [];
  const dueByAccount = new Map<string, bigint>();
  const countByAccount = new Map<string, number>();

  for (const l of liabilities) {
    if (l.status === "SETTLED" || l.status === "CANCELLED") continue;
    const dueMs = new Date(l.dueDate).getTime();
    if (!Number.isFinite(dueMs)) continue;
    const hoursUntilDue = (dueMs - now) / (1000 * 60 * 60);
    if (hoursUntilDue > windowHours) continue;

    const amt = toMicro(String(l.amountUsdc ?? "0"));
    dueByAccount.set(l.accountId, (dueByAccount.get(l.accountId) ?? 0n) + amt);
    countByAccount.set(l.accountId, (countByAccount.get(l.accountId) ?? 0) + 1);

    const acct = acctMap.get(l.accountId);
    const liquid = acct ? toMicro(String(acct.liquidUsdc ?? "0")) : 0n;
    const shortfall = amt > liquid ? amt - liquid : 0n;

    upcoming.push({
      liabilityId: l.liabilityId,
      accountId: l.accountId,
      accountName: acct?.name || l.accountId || "Account",
      vendorId: l.vendorId,
      title: l.title,
      category: l.category,
      amountUsdc: String(l.amountUsdc ?? "0"),
      dueDate: l.dueDate,
      status: l.status,
      preferredRail: l.rail,
      hoursUntilDue: Math.round(hoursUntilDue),
      cashReady: shortfall === 0n,
      shortfallUsdc: fromMicro(shortfall),
    });
  }

  upcoming.sort((a, b) => a.hoursUntilDue - b.hoursUntilDue);

  const accountShortfalls: RadarAccountShortfall[] = [];
  let totalDue = 0n;
  let totalShortfall = 0n;
  let totalRecall = 0n;

  for (const [accountId, dueMicro] of dueByAccount.entries()) {
    const acct = acctMap.get(accountId);
    const liquidMicro = acct ? toMicro(String(acct.liquidUsdc ?? "0")) : 0n;
    const investedMicro = acct ? toMicro(String(acct.investedUsyc ?? "0")) : 0n;
    const shortfallMicro = dueMicro > liquidMicro ? dueMicro - liquidMicro : 0n;
    const recallMicro =
      shortfallMicro > 0n
        ? shortfallMicro <= investedMicro
          ? shortfallMicro
          : investedMicro
        : 0n;

    totalDue += dueMicro;
    totalShortfall += shortfallMicro;
    totalRecall += recallMicro;

    accountShortfalls.push({
      accountId,
      accountName: acct?.name || accountId,
      liquidCashUsdc: fromMicro(liquidMicro),
      investedUsycUsdc: fromMicro(investedMicro),
      totalDueUsdc: fromMicro(dueMicro),
      shortfallUsdc: fromMicro(shortfallMicro),
      recommendedRecallUsdc: fromMicro(recallMicro),
      requiresRecall: shortfallMicro > 0n,
      canCoverFromUsyc: shortfallMicro <= investedMicro,
      liabilitiesCount: countByAccount.get(accountId) ?? 0,
    });
  }

  return {
    windowHours,
    upcomingLiabilities: upcoming,
    accountShortfalls,
    totalDueUsdc: fromMicro(totalDue),
    totalShortfallUsdc: fromMicro(totalShortfall),
    totalRecommendedRecallUsdc: fromMicro(totalRecall),
  };
}

export function PreflightRadarView() {
  const navigate = useNavigate();
  const auth = useAuth();
  const { liabilities, accounts, recallLiquidity } = useTreasury();

  const [windowHours, setWindowHours] = useState<number>(48);
  const [radar, setRadar] = useState<PreflightRadarResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [recallingAccountId, setRecallingAccountId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: "auto" | "danger" | "info";
    title: string;
    detail: string;
  } | null>(null);

  const loadRadar = useCallback(async () => {
    if (auth.demoMode) {
      setRadar(buildDemoRadar(windowHours, liabilities, accounts));
      setError(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await getPreflightRadar(windowHours);
      if (!res.success) {
        setError(res.error || "Failed to load Pre-Flight Radar.");
        setRadar(null);
        return;
      }
      const payload = (res.data ?? res) as Partial<PreflightRadarResponse>;
      const normalizedUpcoming: RadarLiabilityItem[] = Array.isArray(
        payload.upcomingLiabilities
      )
        ? payload.upcomingLiabilities.map((raw: any, idx: number) => {
            const shortfallStr = String(raw?.shortfallUsdc ?? raw?.shortfall_usdc ?? "0");
            const acctId = String(raw?.accountId ?? raw?.account_id ?? "");
            const rail =
              raw?.preferredRail ??
              raw?.preferredPaymentRail ??
              raw?.preferred_rail ??
              raw?.preferred_payment_rail ??
              "DISBURSAL_VAULT";
            return {
              liabilityId: String(
                raw?.liabilityId ?? raw?.liability_id ?? raw?.id ?? `radar-item-${idx}`
              ),
              accountId: acctId,
              accountName:
                raw?.accountName ?? raw?.account_name ?? (acctId || "Account"),
              vendorId: String(raw?.vendorId ?? raw?.vendor_id ?? ""),
              title: String(raw?.title ?? "Untitled Liability"),
              category: raw?.category,
              amountUsdc: String(raw?.amountUsdc ?? raw?.amount_usdc ?? "0"),
              dueDate: String(raw?.dueDate ?? raw?.due_date ?? ""),
              status: String(raw?.status ?? "SCHEDULED"),
              preferredRail: rail,
              hoursUntilDue: Number(raw?.hoursUntilDue ?? raw?.hours_until_due ?? 0),
              cashReady:
                typeof raw?.cashReady === "boolean"
                  ? raw.cashReady
                  : typeof raw?.cash_ready === "boolean"
                  ? raw.cash_ready
                  : Number(shortfallStr) <= 0,
              shortfallUsdc: shortfallStr,
            };
          })
        : [];

      const normalizedShortfalls: RadarAccountShortfall[] = Array.isArray(
        payload.accountShortfalls
      )
        ? payload.accountShortfalls.map((raw: any, idx: number) => {
            const acctId = String(
              raw?.accountId ?? raw?.account_id ?? `shortfall-account-${idx}`
            );
            const shortfallStr = String(raw?.shortfallUsdc ?? raw?.shortfall_usdc ?? "0");
            const investedStr = String(
              raw?.investedUsycUsdc ?? raw?.invested_usyc_usdc ?? "0"
            );
            return {
              accountId: acctId,
              accountName:
                raw?.accountName ?? raw?.account_name ?? (acctId || "Account"),
              liquidCashUsdc: String(raw?.liquidCashUsdc ?? raw?.liquid_cash_usdc ?? "0"),
              investedUsycUsdc: investedStr,
              totalDueUsdc: String(raw?.totalDueUsdc ?? raw?.total_due_usdc ?? "0"),
              shortfallUsdc: shortfallStr,
              recommendedRecallUsdc: String(
                raw?.recommendedRecallUsdc ?? raw?.recommended_recall_usdc ?? "0"
              ),
              requiresRecall:
                typeof raw?.requiresRecall === "boolean"
                  ? raw.requiresRecall
                  : Number(shortfallStr) > 0,
              canCoverFromUsyc:
                typeof raw?.canCoverFromUsyc === "boolean"
                  ? raw.canCoverFromUsyc
                  : Number(shortfallStr) <= Number(investedStr),
              liabilitiesCount: Number(raw?.liabilitiesCount ?? raw?.liabilities_count ?? 0),
            };
          })
        : [];

      setRadar({
        windowHours: payload.windowHours ?? windowHours,
        upcomingLiabilities: normalizedUpcoming,
        accountShortfalls: normalizedShortfalls,
        totalDueUsdc: String(payload.totalDueUsdc ?? "0"),
        totalShortfallUsdc: String(payload.totalShortfallUsdc ?? "0"),
        totalRecommendedRecallUsdc: String(payload.totalRecommendedRecallUsdc ?? "0"),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load Pre-Flight Radar.");
      setRadar(null);
    } finally {
      setLoading(false);
    }
  }, [auth.demoMode, windowHours, liabilities, accounts]);

  useEffect(() => {
    loadRadar();
  }, [loadRadar]);

  const handleRecall = async (acct: RadarAccountShortfall) => {
    const recallAmount = String(acct.recommendedRecallUsdc ?? "0");
    setRecallingAccountId(acct.accountId);
    setFeedback(null);
    try {
      await recallLiquidity(acct.accountId, recallAmount);
      setFeedback({
        tone: "auto",
        title: "USYC Recall Executed",
        detail: `Recalled ${formatUsdc(recallAmount, { symbol: true })} from USYC into ${acct.accountName || acct.accountId || "Account"}.`,
      });
      await loadRadar();
    } catch (err) {
      setFeedback({
        tone: "danger",
        title: "USYC Recall Failed",
        detail: err instanceof Error ? err.message : "Could not recall liquidity.",
      });
    } finally {
      setRecallingAccountId(null);
    }
  };

  const shortfallAccounts = useMemo(
    () => (radar?.accountShortfalls ?? []).filter((a) => a.requiresRecall),
    [radar]
  );

  const columns: Column<RadarLiabilityItem>[] = [
    {
      key: "countdown",
      header: "Countdown",
      render: (item) => {
        const tone =
          item.hoursUntilDue <= 0
            ? "danger"
            : item.hoursUntilDue <= 24
            ? "gate"
            : "info";
        return <Badge tone={tone}>{formatCountdown(item.hoursUntilDue)}</Badge>;
      },
    },
    {
      key: "bill",
      header: "Bill & Account",
      render: (item) => (
        <div style={{ display: "grid", gap: 2 }}>
          <Link
            to={`/bills/${encodeURIComponent(item.liabilityId)}`}
            style={{ color: "var(--ink)", fontWeight: 600, textDecoration: "underline" }}
          >
            {item.title}
          </Link>
          <span className="bz-faint" style={{ fontSize: "0.8rem" }}>
            {item.accountName || item.accountId || "Account"}
            {item.category ? ` · ${item.category}` : ""}
          </span>
        </div>
      ),
    },
    {
      key: "rail",
      header: "Payment Rail",
      render: (item) => {
        const rail =
          item.preferredRail ??
          (item as RadarLiabilityItem & { preferredPaymentRail?: string })
            .preferredPaymentRail ??
          "DISBURSAL_VAULT";
        return rail ? (
          <RailBadge rail={rail as T.PaymentRail} />
        ) : (
          <span className="bz-faint">—</span>
        );
      },
    },
    {
      key: "readiness",
      header: "Liquidity Status",
      render: (item) => {
        const shortfallStr = String(item.shortfallUsdc ?? "0");
        const isCashReady = item.cashReady ?? Number(shortfallStr) <= 0;
        return isCashReady ? (
          <Badge tone="auto">Cash Ready</Badge>
        ) : (
          <Badge tone="gate">
            Recall Needed ({formatUsdc(shortfallStr, { symbol: true })})
          </Badge>
        );
      },
    },
    {
      key: "amount",
      header: "Amount (USDC)",
      align: "r",
      render: (item) => (
        <span className="bz-fig" style={{ fontWeight: 600 }}>
          {formatUsdc(String(item.amountUsdc ?? "0"), { symbol: true })}
        </span>
      ),
    },
    {
      key: "inspect",
      header: "",
      align: "r",
      render: (item) => (
        <Button
          variant="quiet"
          onClick={() => navigate(`/bills/${encodeURIComponent(item.liabilityId)}`)}
        >
          Inspect →
        </Button>
      ),
    },
  ];

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {/* Header */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          flexWrap: "wrap",
          gap: 12,
        }}
      >
        <div>
          <h2 style={{ font: "600 var(--fs-4)/1.1 var(--font-figure)", margin: 0 }}>
            48h Pre-Flight Radar & Shortfall Monitor
          </h2>
          <p className="bz-muted" style={{ margin: "4px 0 0", maxWidth: "74ch" }}>
            Proactive cash-readiness forecast by Liability Radar (#102) and Treasury Sentinel (#101). Recall USYC yield before scheduled bills hit maturity.
          </p>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <div
            style={{
              display: "inline-flex",
              gap: 4,
              padding: 4,
              borderRadius: "var(--r-ctl)",
              background: "var(--sunken)",
              border: "1px solid var(--rule)",
            }}
            role="group"
            aria-label="Lookahead window"
          >
            {WINDOWS.map((w) => (
              <Button
                key={w.hours}
                variant={windowHours === w.hours ? "primary" : "quiet"}
                style={{ padding: "4px 10px", fontSize: "var(--fs-0)" }}
                onClick={() => setWindowHours(w.hours)}
              >
                {w.label}
              </Button>
            ))}
          </div>
          <Button variant="secondary" onClick={() => navigate("/bills")}>
            Bills Matrix
          </Button>
          <Button variant="quiet" loading={loading} onClick={loadRadar}>
            Refresh
          </Button>
        </div>
      </div>

      {error && (
        <Banner tone="danger" title="Pre-Flight Radar Unavailable">
          {error}
        </Banner>
      )}

      {feedback && (
        <Banner tone={feedback.tone} title={feedback.title}>
          {feedback.detail}
        </Banner>
      )}

      {/* Top Summary Metrics */}
      {loading && !radar ? (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
          <Skeleton h={92} />
          <Skeleton h={92} />
          <Skeleton h={92} />
        </div>
      ) : (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
            gap: 12,
          }}
        >
          <div
            style={{
              padding: 16,
              background: "var(--surface)",
              border: "1px solid var(--rule)",
              borderRadius: "var(--r-panel)",
              display: "grid",
              gap: 6,
            }}
          >
            <span className="bz-faint" style={{ fontSize: "var(--fs-0)", fontWeight: 600 }}>
              Total Due in {windowHours}h Window
            </span>
            <span className="bz-fig" style={{ fontSize: "var(--fs-3)", fontWeight: 600, color: "var(--ink)" }}>
              {formatUsdc(String(radar?.totalDueUsdc ?? "0"), { symbol: true })}
            </span>
            <span className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
              {(radar?.upcomingLiabilities ?? []).length} upcoming bill
              {(radar?.upcomingLiabilities ?? []).length === 1 ? "" : "s"}
            </span>
          </div>

          <div
            style={{
              padding: 16,
              background: "var(--surface)",
              border: "1px solid var(--rule)",
              borderRadius: "var(--r-panel)",
              display: "grid",
              gap: 6,
            }}
          >
            <span className="bz-faint" style={{ fontSize: "var(--fs-0)", fontWeight: 600 }}>
              Total Liquid Shortfall
            </span>
            <span
              className="bz-fig"
              style={{
                fontSize: "var(--fs-3)",
                fontWeight: 600,
                color:
                  toMicro(String(radar?.totalShortfallUsdc ?? "0")) > 0n
                    ? "var(--danger)"
                    : "var(--auto)",
              }}
            >
              {formatUsdc(String(radar?.totalShortfallUsdc ?? "0"), { symbol: true })}
            </span>
            <span className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
              {shortfallAccounts.length} account{shortfallAccounts.length === 1 ? "" : "s"} short of liquid cash
            </span>
          </div>

          <div
            style={{
              padding: 16,
              background: "var(--surface)",
              border: "1px solid var(--rule)",
              borderRadius: "var(--r-panel)",
              display: "grid",
              gap: 6,
            }}
          >
            <span className="bz-faint" style={{ fontSize: "var(--fs-0)", fontWeight: 600 }}>
              Recommended USYC Recall
            </span>
            <span className="bz-fig" style={{ fontSize: "var(--fs-3)", fontWeight: 600, color: "var(--invested)" }}>
              {formatUsdc(String(radar?.totalRecommendedRecallUsdc ?? "0"), { symbol: true })}
            </span>
            <span className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
              Redeemable T+0 into liquid USDC
            </span>
          </div>
        </div>
      )}

      {/* Account Shortfall Warning Cards */}
      {shortfallAccounts.length > 0 && (
        <div style={{ display: "grid", gap: 12 }}>
          <h3 style={{ font: "600 var(--fs-2)/1.2 var(--font-figure)", margin: 0 }}>
            Account Shortfall Warnings
          </h3>
          <div className="bz-grid">
            {shortfallAccounts.map((acct, idx) => (
              <Panel
                key={acct.accountId || `shortfall-${idx}`}
                title={acct.accountName || acct.accountId || "Account"}
                tone={acct.canCoverFromUsyc ? "gate" : "danger"}
                actions={
                  <Badge tone={acct.canCoverFromUsyc ? "gate" : "danger"}>
                    {acct.canCoverFromUsyc ? "Recallable from USYC" : "Funding Needed"}
                  </Badge>
                }
              >
                <div style={{ display: "grid", gap: 12 }}>
                  <dl className="bz-kv">
                    <dt>Liquid Cash (B_L)</dt>
                    <dd style={{ color: "var(--liquid)", fontWeight: 600 }}>
                      {formatUsdc(String(acct.liquidCashUsdc ?? "0"), { symbol: true })}
                    </dd>
                    <dt>Total Due ({acct.liabilitiesCount} bills)</dt>
                    <dd style={{ fontWeight: 600 }}>
                      {formatUsdc(String(acct.totalDueUsdc ?? "0"), { symbol: true })}
                    </dd>
                    <dt>Invested USYC (B_Y)</dt>
                    <dd style={{ color: "var(--invested)", fontWeight: 600 }}>
                      {formatUsdc(String(acct.investedUsycUsdc ?? "0"), { symbol: true })}
                    </dd>
                    <dt>Shortfall</dt>
                    <dd style={{ color: "var(--danger)", fontWeight: 600 }}>
                      {formatUsdc(String(acct.shortfallUsdc ?? "0"), { symbol: true })}
                    </dd>
                  </dl>

                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {toMicro(String(acct.recommendedRecallUsdc ?? "0")) > 0n && (
                      <Button
                        variant="primary"
                        loading={recallingAccountId === acct.accountId}
                        onClick={() => handleRecall(acct)}
                      >
                        Recall {formatUsdc(String(acct.recommendedRecallUsdc ?? "0"), { symbol: true })} USYC
                      </Button>
                    )}
                    <Link
                      to="/funding"
                      className="bz-btn"
                      data-v="secondary"
                      style={{ textDecoration: "none" }}
                    >
                      Fund Account
                    </Link>
                  </div>
                </div>
              </Panel>
            ))}
          </div>
        </div>
      )}

      {/* Pre-Flight Timeline Table */}
      <Panel
        title={`Upcoming Liabilities (${windowHours}h Lookahead)`}
        actions={
          <Badge tone="neutral" hollow>
            {(radar?.upcomingLiabilities ?? []).length} scheduled
          </Badge>
        }
      >
        <DataTable
          columns={columns}
          rows={radar?.upcomingLiabilities ?? []}
          rowKey={(item) =>
            item.liabilityId || `${item.accountId}-${item.vendorId}-${item.dueDate}`
          }
          empty={
            <EmptyState
              title={`No liabilities due in the next ${windowHours} hours`}
              action={
                windowHours < 168 ? (
                  <Button variant="secondary" onClick={() => setWindowHours(168)}>
                    Expand to 7-Day Window
                  </Button>
                ) : (
                  <Button variant="secondary" onClick={() => navigate("/bills")}>
                    View All Bills
                  </Button>
                )
              }
            >
              <p className="bz-muted" style={{ margin: "4px 0 0" }}>
                All scheduled payments inside this lookahead window are clear.
              </p>
            </EmptyState>
          }
        />
      </Panel>
    </div>
  );
}
