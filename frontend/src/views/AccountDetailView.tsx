import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Tooltip,
} from "recharts";
import { ArrowLeft, ShieldCheck, Wallet, TrendingUp, ArrowDownLeft, Save } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useTreasury } from "../context/TreasuryContext";
import {
  treasuryPhase1Api,
  type AccountDetailResponse,
  type AccountJournalEntry,
  type AccountPolicyConfig,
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
  Switch,
  TextInput,
  UsdcInput,
  type Column,
} from "../primitives";
import { formatUsdc, isUsdc, pctOf, toMicro } from "../money";

/** Deterministic 21x21 QR-style SVG matrix derived from a wallet address. */
function DeterministicQrVisual({ address }: { address: string }) {
  const size = 21;
  const cells = useMemo(() => {
    const grid: boolean[][] = Array.from({ length: size }, () =>
      Array.from({ length: size }, () => false)
    );

    const drawFinder = (r0: number, c0: number) => {
      for (let r = 0; r < 7; r++) {
        for (let c = 0; c < 7; c++) {
          const isOuter = r === 0 || r === 6 || c === 0 || c === 6;
          const isInner = r >= 2 && r <= 4 && c >= 2 && c <= 4;
          grid[r0 + r][c0 + c] = isOuter || isInner;
        }
      }
    };

    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Deterministic FNV-1a-like hash stream from wallet address
    const seedStr = (address || "0x0000000000000000000000000000000000000000").toLowerCase();
    let hash = 2166136261;
    for (let i = 0; i < seedStr.length; i++) {
      hash ^= seedStr.charCodeAt(i);
      hash = Math.imul(hash, 16777619) >>> 0;
    }

    const inFinderZone = (r: number, c: number) =>
      (r < 8 && c < 8) || (r < 8 && c >= size - 8) || (r >= size - 8 && c < 8);

    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (inFinderZone(r, c)) continue;
        hash ^= (r * 31 + c * 17 + seedStr.charCodeAt((r * size + c) % seedStr.length)) >>> 0;
        hash = Math.imul(hash, 16777619) >>> 0;
        grid[r][c] = (hash & 1) === 1;
      }
    }
    return grid;
  }, [address]);

  const cellPx = 5;
  const pad = 10;
  const totalPx = size * cellPx + pad * 2;

  return (
    <div
      style={{
        display: "inline-flex",
        padding: 6,
        borderRadius: "var(--r-ctl)",
        border: "1px solid var(--rule)",
        background: "var(--surface-elevated)",
      }}
      title={address}
    >
      <svg
        width={totalPx}
        height={totalPx}
        viewBox={`0 0 ${totalPx} ${totalPx}`}
        role="img"
        aria-label={`QR code for ${address}`}
      >
        <rect x={0} y={0} width={totalPx} height={totalPx} rx={4} fill="var(--surface-elevated)" />
        {cells.map((row, r) =>
          row.map((on, c) =>
            on ? (
              <rect
                key={`${r}-${c}`}
                x={pad + c * cellPx}
                y={pad + r * cellPx}
                width={cellPx}
                height={cellPx}
                rx={0.6}
                fill="var(--ink)"
              />
            ) : null
          )
        )}
      </svg>
    </div>
  );
}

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

