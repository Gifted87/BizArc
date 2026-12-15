import React from "react";
import { useTreasury } from "../context/TreasuryContext";
import { AccountFundingCard } from "./AccountFundingCard";
import { Button } from "../primitives";
import type * as T from "../types";

export function FundModal({
  account,
  onClose,
}: {
  account: T.AccountDistribution;
  onClose: () => void;
}) {
  const { refreshData } = useTreasury();

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        backgroundColor: "rgba(0, 0, 0, 0.5)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 100,
        padding: 16,
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 640,
          backgroundColor: "var(--surface)",
          border: "1px solid var(--rule-strong)",
          borderRadius: "var(--r-panel)",
          boxShadow: "0 20px 40px rgba(0, 0, 0, 0.2)",
          maxHeight: "90vh",
          overflowY: "auto",
        }}
      >
        <header
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            padding: "16px 20px",
            borderBottom: "1px solid var(--rule)",
          }}
        >
          <div>
            <h3 style={{ margin: 0, font: "600 var(--fs-2) var(--font-figure)" }}>
              Fund Account: {account.name}
            </h3>
            <span className="bz-faint" style={{ fontSize: "0.85rem" }}>
              Real Deposit Coordinates &amp; Payment Rails
            </span>
          </div>
          <button
            type="button"
            className="bz-btn"
            data-v="quiet"
            onClick={onClose}
            style={{ padding: "4px 8px" }}
          >
            ✕
          </button>
        </header>

        <div style={{ padding: 20, display: "grid", gap: 16 }}>
          <AccountFundingCard
            accountId={account.accountId}
            accountName={account.name}
            walletAddress={account.address}
            liquidUsdc={account.liquidUsdc}
            onRefreshBalance={refreshData}
          />

          <div
            style={{
              paddingTop: 14,
              borderTop: "1px solid var(--rule)",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <span className="bz-faint" style={{ fontSize: "0.8rem" }}>
              On-chain deposits to this wallet auto-reconcile on confirmation.
            </span>
            <Button variant="quiet" onClick={onClose}>
              Close
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
