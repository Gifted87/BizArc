import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { LayoutGrid, Table as TableIcon, ArrowLeftRight, Plus, ExternalLink, Settings } from "lucide-react";
import { useTreasury } from "../context/TreasuryContext";
import { AccountCard, SafeToInvestBadge } from "../domain";
import {
  Panel,
  Button,
  Badge,
  DataTable,
  CopyChip,
  EmptyState,
  Tabs,
  type Column,
} from "../primitives";
import { formatUsdc, toMicro } from "../money";
import type * as T from "../types";

export function AccountsView({
  onOpenFundModal,
  onOpenTransferModal,
  onOpenCreateAccount,
  onOpenConfigAccount,
}: {
  onOpenFundModal?: (account: T.AccountDistribution) => void;
  onOpenTransferModal?: () => void;
  onOpenCreateAccount?: () => void;
  onOpenConfigAccount?: (account: T.AccountDistribution) => void;
}) {
  const navigate = useNavigate();
  const {
    accounts,
    totalLiquid,
    totalInvested,
    totalEffective,
    safeToInvestTotal,
    hasShortfalls,
    runShortfallRebalance,
    isLoadingData,
  } = useTreasury();

  const [viewMode, setViewMode] = useState<"cards" | "table">("cards");
  const [rebalancing, setRebalancing] = useState(false);

  const inspectAccount = (accountId: string) => {
    navigate(`/accounts/${encodeURIComponent(accountId)}`);
  };

  const handleTransferClick = () => {
    if (onOpenTransferModal) {
      onOpenTransferModal();
    } else {
      navigate("/transfers");
    }
  };

  const tableColumns: Column<T.AccountDistribution>[] = [
    {
      key: "name",
      header: "Account",
      render: (acc) => (
        <div style={{ display: "grid", gap: 2 }}>
          <button
            type="button"
            className="bz-btn"
            data-v="quiet"
            style={{ padding: 0, fontWeight: 600, color: "var(--ink)", textAlign: "left", justifyContent: "flex-start" }}
            onClick={() => inspectAccount(acc.accountId)}
          >
            {acc.name}
          </button>
          <span className="bz-faint" style={{ fontSize: "0.78rem" }}>
            {acc.role.replace(/_/g, " ")} · {acc.chain || "Arc Testnet"}
          </span>
        </div>
      ),
    },
    {
      key: "address",
      header: "Wallet",
      render: (acc) => <CopyChip value={acc.address} label="wallet address" />,
    },
    {
      key: "liquid",
      header: "Liquid USDC",
      align: "r",
      render: (acc) => (
        <span className="bz-fig" style={{ color: "var(--liquid)", fontWeight: 600 }}>
          {formatUsdc(acc.liquidUsdc, { symbol: true })}
        </span>
      ),
    },
    {
      key: "invested",
      header: "Invested USYC",
      align: "r",
      render: (acc) => (
        <span className="bz-fig" style={{ color: "var(--invested)", fontWeight: 600 }}>
          {formatUsdc(acc.investedUsyc, { symbol: true })}
        </span>
      ),
    },
    {
      key: "safe",
      header: "Safe-to-Invest",
      align: "r",
      render: (acc) => (
        <span className="bz-fig">{formatUsdc(acc.safeToInvestUsdc, { symbol: true })}</span>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (acc) => {
        const status =
          acc.role === "PAYROLL"
            ? "BALANCED"
            : toMicro(acc.safeToInvestUsdc) > 0n
            ? "SAFE_TO_INVEST"
            : "BALANCED";
        return (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            {acc.isActive ? (
              <SafeToInvestBadge status={status} />
            ) : (
              <Badge tone="danger">Inactive</Badge>
            )}
            {acc.excludeFromWaterfall && <Badge tone="invested" hollow>Shielded</Badge>}
          </div>
        );
      },
    },
    {
      key: "actions",
      header: "Actions",
      align: "r",
      render: (acc) => (
        <div style={{ display: "inline-flex", gap: 6, justifyContent: "flex-end" }}>
          <Button
            variant="secondary"
            style={{ padding: "4px 10px", fontSize: "0.8rem" }}
            onClick={() => inspectAccount(acc.accountId)}
          >
            Inspect
          </Button>
          {onOpenFundModal && (
            <Button
              variant="quiet"
              style={{ padding: "4px 8px", fontSize: "0.8rem" }}
              onClick={() => onOpenFundModal(acc)}
            >
              Fund
            </Button>
          )}
          {onOpenConfigAccount && (
            <Button
              variant="quiet"
              style={{ padding: "4px 8px", fontSize: "0.8rem" }}
              onClick={() => onOpenConfigAccount(acc)}
              aria-label={`Configure ${acc.name}`}
            >
              <Settings size={14} />
            </Button>
          )}
        </div>
      ),
    },
  ];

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
            Departmental Accounts & Policy Floors
          </h2>
          <p className="bz-muted" style={{ margin: "4px 0 0", maxWidth: "75ch" }}>
            Each cost center operates on an isolated onchain account with dedicated reserve floors, spending ceilings, and USYC yield routing.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Button variant="secondary" onClick={handleTransferClick}>
            <ArrowLeftRight size={15} />
            Internal Transfer
          </Button>
          {onOpenCreateAccount && (
            <Button variant="primary" onClick={onOpenCreateAccount}>
              <Plus size={15} />
              New Operating Account
            </Button>
          )}
        </div>
      </div>

      {/* Aggregate KPI Bar */}
      {accounts.length > 0 && (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))",
            gap: 12,
          }}
        >
          <div className="bz-panel" style={{ padding: "12px 16px", display: "grid", gap: 4 }}>
            <span className="bz-faint" style={{ fontSize: "var(--fs-0)" }}>Total Effective</span>
            <strong className="bz-fig" style={{ fontSize: "var(--fs-2)" }}>
              {formatUsdc(totalEffective, { symbol: true })}
            </strong>
          </div>
          <div className="bz-panel" style={{ padding: "12px 16px", display: "grid", gap: 4 }}>
            <span className="bz-faint" style={{ fontSize: "var(--fs-0)" }}>Liquid USDC</span>
            <strong className="bz-fig" style={{ fontSize: "var(--fs-2)", color: "var(--liquid)" }}>
              {formatUsdc(totalLiquid, { symbol: true })}
            </strong>
          </div>
          <div className="bz-panel" style={{ padding: "12px 16px", display: "grid", gap: 4 }}>
            <span className="bz-faint" style={{ fontSize: "var(--fs-0)" }}>Invested USYC</span>
            <strong className="bz-fig" style={{ fontSize: "var(--fs-2)", color: "var(--invested)" }}>
              {formatUsdc(totalInvested, { symbol: true })}
            </strong>
          </div>
          <div className="bz-panel" style={{ padding: "12px 16px", display: "grid", gap: 4 }}>
            <span className="bz-faint" style={{ fontSize: "var(--fs-0)" }}>Safe-to-Invest Total</span>
            <strong className="bz-fig" style={{ fontSize: "var(--fs-2)", color: "var(--auto)" }}>
              {formatUsdc(safeToInvestTotal, { symbol: true })}
            </strong>
          </div>
        </div>
      )}

      {/* Shortfalls Alert */}
      {hasShortfalls && (
        <Panel
          title="Account Shortfalls Detected"
          tone="danger"
          actions={
            <Button
              variant="primary"
              loading={rebalancing}
              onClick={async () => {
                setRebalancing(true);
                try {
                  await runShortfallRebalance();
                } finally {
                  setRebalancing(false);
                }
              }}
            >
              Auto-Recall USYC to Cover Deficit
            </Button>
          }
        >
          <p style={{ margin: 0 }}>
            One or more operating accounts have fallen below their configured reserve floor. Sentinel can autonomously liquidate invested USYC to restore liquidity.
          </p>
        </Panel>
      )}

      {/* Empty State or Accounts List */}
      {accounts.length === 0 ? (
        <Panel>
          <EmptyState
            title={isLoadingData ? "Loading operating accounts…" : "No operating accounts yet"}
            action={
              !isLoadingData && (
                <div style={{ display: "flex", gap: 10, justifyContent: "center", flexWrap: "wrap" }}>
                  {onOpenCreateAccount && (
                    <Button variant="primary" onClick={onOpenCreateAccount}>
                      <Plus size={15} />
                      Create Operating Account
                    </Button>
                  )}
                  <Button variant="secondary" onClick={() => navigate("/onboarding")}>
                    Run Guided Onboarding
                  </Button>
                </div>
              )
            }
          >
            <span>
              Create dedicated departmental accounts (Treasury Reserve, OpEx, Payroll Escrow) with automated policy floors and USYC yield sweeps.
            </span>
          </EmptyState>
        </Panel>
      ) : (
        <>
          {/* View Toggle */}
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 12,
            }}
          >
            <Tabs<"cards" | "table">
              value={viewMode}
              onChange={setViewMode}
              tabs={[
                { id: "cards", label: "Card Grid", count: accounts.length },
                { id: "table", label: "Summary Table", count: accounts.length },
              ]}
            />
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <span className="bz-faint" style={{ fontSize: "0.82rem" }}>
                Click any account to inspect wallet, policy rules & ledger
              </span>
              {viewMode === "cards" ? (
                <LayoutGrid size={15} style={{ color: "var(--ink-3)" }} />
              ) : (
                <TableIcon size={15} style={{ color: "var(--ink-3)" }} />
              )}
            </div>
          </div>

          {viewMode === "cards" ? (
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
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 8,
                          flexWrap: "wrap",
                          paddingTop: 6,
                          borderTop: "1px solid var(--rule)",
                        }}
                      >
                        <SafeToInvestBadge status={status} />
                        <div style={{ display: "flex", gap: 6 }}>
                          {onOpenConfigAccount && (
                            <Button
                              variant="quiet"
                              style={{ padding: "4px 8px", fontSize: "0.8rem" }}
                              onClick={() => onOpenConfigAccount(acc)}
                            >
                              Policy
                            </Button>
                          )}
                          <Button
                            variant="secondary"
                            style={{ padding: "4px 10px", fontSize: "0.8rem" }}
                            onClick={() => inspectAccount(acc.accountId)}
                          >
                            Inspect Account
                            <ExternalLink size={13} />
                          </Button>
                        </div>
                      </div>
                    }
                  />
                );
              })}
            </div>
          ) : (
            <Panel title="Operating Accounts Directory">
              <DataTable
                columns={tableColumns}
                rows={accounts}
                rowKey={(a) => a.accountId}
              />
            </Panel>
          )}
        </>
      )}
    </div>
  );
}
