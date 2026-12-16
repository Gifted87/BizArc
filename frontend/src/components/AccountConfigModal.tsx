import React, { useEffect, useState } from "react";
import { useAccount, useConnect } from "wagmi";
import { injected } from "wagmi/connectors";
import { Wallet, CheckCircle2 } from "lucide-react";
import { Button, Field, UsdcInput, Select, Banner, TextInput, Switch } from "../primitives";
import { treasuryApi } from "../api/treasuryApi";
import {
  createOnboardingAccount,
  getAccountDetail,
} from "../api/treasuryPhase1Api";
import { AccountFundingCard } from "./AccountFundingCard";
import type * as T from "../types";

interface AccountConfigModalProps {
  account?: T.AccountDistribution | null;
  onClose: () => void;
  onSaved: () => void;
}

const ROLE_OPTIONS = [
  { value: "OPERATING", label: "General Operating Account" },
  { value: "TREASURY_RESERVE", label: "Treasury Reserve" },
  { value: "TAX_RESERVE", label: "Tax Reserve" },
  { value: "PAYROLL", label: "Payroll / Compensation" },
  { value: "CLIENT_ESCROW", label: "Client Escrow / Retainers" },
  { value: "OPEX_DEV", label: "Software & Infrastructure OpEx" },
  { value: "OPEX_GROWTH", label: "Growth & Marketing" },
  { value: "OPEX_LEGAL", label: "Legal & Compliance" },
  { value: "CUSTOM", label: "Custom Purpose..." },
];

const KNOWN_ROLES = new Set(ROLE_OPTIONS.map((r) => r.value));

