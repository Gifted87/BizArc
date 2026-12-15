import React, { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTreasury } from "../context/TreasuryContext";
import { useAuth } from "../context/AuthContext";
import {
  LiabilityStatusBadge,
  RailBadge,
  RAIL_LABEL,
} from "../domain";
import {
  Panel,
  Button,
  TextInput,
  Select,
  Banner,
  EmptyState,
  Badge,
  DataTable,
  type Column,
} from "../primitives";
import { formatUsdc, sumUsdc } from "../money";
import type * as T from "../types";

function formatVendorLabel(vendorId: string): string {
  return vendorId
    .replace(/^vendor_/i, "")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function LiabilitiesView({
  onOpenLiability,
  onOpenAddBill,
  onOpenDispute,
}: {
  onOpenLiability?: (liability: T.Liability) => void;
  onOpenAddBill?: () => void;
  onOpenDispute?: (liability?: T.Liability) => void;
}) {
  const navigate = useNavigate();
  const { liabilities, accounts, isLoadingData } = useTreasury();
  const auth = useAuth();

  const [searchQuery, setSearchQuery] = useState("");
  const [filterStatus, setFilterStatus] = useState<string>("ALL");
  const [filterVendor, setFilterVendor] = useState<string>("ALL");
  const [filterRail, setFilterRail] = useState<string>("ALL");

  const accountNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of accounts) {
      map.set(a.accountId, a.name);
    }
    return map;
  }, [accounts]);

  const vendorOptions = useMemo(() => {
    const unique = Array.from(new Set(liabilities.map((l) => l.vendorId))).sort();
    return [
      { value: "ALL", label: "All Vendors" },
      ...unique.map((v) => ({ value: v, label: formatVendorLabel(v) })),
    ];
  }, [liabilities]);

  const filteredBills = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return liabilities.filter((l) => {
      if (filterStatus !== "ALL" && l.status !== filterStatus) return false;
      if (filterVendor !== "ALL" && l.vendorId !== filterVendor) return false;
      if (filterRail !== "ALL" && (l.rail || "") !== filterRail) return false;
      if (q) {
        const hay = `${l.title} ${l.vendorId} ${l.category} ${l.liabilityId}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [liabilities, searchQuery, filterStatus, filterVendor, filterRail]);

  const kpis = useMemo(() => {
    const now = Date.now();
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;

    const active = liabilities.filter(
      (l) => l.status !== "CANCELLED" && l.status !== "SETTLED"
    );
    const dueIn7d = active.filter((l) => {
      const dueMs = new Date(l.dueDate).getTime();
      return Number.isFinite(dueMs) && dueMs - now <= sevenDaysMs;
    });
    const awaitingApproval = liabilities.filter(
      (l) => l.status === "AWAITING_APPROVAL"
    );
    const frozenOrDisputed = liabilities.filter(
      (l) => l.status === "FROZEN" || l.status === "UNMATCHED_DISPUTED"
    );
    const overdue = active.filter((l) => {
      const dueMs = new Date(l.dueDate).getTime();
      return Boolean(l.isOverdue) || (Number.isFinite(dueMs) && dueMs < now);
    });

    return {
      monthlyCommittedUsdc: sumUsdc(active.map((l) => l.amountUsdc)),
      activeCount: active.length,
      dueIn7dUsdc: sumUsdc(dueIn7d.map((l) => l.amountUsdc)),
      dueIn7dCount: dueIn7d.length,
      awaitingApprovalUsdc: sumUsdc(awaitingApproval.map((l) => l.amountUsdc)),
      awaitingApprovalCount: awaitingApproval.length,
      frozenDisputedUsdc: sumUsdc(frozenOrDisputed.map((l) => l.amountUsdc)),
      frozenDisputedCount: frozenOrDisputed.length,
      overdueCount: overdue.length,
    };
  }, [liabilities]);

  const handleOpenBill = (bill: T.Liability) => {
    onOpenLiability?.(bill);
    navigate(`/bills/${encodeURIComponent(bill.liabilityId)}`);
  };

  const hasActiveFilters =
    searchQuery.trim() !== "" ||
    filterStatus !== "ALL" ||
    filterVendor !== "ALL" ||
    filterRail !== "ALL";

  const columns: Column<T.Liability>[] = [
    {
      key: "bill",
      header: "Bill & Vendor",
      render: (l) => (
        <div style={{ display: "grid", gap: 2 }}>
          <button
            type="button"
            className="bz-btn"
            data-v="quiet"
            style={{
              padding: 0,
              fontWeight: 600,
              color: "var(--ink)",
              textAlign: "left",
              justifyContent: "flex-start",
            }}
            onClick={() => handleOpenBill(l)}
          >
            {l.title}
          </button>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", fontSize: "0.8rem" }}>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                navigate(`/vendors/${encodeURIComponent(l.vendorId)}`);
              }}
              style={{
                background: "none",
                border: 0,
                padding: 0,
                color: "var(--info)",
                cursor: "pointer",
                font: "inherit",
                textDecoration: "underline",
              }}
            >
              {formatVendorLabel(l.vendorId)}
            </button>
            <span className="bz-faint">· {l.category}</span>
            {accountNameById.get(l.accountId) && (
              <span className="bz-faint">· {accountNameById.get(l.accountId)}</span>
            )}
          </div>
        </div>
      ),
    },
    {
      key: "due",
      header: "Due Date",
      render: (l) => {
        const dueMs = new Date(l.dueDate).getTime();
        const overdue =
          l.status !== "SETTLED" &&
          l.status !== "CANCELLED" &&
          (Boolean(l.isOverdue) || (Number.isFinite(dueMs) && dueMs < Date.now()));
        return (
          <div style={{ display: "grid", gap: 2 }}>
            <span
              style={{
                color: overdue ? "var(--danger)" : "var(--ink)",
                fontWeight: overdue ? 600 : 400,
              }}
            >
              {Number.isFinite(dueMs)
                ? new Date(l.dueDate).toLocaleDateString(undefined, {
                    month: "short",
                    day: "numeric",
                    year: "numeric",
                  })
                : l.dueDate}
            </span>
            {overdue && (
              <span style={{ fontSize: "0.75rem", color: "var(--danger)", fontWeight: 600 }}>
                Overdue
              </span>
            )}
          </div>
        );
      },
    },
    {
      key: "rail",
      header: "Payment Rail",
      render: (l) =>
        l.rail ? (
          <RailBadge rail={l.rail} />
        ) : (
          <span className="bz-faint">Not assigned</span>
        ),
    },
    {
      key: "status",
      header: "Status",
      render: (l) => <LiabilityStatusBadge status={l.status} />,
    },
    {
      key: "amount",
      header: "Amount (USDC)",
      align: "r",
      render: (l) => (
        <span className="bz-fig" style={{ fontWeight: 600 }}>
          {formatUsdc(l.amountUsdc, { symbol: true })}
        </span>
      ),
    },
    {
      key: "actions",
      header: "",
      align: "r",
      render: (l) => (
        <Button variant="quiet" onClick={() => handleOpenBill(l)}>
          Inspect →
        </Button>
      ),
    },
  ];

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {/* Header & Quick Actions */}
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
            Bills Matrix & Accounts Payable
          </h2>
          <p className="bz-muted" style={{ margin: "4px 0 0", maxWidth: "74ch" }}>
            Scheduled liabilities, recurring subscriptions, and commercial invoices continuously monitored by the Liability Radar Agent (#102).
          </p>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <Button variant="secondary" onClick={() => navigate("/payables/radar")}>
            48h Pre-Flight Radar
          </Button>
          <Button variant="secondary" onClick={() => navigate("/payables/intake")}>
            Invoice Intake
          </Button>
          <Button variant="secondary" onClick={() => navigate("/payables/pay")}>
            Pay Vendor
          </Button>
          {onOpenDispute && (
            <Button variant="quiet" onClick={() => onOpenDispute()}>
              File Dispute
            </Button>
          )}
          <Button
            variant="primary"
            onClick={() => {
              if (onOpenAddBill) {
                onOpenAddBill();
              } else {
                navigate("/payables/intake");
              }
            }}
          >
            + Add New Bill
          </Button>
        </div>
      </div>

      {/* KPI Summary Row */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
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
            Monthly Committed
          </span>
          <span className="bz-fig" style={{ fontSize: "var(--fs-3)", fontWeight: 600, color: "var(--ink)" }}>
            {formatUsdc(kpis.monthlyCommittedUsdc, { symbol: true })}
          </span>
          <span className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
            {kpis.activeCount} active bill{kpis.activeCount === 1 ? "" : "s"}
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
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
            <span className="bz-faint" style={{ fontSize: "var(--fs-0)", fontWeight: 600 }}>
              Due in 7 Days
            </span>
            {kpis.dueIn7dCount > 0 && <Badge tone="info">{kpis.dueIn7dCount}</Badge>}
          </div>
          <span className="bz-fig" style={{ fontSize: "var(--fs-3)", fontWeight: 600, color: "var(--liquid)" }}>
            {formatUsdc(kpis.dueIn7dUsdc, { symbol: true })}
          </span>
          <span className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
            Check 48h Radar for USYC recalls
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
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
            <span className="bz-faint" style={{ fontSize: "var(--fs-0)", fontWeight: 600 }}>
              Awaiting Approval
            </span>
            {kpis.awaitingApprovalCount > 0 && (
              <Badge tone="gate">{kpis.awaitingApprovalCount} SPRS</Badge>
            )}
          </div>
          <span className="bz-fig" style={{ fontSize: "var(--fs-3)", fontWeight: 600, color: "var(--gate)" }}>
            {formatUsdc(kpis.awaitingApprovalUsdc, { symbol: true })}
          </span>
          <span className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
            Human gate signature required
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
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
            <span className="bz-faint" style={{ fontSize: "var(--fs-0)", fontWeight: 600 }}>
              Frozen / Disputed
            </span>
            {kpis.frozenDisputedCount > 0 && (
              <Badge tone="danger">{kpis.frozenDisputedCount} Halted</Badge>
            )}
          </div>
          <span className="bz-fig" style={{ fontSize: "var(--fs-3)", fontWeight: 600, color: "var(--danger)" }}>
            {formatUsdc(kpis.frozenDisputedUsdc, { symbol: true })}
          </span>
          <span className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
            Automated disbursal paused
          </span>
        </div>
      </div>

      {/* Overdue / Frozen Alert Banner */}
      {kpis.overdueCount > 0 && (
        <Banner
          tone="danger"
          title={`${kpis.overdueCount} Overdue Liabilit${kpis.overdueCount === 1 ? "y" : "ies"} Requiring Attention`}
        >
          Inspect overdue bills below or open the 48h Pre-Flight Radar to verify cash readiness and Rule 3 payee clearance.
        </Banner>
      )}

      {/* Filter Bar */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "minmax(220px, 2fr) repeat(3, minmax(160px, 1fr)) auto",
          gap: 10,
          alignItems: "center",
          padding: 12,
          backgroundColor: "var(--surface)",
          border: "1px solid var(--rule)",
          borderRadius: "var(--r-panel)",
        }}
      >
        <TextInput
          placeholder="Search bill title, vendor, category, or ID…"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />

        <Select
          value={filterStatus}
          onChange={setFilterStatus}
          options={[
            { value: "ALL", label: "All Statuses" },
            { value: "SCHEDULED", label: "Scheduled" },
            { value: "AWAITING_APPROVAL", label: "Awaiting Approval" },
            { value: "FROZEN", label: "Frozen" },
            { value: "DISBURSED", label: "Disbursed" },
            { value: "SETTLED", label: "Settled" },
            { value: "UNMATCHED_DISPUTED", label: "Unmatched / Disputed" },
            { value: "CANCELLED", label: "Cancelled" },
          ]}
        />

        <Select
          value={filterVendor}
          onChange={setFilterVendor}
          options={vendorOptions}
        />

        <Select
          value={filterRail}
          onChange={setFilterRail}
          options={[
            { value: "ALL", label: "All Payment Rails" },
            ...(Object.keys(RAIL_LABEL) as T.PaymentRail[]).map((r) => ({
              value: r,
              label: RAIL_LABEL[r],
            })),
          ]}
        />

        {hasActiveFilters ? (
          <Button
            variant="quiet"
            onClick={() => {
              setSearchQuery("");
              setFilterStatus("ALL");
              setFilterVendor("ALL");
              setFilterRail("ALL");
            }}
          >
            Reset
          </Button>
        ) : (
          <span className="bz-faint" style={{ fontSize: "var(--fs-0)", padding: "0 4px" }}>
            {filteredBills.length} shown
          </span>
        )}
      </div>

      {/* Bills Matrix Table */}
      <Panel
        title="Liabilities Ledger"
        actions={
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <Badge tone="neutral" hollow>
              {filteredBills.length} of {liabilities.length}
            </Badge>
            {!auth.demoMode && isLoadingData && (
              <Badge tone="info">Syncing…</Badge>
            )}
          </div>
        }
      >
        <DataTable
          columns={columns}
          rows={filteredBills}
          rowKey={(l) => l.liabilityId}
          empty={
            <EmptyState
              title={
                liabilities.length === 0
                  ? "No bills scheduled yet"
                  : "No bills match your filters"
              }
              action={
                liabilities.length === 0 ? (
                  <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
                    <Button onClick={() => navigate("/payables/intake")}>
                      Submit First Invoice
                    </Button>
                    <Button variant="secondary" onClick={() => navigate("/payables/pay")}>
                      One-Off Vendor Payment
                    </Button>
                  </div>
                ) : (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setSearchQuery("");
                      setFilterStatus("ALL");
                      setFilterVendor("ALL");
                      setFilterRail("ALL");
                    }}
                  >
                    Clear Filters
                  </Button>
                )
              }
            >
              <p className="bz-muted" style={{ margin: "4px 0 0" }}>
                {liabilities.length === 0
                  ? "Ingest an invoice or trigger AI discovery to populate your company's bills matrix."
                  : "Try widening your search query or clearing status, vendor, or rail filters."}
              </p>
            </EmptyState>
          }
        />
      </Panel>
    </div>
  );
}