function normalizeJournalEntry(r: AccountJournalEntry): AccountJournalEntry {
  const sequenceId = r.sequenceId ?? r.sequence_id;
  const entryId = r.entryId ?? r.id ?? (sequenceId !== undefined ? String(sequenceId) : undefined);
  const timestamp = r.timestamp ?? r.createdAt ?? r.created_at;
  const accountId = r.accountId ?? r.account_id ?? "";
  const actionType = r.actionType ?? r.entryType ?? r.action_type ?? "ENTRY";
  const debitAccount = r.debitAccount ?? r.debit_account;
  const creditAccount = r.creditAccount ?? r.credit_account;
  const amountUsdc = toUsdcString(r.amountUsdc ?? r.amount_usdc);
  const documentRef = r.documentRef ?? r.document_ref;
  const txHash = r.txHash ?? r.tx_hash;
  const currentHash = r.currentHash ?? r.current_hash;
  const previousHash = r.previousHash ?? r.previous_hash;

  return {
    ...r,
    ...(entryId !== undefined ? { entryId: String(entryId) } : {}),
    ...(sequenceId !== undefined ? { sequenceId: Number(sequenceId) } : {}),
    ...(timestamp !== undefined ? { timestamp: String(timestamp), createdAt: String(timestamp) } : {}),
    accountId: String(accountId),
    actionType: String(actionType),
    ...(debitAccount !== undefined ? { debitAccount: String(debitAccount) } : {}),
    ...(creditAccount !== undefined ? { creditAccount: String(creditAccount) } : {}),
    amountUsdc,
    ...(documentRef !== undefined ? { documentRef: String(documentRef) } : {}),
    ...(txHash ? { txHash: String(txHash) } : {}),
    ...(currentHash !== undefined ? { currentHash: String(currentHash) } : {}),
    ...(previousHash !== undefined ? { previousHash: String(previousHash) } : {}),
  };
}