export function AccountConfigModal({ account, onClose, onSaved }: AccountConfigModalProps) {
  const isEditing = Boolean(account);
  const { address: connectedWallet, isConnected } = useAccount();
  const { connect, isPending: connectingWallet } = useConnect();

  const initialRole = account?.role || "OPERATING";
  const isKnownInitialRole = KNOWN_ROLES.has(initialRole) && initialRole !== "CUSTOM";

  const [accountId, setAccountId] = useState(account?.accountId || "");
  const [name, setName] = useState(account?.name || "");
  const [roleSelect, setRoleSelect] = useState(isKnownInitialRole ? initialRole : "CUSTOM");
  const [customRole, setCustomRole] = useState(isKnownInitialRole ? "" : initialRole);
  const [walletAddress, setWalletAddress] = useState(account?.address || "");
  const [walletMode, setWalletMode] = useState<"CIRCLE" | "EXTERNAL">("CIRCLE");

  // Operating Account Caps & Floors (per-account)
  const [minFloorUsdc, setMinFloorUsdc] = useState("500.000000");
  const [safetyBufferRatio, setSafetyBufferRatio] = useState("1.20");
  const [perTxCapUsdc, setPerTxCapUsdc] = useState("1000.000000");
  const [dailyCapUsdc, setDailyCapUsdc] = useState("5000.000000");
  const [weeklyCapUsdc, setWeeklyCapUsdc] = useState("25000.000000");
  const [monthlyCapUsdc, setMonthlyCapUsdc] = useState("100000.000000");
  const [allowYieldSweep, setAllowYieldSweep] = useState(
    !Boolean(account?.excludeFromWaterfall)
  );
  const [maxSweepLimit, setMaxSweepLimit] = useState(
    account?.excludeFromWaterfall ? "0.000000" : "5000.000000"
  );
  const [excludeFromWaterfall, setExcludeFromWaterfall] = useState(
    Boolean(account?.excludeFromWaterfall)
  );

  const [loadingDetail, setLoadingDetail] = useState(isEditing);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const [createdAccount, setCreatedAccount] = useState<{
    accountId: string;
    name: string;
    walletAddress: string;
    fundingOptions?: any;
  } | null>(null);

  // When editing an existing account, hydrate exact persisted caps/floors from backend
  useEffect(() => {
    if (!isEditing || !account?.accountId) return;
    let cancelled = false;
    setLoadingDetail(true);
    getAccountDetail(account.accountId)
      .then((res) => {
        if (cancelled) return;
        const raw = (res.data as any)?.account ?? (res as any)?.account ?? res.data;
        if (res.success && raw) {
          const policy = raw.policy || raw;
          if (raw.name) setName(String(raw.name));
          if (raw.address) setWalletAddress(String(raw.address));
          if (policy.minOperatingFloorUsdc !== undefined) {
            setMinFloorUsdc(Number(policy.minOperatingFloorUsdc).toFixed(6));
          }
          if (policy.safetyBufferRatio !== undefined) {
            setSafetyBufferRatio(String(policy.safetyBufferRatio));
          }
          if (policy.perTxCapUsdc !== undefined) {
            setPerTxCapUsdc(Number(policy.perTxCapUsdc).toFixed(6));
          }
          if (policy.dailyCapUsdc !== undefined) {
            setDailyCapUsdc(Number(policy.dailyCapUsdc).toFixed(6));
          }
          if (policy.weeklyCapUsdc !== undefined) {
            setWeeklyCapUsdc(Number(policy.weeklyCapUsdc).toFixed(6));
          }
          if (policy.monthlyCapUsdc !== undefined) {
            setMonthlyCapUsdc(Number(policy.monthlyCapUsdc).toFixed(6));
          }
          const sweepVal = Number(policy.maxAutonomousSweepUsdc ?? 0);
          setMaxSweepLimit(sweepVal.toFixed(6));
          setAllowYieldSweep(sweepVal > 0);
          setExcludeFromWaterfall(Boolean(policy.excludeFromWaterfall));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isEditing, account?.accountId]);

  const handleSubmit = async () => {
    setBusy(true);
    setErr(undefined);

    try {
      if (!name.trim()) {
        throw new Error("Display Name is required.");
      }
      const resolvedRole =
        roleSelect === "CUSTOM"
          ? customRole.trim().toUpperCase().replace(/\s+/g, "_")
          : roleSelect;
      if (!resolvedRole) {
        throw new Error("Specify an account purpose/role.");
      }

      const trimmedAddr = walletAddress.trim();
      if (!isEditing && trimmedAddr && !/^0x[a-fA-F0-9]{40}$/.test(trimmedAddr)) {
        throw new Error("Wallet address must be a valid 42-character 0x EVM address.");
      }

      const floor = parseFloat(minFloorUsdc);
      const buffer = parseFloat(safetyBufferRatio);
      const perTx = parseFloat(perTxCapUsdc);
      const daily = parseFloat(dailyCapUsdc);
      const weekly = parseFloat(weeklyCapUsdc);
      const monthly = parseFloat(monthlyCapUsdc);
      const maxSweep = allowYieldSweep ? Math.max(0, parseFloat(maxSweepLimit) || 0) : 0;

      if (Number.isNaN(floor) || floor < 0) {
        throw new Error("Minimum floor must be non-negative.");
      }
      if (Number.isNaN(buffer) || buffer < 1.0) {
        throw new Error("Safety buffer ratio must be at least 1.0x.");
      }

      if (isEditing && account) {
        const res = await treasuryApi.updateAccount(account.accountId, {
          name: name.trim(),
          minOperatingFloorUsdc: floor,
          safetyBufferRatio: buffer,
          perTxCapUsdc: Number.isFinite(perTx) ? perTx : 1000,
          dailyCapUsdc: Number.isFinite(daily) ? daily : 5000,
          weeklyCapUsdc: Number.isFinite(weekly) ? weekly : 25000,
          monthlyCapUsdc: Number.isFinite(monthly) ? monthly : 100000,
          allowYieldSweep,
          maxAutonomousSweepUsdc: maxSweep,
          maxAutonomousSweepLimit: maxSweep,
          excludeFromWaterfall,
        });
        if (!res.success) throw new Error(res.error || "Update failed");
        onSaved();
        onClose();
        return;
      }

      const generatedId =
        accountId.trim() ||
        `acc_${name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 28)}_${Math.random().toString(36).slice(2, 6)}`;

      const res = await createOnboardingAccount({
        accountId: generatedId,
        name: name.trim(),
        role: resolvedRole,
        walletMode,
        ...(walletMode === "EXTERNAL" && trimmedAddr ? { walletAddress: trimmedAddr } : {}),
        minOperatingFloorUsdc: floor,
        safetyBufferRatio: buffer,
        perTxCapUsdc: Number.isFinite(perTx) ? perTx : 1000,
        dailyCapUsdc: Number.isFinite(daily) ? daily : 5000,
        weeklyCapUsdc: Number.isFinite(weekly) ? weekly : 25000,
        monthlyCapUsdc: Number.isFinite(monthly) ? monthly : 100000,
        allowYieldSweep,
        maxAutonomousSweepUsdc: maxSweep,
        excludeFromWaterfall,
      });

      if (!res.success) {
        throw new Error(res.message || res.error || "Account creation failed.");
      }

      const acc = (res.data as any)?.account ?? (res as any).account;
      const funding = (res.data as any)?.fundingOptions ?? (res as any).fundingOptions;
      onSaved();
      setCreatedAccount({
        accountId: acc?.accountId || generatedId,
        name: acc?.name || name.trim(),
        walletAddress: acc?.walletAddress || trimmedAddr,
        fundingOptions: funding,
      });
    } catch (e: any) {
      setErr(e.message || "Failed to save account");
    } finally {
      setBusy(false);
    }
  };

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
          maxWidth: 660,
          backgroundColor: "var(--surface)",
          border: "1px solid var(--rule-strong)",
          borderRadius: "var(--r-panel)",
          boxShadow: "0 20px 40px rgba(0, 0, 0, 0.2)",
          maxHeight: "90vh",
          display: "flex",
          flexDirection: "column",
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
            <h2 style={{ margin: 0, fontSize: "1.1rem", fontFamily: "var(--font-serif)" }}>
              {createdAccount
                ? `Account Ready - ${createdAccount.name}`
                : isEditing
                ? `Configure ${account?.name}`
                : "Open Operating Account & Set Caps"}
            </h2>
            <p style={{ margin: 0, fontSize: "0.8rem", color: "var(--muted)" }}>
              {createdAccount
                ? "Fund this account directly using its Arc L1 deposit address or banking rails"
                : "Configure Operating Account Caps & Floors for this specific account"}
            </p>
          </div>
          <button
            onClick={onClose}
            style={{
              background: "none",
              border: "none",
              cursor: "pointer",
              fontSize: "1.2rem",
              color: "var(--muted)",
            }}
          >
            X
          </button>
        </header>

        {createdAccount ? (
          <div style={{ padding: 20, overflowY: "auto", flex: 1, display: "grid", gap: 16 }}>
            <Banner tone="auto" title="Account Provisioned & Active">
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <CheckCircle2 size={16} />
                <span>
                  <strong>{createdAccount.name}</strong> has been created with its operating rules and is ready for initial funding.
                </span>
              </div>
            </Banner>

            <AccountFundingCard
              accountId={createdAccount.accountId}
              accountName={createdAccount.name}
              walletAddress={createdAccount.walletAddress}
              liquidUsdc="0.000000"
              initialFundingOptions={createdAccount.fundingOptions}
              onRefreshBalance={onSaved}
            />

            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <Button variant="primary" onClick={onClose}>
                Done
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div style={{ padding: 20, overflowY: "auto", flex: 1, display: "grid", gap: 14 }}>
              {err && (
                <Banner tone="danger" title="Validation Error">
                  {err}
                </Banner>
              )}

              {loadingDetail && (
                <Banner tone="info" title="Loading Account Rules">
                  Fetching persisted limits and floors for this account...
                </Banner>
              )}

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
                <Field label="Account Name">
                  {(id) => (
                    <TextInput
                      id={id}
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="e.g. Primary Operating Account"
                    />
                  )}
                </Field>

                <Field label="Account Purpose / Role">
                  {(id) => (
                    <Select
                      id={id}
                      value={roleSelect}
                      onChange={setRoleSelect}
                      options={ROLE_OPTIONS}
                      disabled={isEditing}
                    />
                  )}
                </Field>
              </div>

              {roleSelect === "CUSTOM" && !isEditing && (
                <Field label="Custom Purpose Label" hint="e.g. CLIENT_RETAINERS, TAX_SAVINGS, SOLE_PROP_OPS">
                  {(id) => (
                    <TextInput
                      id={id}
                      type="text"
                      value={customRole}
                      onChange={(e) => setCustomRole(e.target.value)}
                      placeholder="e.g. SOLE_PROP_OPS"
                    />
                  )}
                </Field>
              )}

              {!isEditing && (
                <div
                  style={{
                    padding: 12,
                    borderRadius: 6,
                    border: "1px solid var(--rule)",
                    backgroundColor: "var(--sunken)",
                    display: "grid",
                    gap: 10,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                    <strong style={{ fontSize: "0.86rem", display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <Wallet size={14} /> Circle Managed Arc L1 Wallet
                    </strong>
                    {false && isConnected && connectedWallet ? (
                      <Button
                        variant="quiet"
                        type="button"
                        onClick={() => { setWalletMode("EXTERNAL"); setWalletAddress(connectedWallet); }}
                      >
                        Use Connected ({connectedWallet.slice(0, 6)}...{connectedWallet.slice(-4)})
                      </Button>
                    ) : (
                      <Button
                        variant="secondary"
                        type="button"
                        loading={connectingWallet}
                        onClick={() => { setWalletMode("EXTERNAL"); connect({ connector: injected() }); }}
                      >
                        Connect Wallet
                      </Button>
                    )}
                  </div>
                  <div style={{ fontSize: "0.82rem", color: "var(--muted)" }}>BizArc automatically provisions this account wallet through Circle.</div>
                  <details>
                    <summary style={{ cursor: "pointer", fontSize: "0.82rem" }}>Advanced: connect an external wallet</summary>
                    <Button variant="secondary" type="button" loading={connectingWallet} onClick={() => {
                      setWalletMode("EXTERNAL");
                      if (isConnected && connectedWallet) setWalletAddress(connectedWallet);
                      else connect({ connector: injected() });
                    }}>
                      {isConnected && connectedWallet ? "Use Connected Wallet" : "Connect External Wallet"}
                    </Button>
                  <Field
                    label="External Arc wallet address (advanced)"
                    hint="External wallets are not managed by Circle."
                  >
                    {(id) => (
                      <TextInput
                        id={id}
                        value={walletAddress}
                        onChange={(e) => { setWalletMode("EXTERNAL"); setWalletAddress(e.target.value); }}
                        placeholder="0x..."
                        className="bz-hash"
                      />
                    )}
                  </Field>
                  </details>
                  {isEditing ? null : (
                    <Field label="Account ID (optional slug)" hint="Leave blank to auto-generate">
                      {(id) => (
                        <TextInput
                          id={id}
                          type="text"
                          value={accountId}
                          onChange={(e) => setAccountId(e.target.value.toLowerCase().replace(/\s+/g, "_"))}
                          placeholder="Auto-generated if blank"
                        />
                      )}
                    </Field>
                  )}
                </div>
              )}

              <div
                style={{
                  padding: 14,
                  borderRadius: 6,
                  border: "1px solid var(--rule)",
                  backgroundColor: "var(--sunken)",
                  display: "grid",
                  gap: 12,
                }}
              >
                <strong style={{ fontSize: "0.9rem" }}>Operating Account Caps &amp; Floors</strong>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                  <Field label="Minimum Operating Cash Floor (USDC)">
                    {(id, d) => (
                      <UsdcInput
                        id={id}
                        value={minFloorUsdc}
                        onChange={setMinFloorUsdc}
                        describedBy={d}
                      />
                    )}
                  </Field>

                  <Field label="Safety Buffer Multiplier" hint="e.g. 1.20 keeps 20% buffer above scheduled bills">
                    {(id) => (
                      <TextInput
                        id={id}
                        type="number"
                        step="0.05"
                        min="1.0"
                        max="5.0"
                        value={safetyBufferRatio}
                        onChange={(e) => setSafetyBufferRatio(e.target.value)}
                      />
                    )}
                  </Field>

                  <Field label="Per-Transaction Approval Threshold (USDC)">
                    {(id, d) => (
                      <UsdcInput
                        id={id}
                        value={perTxCapUsdc}
                        onChange={setPerTxCapUsdc}
                        describedBy={d}
                      />
                    )}
                  </Field>

                  <Field label="Daily Spend Ceiling (USDC)">
                    {(id, d) => (
                      <UsdcInput
                        id={id}
                        value={dailyCapUsdc}
                        onChange={setDailyCapUsdc}
                        describedBy={d}
                      />
                    )}
                  </Field>

                  <Field label="Weekly Spend Ceiling (USDC)">
                    {(id, d) => (
                      <UsdcInput
                        id={id}
                        value={weeklyCapUsdc}
                        onChange={setWeeklyCapUsdc}
                        describedBy={d}
                      />
                    )}
                  </Field>

                  <Field label="Monthly Spend Ceiling (USDC)">
                    {(id, d) => (
                      <UsdcInput
                        id={id}
                        value={monthlyCapUsdc}
                        onChange={setMonthlyCapUsdc}
                        describedBy={d}
                      />
                    )}
                  </Field>
                </div>

                <Switch
                  checked={excludeFromWaterfall}
                  onChange={setExcludeFromWaterfall}
                  label="Ring-fence account: exclude from cross-account shortfall draws"
                />

                <Switch
                  checked={allowYieldSweep}
                  onChange={(v) => {
                    setAllowYieldSweep(v);
                    if (!v) setMaxSweepLimit("0.000000");
                    else if (parseFloat(maxSweepLimit) <= 0) setMaxSweepLimit("5000.000000");
                  }}
                  label="Allow automated surplus sweeps from this account to USYC yield"
                />

                {allowYieldSweep && (
                  <Field label="Max Autonomous Single-Sweep Batch (USDC)">
                    {(id, d) => (
                      <UsdcInput
                        id={id}
                        value={maxSweepLimit}
                        onChange={setMaxSweepLimit}
                        describedBy={d}
                      />
                    )}
                  </Field>
                )}
              </div>
            </div>

            <footer
              style={{
                display: "flex",
                justifyContent: "flex-end",
                gap: 12,
                padding: "16px 20px",
                borderTop: "1px solid var(--rule)",
                backgroundColor: "var(--surface-muted)",
              }}
            >
              <Button variant="quiet" onClick={onClose} disabled={busy}>
                Cancel
              </Button>
              <Button variant="primary" onClick={handleSubmit} loading={busy}>
                {isEditing ? "Save Configuration" : "Create Account & View Funding Methods"}
              </Button>
            </footer>
          </>
        )}
      </div>
    </div>
  );
}
