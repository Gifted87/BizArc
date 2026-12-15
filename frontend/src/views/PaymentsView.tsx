import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Badge,
  Banner,
  Button,
  CopyChip,
  DataTable,
  EmptyState,
  Field,
  Panel,
  Select,
  Skeleton,
  Tabs,
  TextInput,
  type Column,
  type Tone,
} from "../primitives";
import { FIAT_LABEL, RailBadge } from "../domain";
import { useAuth } from "../context/AuthContext";
import { formatUsdc } from "../money";
import {
  getFiatPayouts,
  getPayments,
  type FiatPayoutItem,
  type UnifiedPaymentItem,
} from "../api/payablesPhase2Api";
import type * as T from "../types";

type RailFilter =
  | "ALL"
  | "DISBURSAL_VAULT"
  | "MODULAR_SESSION_KEY"
  | "ERC3009_AUTHORIZATION"
  | "GATEWAY_X402"
  | "FIAT_PAYOUT";

const RAIL_TABS: { id: RailFilter; label: string }[] = [
  { id: "ALL", label: "All Rails" },
  { id: "DISBURSAL_VAULT", label: "DisbursalVault" },
  { id: "MODULAR_SESSION_KEY", label: "Session Key" },
  { id: "ERC3009_AUTHORIZATION", label: "ERC-3009" },
  { id: "GATEWAY_X402", label: "Gateway x402" },
  { id: "FIAT_PAYOUT", label: "Fiat Payout" },
];

function paymentStatusTone(status?: string): Tone {
  const s = (status || "").toUpperCase();
  if (s === "SETTLED" || s === "EXECUTED" || s === "COMPLETE" || s === "COMPLETED") return "auto";
  if (s === "PROCESSING" || s === "INITIATED" || s === "IN_TRANSIT" || s === "DISBURSED") return "info";
  if (s.includes("ESCALATED") || s.includes("PENDING") || s.includes("AWAITING")) return "gate";
  if (s === "FAILED" || s === "REJECTED" || s === "CANCELLED" || s === "RETURNED") return "danger";
  return "neutral";
}

function settlementStepIndex(status?: string): number {
  const s = (status || "").toUpperCase();
  if (s === "SETTLED" || s === "COMPLETE" || s === "COMPLETED" || s === "EXECUTED") return 3;
  if (s === "PROCESSING" || s === "IN_TRANSIT" || s === "SUBMITTED") return 2;
  return 1; // INITIATED / PENDING
}

const DEMO_PAYMENTS: UnifiedPaymentItem[] = [
  {
    paymentId: "pay_demo_001",
    vendorId: "vendor_aws_cloud",
    vendorName: "Amazon Web Services",
    accountId: "acc_opex_infra",
    amountUsdc: "14250.000000",
    rail: "DISBURSAL_VAULT",
    status: "SETTLED",
    txHash: "0x4a8e91c2f7b0d3e5a6c1b2d4e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7",
    invoiceRef: "INV-AWS-2026-04",
    createdAt: new Date(Date.now() - 3600_000 * 6).toISOString(),
  } as unknown as UnifiedPaymentItem,
  {
    paymentId: "pay_demo_002",
    vendorId: "vendor_linear_api",
    vendorName: "Linear Workspace API",
    accountId: "acc_opex_dev",
    amountUsdc: "480.000000",
    rail: "GATEWAY_X402",
    status: "EXECUTED",
    txHash: "0x7c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d",
    invoiceRef: "X402-USAGE-992",
    createdAt: new Date(Date.now() - 3600_000 * 18).toISOString(),
  } as unknown as UnifiedPaymentItem,
  {
    paymentId: "pay_demo_003",
    vendorId: "vendor_cooley_llp",
    vendorName: "Cooley LLP",
    accountId: "acc_opex_legal",
    amountUsdc: "22500.000000",
    rail: "FIAT_PAYOUT",
    status: "PROCESSING",
    payoutId: "cp_wire_88412",
    invoiceRef: "INV-LEGAL-411",
    createdAt: new Date(Date.now() - 3600_000 * 2).toISOString(),
  } as unknown as UnifiedPaymentItem,
];