export function AccountDetailView() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { demoMode, role } = useAuth();
  const {
    accounts,
    journal,
    refreshData,
    sweepExcessLiquidity,
    recallLiquidity,
    updateAccountPolicy,
  } = useTreasury();

  const upperRole = (role || "").toUpperCase();
  const isReadOnly =
    !demoMode &&
    (upperRole === "AUDITOR" || upperRole === "VIEWER" || upperRole === "AUDITOR_VIEWER");

  const fallbackAccount = useMemo(
    () => accounts.find((a) => a.accountId === id),
    [accounts, id]
  );

  const [detail, setDetail] = useState<AccountDetailResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Sweep / Recall inline panel state
  const [moveMode, setMoveMode] = useState<"sweep" | "recall">("sweep");
  const [moveAmount, setMoveAmount] = useState<string>("");
  const [moveBusy, setMoveBusy] = useState(false);
  const [moveFeedback, setMoveFeedback] = useState<{
    tone: "auto" | "danger";
    text: string;
  } | null>(null);

  // Editable policy form state
  const [minFloor, setMinFloor] = useState<string>("0");
  const [safetyBuffer, setSafetyBuffer] = useState<string>("1.20");
  const [perTxCap, setPerTxCap] = useState<string>("5000");
  const [dailyCap, setDailyCap] = useState<string>("25000");
  const [maxSweep, setMaxSweep] = useState<string>("25000");
  const [excludeWaterfall, setExcludeWaterfall] = useState<boolean>(false);
  const [policyBusy, setPolicyBusy] = useState(false);
  const [policyFeedback, setPolicyFeedback] = useState<{
    tone: "auto" | "danger";
    text: string;
  } | null>(null);

  const hydratePolicyForm = useCallback(
    (policy?: AccountPolicyConfig, acctExclude?: boolean) => {
      if (policy) {
        const floorVal = policy.minOperatingFloorUsdc ?? policy.min_operating_floor_usdc;
        if (floorVal !== undefined && floorVal !== null) setMinFloor(String(floorVal));
        const bufferVal = policy.safetyBufferRatio ?? policy.safety_buffer_ratio;
        if (bufferVal !== undefined && bufferVal !== null) setSafetyBuffer(String(bufferVal));
        const perTxVal = policy.perTxCapUsdc ?? policy.per_tx_cap_usdc;
        if (perTxVal !== undefined && perTxVal !== null) setPerTxCap(String(perTxVal));
        const dailyVal = policy.dailyCapUsdc ?? policy.daily_cap_usdc;
        if (dailyVal !== undefined && dailyVal !== null) setDailyCap(String(dailyVal));
        const sweepVal =
          policy.maxAutonomousSweepUsdc ??
          policy.maxAutonomousSweepLimit ??
          policy.max_autonomous_sweep_usdc ??
          policy.max_autonomous_sweep_limit;
        if (sweepVal !== undefined && sweepVal !== null) setMaxSweep(String(sweepVal));
        const excludeVal = policy.excludeFromWaterfall ?? policy.exclude_from_waterfall;
        if (excludeVal !== undefined && excludeVal !== null) {
          setExcludeWaterfall(Boolean(excludeVal));
        } else if (acctExclude !== undefined) {
          setExcludeWaterfall(Boolean(acctExclude));
        }
      } else if (acctExclude !== undefined) {
        setExcludeWaterfall(Boolean(acctExclude));
      }
    },
    []
  );

  const fetchDetail = useCallback(async () => {
    if (!id) return;
    if (demoMode) {
      if (fallbackAccount) {
        hydratePolicyForm(undefined, fallbackAccount.excludeFromWaterfall);
      }
      setLoading(false);
      setLoadError(null);
      return;
    }

    setLoading(true);
    setLoadError(null);
    try {
      const res = await treasuryPhase1Api.getAccountDetail(id);
      if (res.success) {
        const payload = (res.data ?? res) as AccountDetailResponse;
        const resolvedAccount = payload.account ?? (payload as any);
        const resolvedPolicy: AccountPolicyConfig = {
          ...(resolvedAccount ?? {}),
          ...(payload.policy ?? {}),
          ...(resolvedAccount?.policy ?? {}),
        };
        const rawEntries: AccountJournalEntry[] = Array.isArray(payload.journalEntries)
          ? payload.journalEntries
          : Array.isArray((payload as any).ledger)
          ? (payload as any).ledger
          : [];
        const normalized: AccountDetailResponse = {
          ...payload,
          account: resolvedAccount,
          policy: resolvedPolicy,
          journalEntries: rawEntries.map(normalizeJournalEntry),
        };
        setDetail(normalized);
        hydratePolicyForm(
          normalized.account?.policy ?? normalized.policy ?? normalized.account,
          normalized.account?.excludeFromWaterfall
        );
      } else {
        setLoadError(res.error || "Failed to load account detail.");
      }
    } catch (err: any) {
      setLoadError(err?.message || "Network error loading account detail.");
    } finally {
      setLoading(false);
    }
  }, [id, demoMode, fallbackAccount, hydratePolicyForm]);

  useEffect(() => {
    fetchDetail();
  }, [fetchDetail]);

  const acct = detail?.account ?? fallbackAccount;

  const liquidUsdc = toUsdcString(acct?.liquidUsdc);
  const investedUsyc = toUsdcString(acct?.investedUsyc);
  const totalEffectiveUsdc = toUsdcString(acct?.totalEffectiveUsdc);
  const safeToInvestUsdc = toUsdcString(acct?.safeToInvestUsdc);
  const protectedReserveUsdc = toUsdcString(
    acct?.protectedReserveUsdc ?? (acct as any)?.protected_reserve_usdc
  );
  const committed30dUsdc = toUsdcString(
    acct?.committedLiabilities30dUsdc ?? (acct as any)?.committed_liabilities_30d_usdc
  );

  const liquidPct = pctOf(liquidUsdc, totalEffectiveUsdc);
  const investedPct = pctOf(investedUsyc, totalEffectiveUsdc);

  const donutData = useMemo(() => {
    const l = toChartNumber(liquidUsdc);
    const inv = toChartNumber(investedUsyc);
    if (l <= 0 && inv <= 0) return [];
    return [
      { name: "Liquid USDC", value: l, color: "var(--liquid)" },
      { name: "Invested USYC", value: inv, color: "var(--invested)" },
    ];
  }, [liquidUsdc, investedUsyc]);

  const journalRows: AccountJournalEntry[] = useMemo(() => {
    if (detail?.journalEntries && detail.journalEntries.length > 0) {
      return detail.journalEntries;
    }
    if (demoMode && id) {
      return journal.filter((j) => j.accountId === id);
    }
    return [];
  }, [detail?.journalEntries, demoMode, id, journal]);

  const handleYieldMove = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!acct || !id) return;
    setMoveFeedback(null);

    const trimmed = moveAmount.trim();
    if (!isUsdc(trimmed) || toMicro(trimmed) <= 0n) {
      setMoveFeedback({
        tone: "danger",
        text: "Enter a valid positive USDC amount (up to 6 decimal places).",
      });
      return;
    }

    if (moveMode === "sweep" && toMicro(trimmed) > toMicro(safeToInvestUsdc)) {
      setMoveFeedback({
        tone: "danger",
        text: `Amount exceeds Safe-to-Invest ceiling (${formatUsdc(safeToInvestUsdc, { symbol: true })}).`,
      });
      return;
    }

    if (moveMode === "recall" && toMicro(trimmed) > toMicro(investedUsyc)) {
      setMoveFeedback({
        tone: "danger",
        text: `Amount exceeds Invested USYC balance (${formatUsdc(investedUsyc, { symbol: true })}).`,
      });
      return;
    }

    setMoveBusy(true);
    try {
      if (demoMode) {
        if (moveMode === "sweep") {
          await sweepExcessLiquidity(acct.accountId, trimmed);
        } else {
          await recallLiquidity(acct.accountId, trimmed);
        }
      } else {
        const res =
          moveMode === "sweep"
            ? await treasuryPhase1Api.executeSweep(acct.accountId, trimmed)
            : await treasuryPhase1Api.executeRecall(acct.accountId, trimmed);
        if (!res.success) {
          throw new Error(res.error || `Failed to ${moveMode} funds.`);
        }
        await Promise.all([fetchDetail(), refreshData()]);
      }
      setMoveAmount("");
      setMoveFeedback({
        tone: "auto",
        text:
          moveMode === "sweep"
            ? `Swept ${formatUsdc(trimmed, { symbol: true })} USDC into USYC yield vault.`
            : `Recalled ${formatUsdc(trimmed, { symbol: true })} USYC back to liquid USDC.`,
      });
    } catch (err: any) {
      setMoveFeedback({
        tone: "danger",
        text: err?.message || `Unable to execute ${moveMode}.`,
      });
    } finally {
      setMoveBusy(false);
    }
  };

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!acct || isReadOnly) return;
    setPolicyFeedback(null);
    setPolicyBusy(true);

    const payload = {
      minOperatingFloorUsdc: Number(minFloor) || 0,
      safetyBufferRatio: Number(safetyBuffer) || 1.0,
      perTxCapUsdc: Number(perTxCap) || 0,
      dailyCapUsdc: Number(dailyCap) || 0,
      maxAutonomousSweepUsdc: Number(maxSweep) || 0,
      maxAutonomousSweepLimit: Number(maxSweep) || 0,
      excludeFromWaterfall: excludeWaterfall,
    };

    try {
      if (demoMode) {
        await updateAccountPolicy(acct.accountId, payload);
      } else {
        const res = await treasuryPhase1Api.updateAccountConfig(acct.accountId, payload);
        if (!res.success) {
          throw new Error(res.error || "Failed to update account policy.");
        }
        await Promise.all([fetchDetail(), refreshData()]);
      }
      setPolicyFeedback({
        tone: "auto",
        text: "Account policy guardrails saved and synced with Policy Compliance Agent.",
      });
    } catch (err: any) {
      setPolicyFeedback({
        tone: "danger",
        text: err?.message || "Failed to save policy configuration.",
      });
    } finally {
      setPolicyBusy(false);
    }
  };

  const ledgerColumns: Column<AccountJournalEntry>[] = [
    {
      key: "ts",
      header: "Timestamp",
      render: (r) => {
        const ts = r.timestamp ?? r.createdAt ?? r.created_at;
        return (
          <span className="bz-faint" style={{ fontSize: "0.82rem", whiteSpace: "nowrap" }}>
            {ts ? new Date(ts).toLocaleString() : "—"}
          </span>
        );
      },
    },
    {
      key: "action",
      header: "Action Type",
      render: (r) => {
        const action = String(r.actionType ?? r.entryType ?? r.action_type ?? "ENTRY");
        return (
          <Badge tone="neutral" hollow>
            {action.replace(/_/g, " ")}
          </Badge>
        );
      },
    },
    {
      key: "dc",
      header: "Debit → Credit",
      render: (r) => {
        const debit = r.debitAccount ?? r.debit_account ?? "—";
        const credit = r.creditAccount ?? r.credit_account ?? "—";
        return (
          <span className="bz-muted" style={{ fontSize: "0.84rem" }}>
            {debit} → {credit}
          </span>
        );
      },
    },
    {
      key: "ref",
      header: "Doc Ref",
      render: (r) => (
        <span className="bz-hash" style={{ fontSize: "0.8rem" }}>
          {r.documentRef ?? r.document_ref ?? "—"}
        </span>
      ),
    },
    {
      key: "tx",
      header: "Tx / Entry Hash",
      render: (r) => {
        const hashVal = r.txHash ?? r.tx_hash ?? r.currentHash ?? r.current_hash;
        return hashVal ? (
          <CopyChip value={String(hashVal)} label="transaction hash" />
        ) : (
          <span className="bz-faint">—</span>
        );
      },
    },
    {
      key: "amt",
      header: "Amount (USDC)",
      align: "r",
      render: (r) => (
        <strong className="bz-fig">
          {formatUsdc(toUsdcString(r.amountUsdc ?? r.amount_usdc), { symbol: true })}
        </strong>
      ),
    },
  ];

  if (loading && !acct) {
    return (
      <div style={{ display: "grid", gap: 20 }}>
        <Skeleton w={180} h={28} />
        <Skeleton h={140} />
        <Skeleton h={240} />
      </div>
    );
  }

  if (!acct) {
    return (
      <div style={{ display: "grid", gap: 16 }}>
        <div>
          <Button variant="quiet" onClick={() => navigate("/accounts")}>
            <ArrowLeft size={15} />
            Back to Accounts
          </Button>
        </div>
        <Panel>
          <EmptyState
            title="Account not found"
            action={
              <Button variant="secondary" onClick={() => navigate("/accounts")}>
                Return to Accounts Directory
              </Button>
            }
          >
            <span>
              {loadError || `No operating account with ID "${id}" was found for this tenant.`}
            </span>
          </EmptyState>
        </Panel>
      </div>
    );
  }

  const stiStatus =
    acct.role === "PAYROLL"
      ? "BALANCED"
      : toMicro(safeToInvestUsdc) > 0n
      ? "SAFE_TO_INVEST"
      : "BALANCED";

  return (
    <div style={{ display: "grid", gap: 24 }}>
      {/* Breadcrumb & Header */}
      <div style={{ display: "grid", gap: 10 }}>
        <div>
          <Button
            variant="quiet"
            style={{ padding: "4px 8px", marginLeft: -8 }}
            onClick={() => navigate("/accounts")}
          >
            <ArrowLeft size={15} />
            Accounts / {acct.accountId}
          </Button>
        </div>

        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 12,
          }}
        >
          <div style={{ display: "grid", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <h2 style={{ font: "600 var(--fs-4)/1.1 var(--font-figure)", margin: 0 }}>
                {acct.name}
              </h2>
              <Badge tone="info" hollow>
                {(acct.role || "OPERATING").replace(/_/g, " ")}
              </Badge>
              <Badge tone={acct.isActive === false ? "danger" : "auto"}>
                {acct.isActive === false ? "Inactive" : "Active"}
              </Badge>
              {(acct as any).vaultRegistered !== false && (
                <Badge tone="invested" hollow>
                  <ShieldCheck size={12} />
                  Vault Registered
                </Badge>
              )}
            </div>
            <span className="bz-muted" style={{ fontSize: "0.9rem" }}>
              Account ID: <span className="bz-hash">{acct.accountId}</span> · Network:{" "}
              {acct.chain || "Arc Testnet"}
            </span>
          </div>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button variant="secondary" onClick={() => navigate("/funding")}>
              Fund Account
            </Button>
            <Button variant="secondary" onClick={() => navigate("/transfers")}>
              Internal Transfer
            </Button>
          </div>
        </div>
      </div>

      {loadError && (
        <Banner tone="gate" title="Partial Data Warning">
          {loadError} Showing cached account summary.
        </Banner>
      )}

      {/* Top Row: Wallet QR + Liquidity vs USYC Breakdown */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))",
          gap: 16,
        }}
      >
        {/* Wallet Address & Deterministic QR */}
        <Panel
          title="Onchain Treasury Wallet"
          actions={<Wallet size={16} style={{ color: "var(--ink-3)" }} />}
        >
          <div
            style={{
              display: "flex",
              gap: 18,
              alignItems: "center",
              flexWrap: "wrap",
            }}
          >
            <DeterministicQrVisual address={acct.address} />
            <div style={{ display: "grid", gap: 10, flex: 1, minWidth: 190 }}>
              <div>
                <span className="bz-faint" style={{ fontSize: "var(--fs-0)", display: "block", marginBottom: 4 }}>
                  Deposit Address (Arc L1 USDC)
                </span>
                <CopyChip value={acct.address} label="wallet address" />
              </div>
              <dl className="bz-kv" style={{ fontSize: "0.86rem" }}>
                <dt>Chain</dt>
                <dd>{acct.chain || "Arc Testnet"}</dd>
                <dt>Waterfall</dt>
                <dd>{acct.excludeFromWaterfall ? "Excluded (Shielded)" : "Eligible"}</dd>
                <dt>30d Committed</dt>
                <dd>{formatUsdc(committed30dUsdc, { symbol: true })}</dd>
              </dl>
            </div>
          </div>
        </Panel>

        {/* Liquid USDC vs USYC Yield Breakdown */}
        <Panel
          title="Liquid USDC vs USYC Breakdown"
          actions={<SafeToInvestBadge status={stiStatus} />}
        >
          <div style={{ display: "grid", gap: 14 }}>
            <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
              {donutData.length > 0 && (
                <div style={{ width: 120, height: 120, flexShrink: 0 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={donutData}
                        dataKey="value"
                        nameKey="name"
                        innerRadius={34}
                        outerRadius={54}
                        paddingAngle={2}
                        stroke="none"
                      >
                        {donutData.map((entry) => (
                          <Cell key={entry.name} fill={entry.color} />
                        ))}
                      </Pie>
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "var(--surface-elevated)",
                          border: "1px solid var(--rule)",
                          borderRadius: "var(--r-ctl)",
                          color: "var(--ink)",
                          fontSize: "0.8rem",
                        }}
                        formatter={(v: unknown) => [
                          `$${Number(v ?? 0).toLocaleString(undefined, {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}`,
                          "",
                        ]}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              )}

              <div style={{ display: "grid", gap: 8, flex: 1, minWidth: 180 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                  <span className="bz-faint">Total Effective</span>
                  <strong className="bz-fig" style={{ fontSize: "var(--fs-2)" }}>
                    {formatUsdc(totalEffectiveUsdc, { symbol: true })}
                  </strong>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                  <span style={{ color: "var(--liquid)", fontWeight: 600 }}>Liquid USDC ({liquidPct.toFixed(1)}%)</span>
                  <strong className="bz-fig" style={{ color: "var(--liquid)" }}>
                    {formatUsdc(liquidUsdc, { symbol: true })}
                  </strong>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                  <span style={{ color: "var(--invested)", fontWeight: 600 }}>Invested USYC ({investedPct.toFixed(1)}%)</span>
                  <strong className="bz-fig" style={{ color: "var(--invested)" }}>
                    {formatUsdc(investedUsyc, { symbol: true })}
                  </strong>
                </div>
              </div>
            </div>

            <div className="bz-bar" aria-label={`${liquidPct.toFixed(1)}% liquid, ${investedPct.toFixed(1)}% invested`}>
              <i style={{ width: `${liquidPct}%` }} />
              <i style={{ width: `${investedPct}%` }} />
            </div>

            <dl className="bz-kv" style={{ fontSize: "0.88rem" }}>
              <dt>Protected Reserve Floor</dt>
              <dd>{formatUsdc(protectedReserveUsdc, { symbol: true })}</dd>
              <dt>Safe-to-Invest Surplus</dt>
              <dd>
                <strong style={{ color: "var(--invested)" }}>
                  {formatUsdc(safeToInvestUsdc, { symbol: true })}
                </strong>
              </dd>
            </dl>
          </div>
        </Panel>
      </div>

      {/* Middle Row: Inline Sweep & Recall + Editable Policy Config */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))",
          gap: 16,
        }}
      >
        {/* Inline Sweep & Recall Action Panel */}
        <Panel
          title="Inline USYC Sweep & Recall"
          actions={
            <div style={{ display: "flex", gap: 6 }}>
              <Button
                variant={moveMode === "sweep" ? "primary" : "secondary"}
                style={{ padding: "4px 10px", fontSize: "0.8rem" }}
                onClick={() => {
                  setMoveMode("sweep");
                  setMoveFeedback(null);
                }}
              >
                <TrendingUp size={13} />
                Sweep to USYC
              </Button>
              <Button
                variant={moveMode === "recall" ? "primary" : "secondary"}
                style={{ padding: "4px 10px", fontSize: "0.8rem" }}
                onClick={() => {
                  setMoveMode("recall");
                  setMoveFeedback(null);
                }}
              >
                <ArrowDownLeft size={13} />
                Recall to USDC
              </Button>
            </div>
          }
        >
          <form onSubmit={handleYieldMove} style={{ display: "grid", gap: 14 }}>
            <p className="bz-muted" style={{ margin: 0, fontSize: "0.88rem" }}>
              {moveMode === "sweep"
                ? `Mint USYC from surplus liquid USDC. Maximum safe sweep: ${formatUsdc(safeToInvestUsdc, { symbol: true })}.`
                : `Redeem USYC back to liquid USDC at T+0. Maximum recallable: ${formatUsdc(investedUsyc, { symbol: true })}.`}
            </p>

            <Field
              label={moveMode === "sweep" ? "Sweep Amount (USDC)" : "Recall Amount (USDC)"}
              hint="Exact 6-decimal USDC string. Never silently rounded."
            >
              {(fieldId, d) => (
                <div style={{ display: "flex", gap: 8 }}>
                  <div style={{ flex: 1 }}>
                    <UsdcInput
                      id={fieldId}
                      describedBy={d}
                      value={moveAmount}
                      onChange={(v) => setMoveAmount(v)}
                    />
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    style={{ padding: "6px 10px", fontSize: "0.8rem" }}
                    onClick={() =>
                      setMoveAmount(
                        moveMode === "sweep" ? safeToInvestUsdc : investedUsyc
                      )
                    }
                  >
                    Max
                  </Button>
                </div>
              )}
            </Field>

            {moveFeedback && (
              <Banner tone={moveFeedback.tone}>{moveFeedback.text}</Banner>
            )}

            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <Button
                type="submit"
                variant="primary"
                loading={moveBusy}
                disabled={isReadOnly || !moveAmount.trim()}
              >
                {moveMode === "sweep" ? "Execute USYC Sweep" : "Execute USYC Recall"}
              </Button>
            </div>
          </form>
        </Panel>

        {/* Editable Policy Config Form */}
        <Panel
          title="Policy Guardrails Configuration"
          actions={
            isReadOnly ? (
              <Badge tone="neutral" hollow>Read-Only ({upperRole})</Badge>
            ) : (
              <Badge tone="auto" hollow>Live Enforcement</Badge>
            )
          }
        >
          <form onSubmit={handleSavePolicy} style={{ display: "grid", gap: 12 }}>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
                gap: 12,
              }}
            >
              <Field label="Min Operating Floor (USDC)">
                {(fid) => (
                  <TextInput
                    id={fid}
                    type="number"
                    step="0.01"
                    min="0"
                    disabled={isReadOnly}
                    value={minFloor}
                    onChange={(e) => setMinFloor(e.target.value)}
                  />
                )}
              </Field>
              <Field label="Safety Buffer Ratio (x)">
                {(fid) => (
                  <TextInput
                    id={fid}
                    type="number"
                    step="0.05"
                    min="1"
                    disabled={isReadOnly}
                    value={safetyBuffer}
                    onChange={(e) => setSafetyBuffer(e.target.value)}
                  />
                )}
              </Field>
              <Field label="Per-Tx Cap (USDC)">
                {(fid) => (
                  <TextInput
                    id={fid}
                    type="number"
                    step="0.01"
                    min="0"
                    disabled={isReadOnly}
                    value={perTxCap}
                    onChange={(e) => setPerTxCap(e.target.value)}
                  />
                )}
              </Field>
              <Field label="Daily Spending Cap (USDC)">
                {(fid) => (
                  <TextInput
                    id={fid}
                    type="number"
                    step="0.01"
                    min="0"
                    disabled={isReadOnly}
                    value={dailyCap}
                    onChange={(e) => setDailyCap(e.target.value)}
                  />
                )}
              </Field>
              <Field label="Max Autonomous Sweep (USDC)">
                {(fid) => (
                  <TextInput
                    id={fid}
                    type="number"
                    step="0.01"
                    min="0"
                    disabled={isReadOnly}
                    value={maxSweep}
                    onChange={(e) => setMaxSweep(e.target.value)}
                  />
                )}
              </Field>
            </div>

            <div style={{ paddingTop: 4 }}>
              <Switch
                checked={excludeWaterfall}
                onChange={(v) => {
                  if (!isReadOnly) setExcludeWaterfall(v);
                }}
                label="Exclude from cross-account waterfall (Payroll / Tax Shield)"
              />
            </div>

            {policyFeedback && (
              <Banner tone={policyFeedback.tone}>{policyFeedback.text}</Banner>
            )}

            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <Button
                type="submit"
                variant="primary"
                loading={policyBusy}
                disabled={isReadOnly}
              >
                <Save size={14} />
                Save Policy Rules
              </Button>
            </div>
          </form>
        </Panel>
      </div>

      {/* Per-Account Ledger Table */}
      <Panel
        title={`Account Ledger (${journalRows.length})`}
        actions={
          <Button
            variant="quiet"
            style={{ padding: "2px 8px", fontSize: "0.8rem" }}
            onClick={() => navigate("/ledger")}
          >
            Full Cryptographic Ledger →
          </Button>
        }
      >
        <DataTable
          columns={ledgerColumns}
          rows={journalRows}
          rowKey={(r) =>
            String(
              r.entryId ??
                r.sequenceId ??
                r.sequence_id ??
                r.id ??
                r.currentHash ??
                r.current_hash ??
                `${r.timestamp ?? r.createdAt ?? ""}-${r.documentRef ?? r.document_ref ?? ""}`
            )
          }
          empty={
            <EmptyState title="No ledger entries for this account yet">
              <span>Deposits, sweeps, recalls, and vendor disbursals on this account will appear here.</span>
            </EmptyState>
          }
        />
      </Panel>
    </div>
  );
}