const DEMO_FIAT_PAYOUTS: FiatPayoutItem[] = [
  {
    payoutId: "cp_wire_88412",
    circlePayoutRef: "CIRC-FW-20260412-88412",
    vendorId: "vendor_cooley_llp",
    vendorName: "Cooley LLP",
    amountUsdc: "22500.000000",
    paymentSubMethod: "FEDWIRE",
    status: "PROCESSING",
    imadOmadTrace: "20260412MMQFMP88001234",
    estimatedArrival: "Same Business Day (T+0)",
    createdAt: new Date(Date.now() - 3600_000 * 2).toISOString(),
  } as unknown as FiatPayoutItem,
];

export function PaymentsView() {
  const navigate = useNavigate();
  const auth = useAuth();

  const [payments, setPayments] = useState<UnifiedPaymentItem[]>([]);
  const [fiatPayouts, setFiatPayouts] = useState<FiatPayoutItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const [railFilter, setRailFilter] = useState<RailFilter>("ALL");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [search, setSearch] = useState<string>("");

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);

    if (auth.demoMode) {
      setPayments(DEMO_PAYMENTS);
      setFiatPayouts(DEMO_FIAT_PAYOUTS);
      setLoading(false);
      return;
    }

    try {
      const [payRes, fiatRes] = await Promise.all([
        getPayments(),
        getFiatPayouts(),
      ]);

      if (payRes.success) {
        const list =
          payRes.data?.payments ??
          payRes.payments ??
          (Array.isArray(payRes.data) ? payRes.data : []);
        setPayments(Array.isArray(list) ? list : []);
      } else {
        setPayments([]);
        setError(payRes.error || "Failed to load unified payments.");
      }

      if (fiatRes.success) {
        const list =
          fiatRes.data?.payouts ??
          fiatRes.payouts ??
          (Array.isArray(fiatRes.data) ? fiatRes.data : []);
        setFiatPayouts(Array.isArray(list) ? list : []);
      } else {
        setFiatPayouts([]);
        if (payRes.success) {
          setError(fiatRes.error || "Failed to load Circle fiat payouts.");
        }
      }
    } catch (err: any) {
      setPayments([]);
      setFiatPayouts([]);
      setError(err?.message || "Network error loading payment telemetry.");
    } finally {
      setLoading(false);
    }
  }, [auth.demoMode]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const tabCounts = useMemo(() => {
    const counts: Record<string, number> = { ALL: payments.length };
    for (const p of payments) {
      const r = String((p as any).rail || "DISBURSAL_VAULT").toUpperCase();
      counts[r] = (counts[r] || 0) + 1;
    }
    return counts;
  }, [payments]);

  const filteredPayments = useMemo(() => {
    const q = search.trim().toLowerCase();
    return payments.filter((p) => {
      const item: any = p;
      const itemRail = String(item.rail || "").toUpperCase();
      const itemStatus = String(item.status || "").toUpperCase();

      if (railFilter !== "ALL" && itemRail !== railFilter) return false;
      if (statusFilter !== "ALL") {
        if (statusFilter === "SETTLED" && !(itemStatus === "SETTLED" || itemStatus === "EXECUTED" || itemStatus === "COMPLETED")) {
          return false;
        } else if (statusFilter === "PROCESSING" && !(itemStatus === "PROCESSING" || itemStatus === "INITIATED" || itemStatus === "DISBURSED")) {
          return false;
        } else if (statusFilter === "ESCALATED" && !(itemStatus.includes("ESCALATED") || itemStatus.includes("PENDING") || itemStatus.includes("AWAITING"))) {
          return false;
        } else if (statusFilter === "FAILED" && !(itemStatus === "FAILED" || itemStatus === "REJECTED")) {
          return false;
        }
      }

      if (q) {
        const haystack = [
          item.vendorName,
          item.vendorId,
          item.txHash,
          item.reference ?? item.invoiceRef,
          item.payoutId,
          item.paymentId,
          item.accountId,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }

      return true;
    });
  }, [payments, railFilter, statusFilter, search]);

  const columns: Column<UnifiedPaymentItem>[] = [
    {
      key: "vendor",
      header: "Vendor & Reference",
      render: (p) => {
        const item: any = p;
        const vId = item.vendorId || "";
        const ref = item.reference ?? item.invoiceRef;
        return (
          <div>
            {vId ? (
              <Link
                to={`/vendors/${encodeURIComponent(vId)}`}
                style={{ fontWeight: 600, color: "var(--ink)", textDecoration: "none" }}
              >
                {item.vendorName || vId}
              </Link>
            ) : (
              <strong style={{ color: "var(--ink)" }}>{item.vendorName || "Unknown Vendor"}</strong>
            )}
            <div className="bz-faint" style={{ fontSize: "0.8rem" }}>
              {ref ? `Ref: ${ref}` : item.paymentId || item.payoutId || "Direct"}
              {item.accountId ? ` · ${item.accountId}` : ""}
            </div>
          </div>
        );
      },
    },
    {
      key: "rail",
      header: "Rail",
      render: (p) => {
        const item: any = p;
        const r = (item.rail || "DISBURSAL_VAULT") as T.PaymentRail;
        const sub = (p.subMethod ?? item.fiatSubMethod ?? item.paymentSubMethod) as
          | T.FiatSubMethod
          | undefined;
        return <RailBadge rail={r} sub={sub} />;
      },
    },
    {
      key: "status",
      header: "Status",
      render: (p) => {
        const item: any = p;
        return (
          <Badge tone={paymentStatusTone(item.status)}>
            {item.status || "UNKNOWN"}
          </Badge>
        );
      },
    },
    {
      key: "amount",
      header: "Amount (USDC)",
      align: "r",
      render: (p) => {
        const item: any = p;
        return (
          <span className="bz-fig" style={{ fontWeight: 600 }}>
            {formatUsdc(String(item.amountUsdc ?? "0"), { symbol: true })}
          </span>
        );
      },
    },
    {
      key: "tx",
      header: "Tx Hash / Payout Ref",
      render: (p) => {
        const item: any = p;
        if (item.txHash) {
          return (
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <CopyChip value={item.txHash} label="transaction hash" />
              <a
                href={`https://testnet.arcscan.app/tx/${item.txHash}`}
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: "var(--info)", fontSize: "0.8rem", fontWeight: 600 }}
              >
                ArcScan ↗
              </a>
            </div>
          );
        }
        if (item.payoutId || item.circlePayoutRef) {
          return <CopyChip value={item.payoutId || item.circlePayoutRef} label="payout reference" />;
        }
        if (item.sprsRequestId) {
          return (
            <Link to="/approvals" style={{ color: "var(--gate)", fontSize: "0.8rem", fontWeight: 600 }}>
              SPRS: {item.sprsRequestId} →
            </Link>
          );
        }
        return <span className="bz-faint">—</span>;
      },
    },
    {
      key: "time",
      header: "Timestamp",
      render: (p) => {
        const item: any = p;
        const ts = item.createdAt || item.timestamp || item.updatedAt;
        return (
          <span className="bz-faint" style={{ fontSize: "0.8rem" }}>
            {ts ? new Date(ts).toLocaleString() : "—"}
          </span>
        );
      },
    },
  ];

  return (
    <div style={{ display: "grid", gap: 24 }}>
      {/* Page Header */}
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
          <h1 style={{ fontSize: "var(--fs-3)", fontWeight: 700, margin: 0, color: "var(--ink)" }}>
            Unified Payments & Settlement Tracker
          </h1>
          <p className="bz-muted" style={{ margin: "4px 0 0", fontSize: "0.9rem" }}>
            Real-time disbursement ledger across all 5 rails (DisbursalVault, Session Keys, ERC-3009, x402, and Circle Fiat Payouts).
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Button variant="secondary" loading={loading} onClick={loadData}>
            Refresh
          </Button>
          <Button variant="primary" onClick={() => navigate("/payables/pay")}>
            + Pay a Vendor
          </Button>
        </div>
      </div>

      {error && (
        <Banner tone="danger" title="Sync Error">
          {error}
        </Banner>
      )}

      {/* Unified Payments Table Panel */}
      <Panel
        title="Unified Disbursements"
        actions={<Badge tone="neutral">{filteredPayments.length} Shown</Badge>}
      >
        <div style={{ display: "grid", gap: 16 }}>
          <Tabs
            tabs={RAIL_TABS.map((t) => ({
              id: t.id,
              label: t.label,
              count: tabCounts[t.id] || 0,
            }))}
            value={railFilter}
            onChange={setRailFilter}
          />

          <div
            style={{
              display: "grid",
              gap: 12,
              gridTemplateColumns: "minmax(220px, 1fr) minmax(180px, 240px)",
            }}
          >
            <Field label="Search payments">
              {(id) => (
                <TextInput
                  id={id}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Vendor, tx hash, invoice ref, or payout ID..."
                />
              )}
            </Field>
            <Field label="Status Filter">
              {(id) => (
                <Select
                  id={id}
                  value={statusFilter}
                  onChange={setStatusFilter}
                  options={[
                    { value: "ALL", label: "All Statuses" },
                    { value: "SETTLED", label: "Settled / Executed" },
                    { value: "PROCESSING", label: "Processing / Initiated" },
                    { value: "ESCALATED", label: "Escalated / Pending" },
                    { value: "FAILED", label: "Failed / Rejected" },
                  ]}
                />
              )}
            </Field>
          </div>

          {loading ? (
            <div style={{ display: "grid", gap: 10 }}>
              <Skeleton h={44} />
              <Skeleton h={44} />
              <Skeleton h={44} />
            </div>
          ) : (
            <DataTable
              columns={columns}
              rows={filteredPayments}
              rowKey={(p) =>
                String(
                  (p as any).paymentId ||
                    (p as any).payoutId ||
                    (p as any).id ||
                    (p as any).txHash ||
                    `row-${filteredPayments.indexOf(p)}`
                )
              }
              empty={
                <EmptyState
                  title="No payments found"
                  action={
                    <Button variant="primary" onClick={() => navigate("/payables/pay")}>
                      Initiate Vendor Payment
                    </Button>
                  }
                >
                  {payments.length === 0
                    ? "No vendor disbursements have been recorded yet."
                    : "Try adjusting your rail tab, status filter, or search query."}
                </EmptyState>
              }
            />
          )}
        </div>
      </Panel>

      {/* Dedicated Circle Bank & Card Payout Settlement Tracker */}
      <Panel
        title="Circle Bank & Card Payout Settlement Tracker"
        actions={<Badge tone="info">{fiatPayouts.length} Fiat Payouts</Badge>}
      >
        {loading ? (
          <div style={{ display: "grid", gap: 10 }}>
            <Skeleton h={96} />
          </div>
        ) : fiatPayouts.length === 0 ? (
          <EmptyState title="No fiat bank or card payouts yet">
            When you disburse USDC via Rail 5 (Fedwire, ACH, SEPA, SWIFT, or Push-to-Card), Circle settlement milestones and IMAD/OMAD trace numbers appear here.
          </EmptyState>
        ) : (
          <div style={{ display: "grid", gap: 14 }}>
            {fiatPayouts.map((fp, idx) => {
              const item: any = fp;
              const stepIdx = settlementStepIndex(item.status);
              const subMethod = String(
                fp.subMethod ?? item.fiatSubMethod ?? item.paymentSubMethod ?? "FEDWIRE"
              ).toUpperCase() as T.FiatSubMethod;
              const payoutRef = item.reference ?? item.invoiceRef;
              const payoutKey = item.payoutId || item.id || `fp-${idx}`;

              return (
                <div
                  key={payoutKey}
                  style={{
                    padding: 16,
                    borderRadius: "var(--r-panel)",
                    border: "1px solid var(--rule)",
                    background: "var(--surface-elevated)",
                    display: "grid",
                    gap: 14,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "flex-start",
                      flexWrap: "wrap",
                      gap: 10,
                    }}
                  >
                    <div style={{ display: "grid", gap: 4 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <strong style={{ color: "var(--ink)", fontSize: "var(--fs-2)" }}>
                          {item.vendorName || item.vendorId || "Fiat Beneficiary"}
                        </strong>
                        <Badge tone="info" hollow>
                          {FIAT_LABEL[subMethod] || subMethod}
                        </Badge>
                        <Badge tone={paymentStatusTone(item.status)}>
                          {item.status || "INITIATED"}
                        </Badge>
                      </div>
                      <div className="bz-faint" style={{ fontSize: "0.8rem" }}>
                        Created: {item.createdAt ? new Date(item.createdAt).toLocaleString() : "—"}
                        {payoutRef ? ` · Ref: ${payoutRef}` : ""}
                      </div>
                    </div>

                    <div style={{ textAlign: "right" }}>
                      <div className="bz-fig" style={{ fontSize: "var(--fs-2)", fontWeight: 700, color: "var(--ink)" }}>
                        {formatUsdc(String(item.amountUsdc ?? "0"), { symbol: true })}
                      </div>
                      {(item.estimatedArrival || item.eta) && (
                        <div className="bz-faint" style={{ fontSize: "0.8rem" }}>
                          ETA: {item.estimatedArrival || item.eta}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Visual Settlement Progress Bar: INITIATED -> PROCESSING -> SETTLED */}
                  <div style={{ display: "grid", gap: 6 }}>
                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(3, 1fr)",
                        gap: 8,
                      }}
                    >
                      {(["INITIATED", "PROCESSING", "SETTLED"] as const).map((stage, i) => {
                        const stageNum = i + 1;
                        const done = stepIdx >= stageNum;
                        const active = stepIdx === stageNum;
                        return (
                          <div key={stage} style={{ display: "grid", gap: 4 }}>
                            <div
                              style={{
                                height: 6,
                                borderRadius: 3,
                                background: done
                                  ? stageNum === 3
                                    ? "var(--auto)"
                                    : "var(--info)"
                                  : "var(--sunken)",
                              }}
                            />
                            <span
                              style={{
                                fontSize: "0.75rem",
                                fontWeight: active ? 700 : 500,
                                color: done ? "var(--ink)" : "var(--ink-3)",
                              }}
                            >
                              {stage}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Circle Reference & IMAD/OMAD Trace */}
                  <div
                    style={{
                      display: "flex",
                      gap: 16,
                      flexWrap: "wrap",
                      alignItems: "center",
                      fontSize: "0.85rem",
                    }}
                  >
                    {(item.circlePayoutRef || item.payoutId) && (
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span className="bz-muted">Circle Ref:</span>
                        <CopyChip
                          value={item.circlePayoutRef || item.payoutId}
                          label="Circle payout reference"
                        />
                      </div>
                    )}
                    {(item.imadOmadTrace || item.trackingRef || item.traceNumber) && (
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span className="bz-muted">IMAD/OMAD Trace:</span>
                        <CopyChip
                          value={item.imadOmadTrace || item.trackingRef || item.traceNumber}
                          label="IMAD/OMAD trace"
                        />
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Panel>
    </div>
  );
}
