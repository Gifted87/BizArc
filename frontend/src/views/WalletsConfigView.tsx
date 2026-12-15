import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  KeyRound,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
  Wallet,
} from "lucide-react";
import {
  getWalletsConfig,
  updateWalletsConfig,
  type AccountWalletMappingDto,
  type SigningMode,
  type WalletsConfigDto,
} from "../api/opsPhase5Api";
import { useAuth } from "../context/AuthContext";
import { useTreasury } from "../context/TreasuryContext";
import {
  Badge,
  Banner,
  Button,
  CopyChip,
  DataTable,
  EmptyState,
  Field,
  Panel,
  Skeleton,
  TextInput,
  type Column,
  type Tone,
} from "../primitives";

const WALLETS_ADMIN_ROLES = new Set(["OWNER", "ADMIN", "MASTER_ADMIN"]);
const EVM_ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;

const SIGNING_MODES: Array<{
  value: SigningMode;
  title: string;
  badge: string;
  description: string;
}> = [
  {
    value: "CIRCLE_MANAGED",
    title: "Circle Managed Wallets",
    badge: "MPC Custody",
    description:
      "Uses Circle Programmable Wallets API and per-account Circle Wallet IDs for policy-gated autonomous settlement.",
  },
  {
    value: "SERVER_WALLET",
    title: "Server Execution Wallet",
    badge: "Backend Signer",
    description:
      "Uses the tenant-scoped server execution wallet on Arc L1 for automated disbursals and USYC yield sweeps.",
  },
  {
    value: "BROWSER_WALLET",
    title: "Browser Wallet (Interactive)",
    badge: "EIP-1193",
    description:
      "Defers transaction signing to an authorized operator browser wallet (MetaMask / WalletConnect) during interactive sessions.",
  },
];

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function WalletsConfigView() {
  const auth = useAuth();
  const { currentUser } = useTreasury();

  const authRole = (auth.role || "").trim().toUpperCase();
  const memberRole = (currentUser?.role || "").trim().toUpperCase();
  const effectiveRole = auth.demoMode ? memberRole || authRole : authRole || memberRole;
  const canEditWallets = WALLETS_ADMIN_ROLES.has(effectiveRole);

  const [config, setConfig] = useState<WalletsConfigDto | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: Tone;
    title: string;
    detail: string;
  } | null>(null);

  // Editable form state
  const [signingMode, setSigningMode] = useState<SigningMode>("SERVER_WALLET");
  const [approvedSigners, setApprovedSigners] = useState<string[]>([]);
  const [accountMappings, setAccountMappings] = useState<AccountWalletMappingDto[]>([]);

  // New signer input state
  const [newSignerInput, setNewSignerInput] = useState<string>("");
  const [signerInputError, setSignerInputError] = useState<string | undefined>(undefined);

  const hydrateDraftFromConfig = useCallback((cfg: WalletsConfigDto) => {
    setSigningMode(cfg.signingMode);
    setApprovedSigners(Array.isArray(cfg.approvedSigners) ? [...cfg.approvedSigners] : []);
    setAccountMappings(
      Array.isArray(cfg.accountMappings)
        ? cfg.accountMappings.map((m) => ({ ...m }))
        : []
    );
    setNewSignerInput("");
    setSignerInputError(undefined);
  }, []);

  const fetchConfig = useCallback(
    async (isInitial = false) => {
      if (isInitial) {
        setLoading(true);
      } else {
        setRefreshing(true);
      }
      setError(null);

      const res = await getWalletsConfig();
      const cfg = res.data?.config ?? (res as unknown as { config?: WalletsConfigDto }).config;

      if (res.success && cfg) {
        setConfig(cfg);
        hydrateDraftFromConfig(cfg);
      } else {
        setError(res.error || "Failed to load wallets & execution configuration.");
      }

      setLoading(false);
      setRefreshing(false);
    },
    [hydrateDraftFromConfig]
  );

  useEffect(() => {
    void fetchConfig(true);
  }, [fetchConfig]);

  const isDirty = useMemo(() => {
    if (!config) return false;
    if (signingMode !== config.signingMode) return true;
    const origSigners = config.approvedSigners ?? [];
    if (approvedSigners.length !== origSigners.length) return true;
    for (let i = 0; i < approvedSigners.length; i += 1) {
      if (approvedSigners[i] !== origSigners[i]) return true;
    }
    const origMappings = config.accountMappings ?? [];
    if (accountMappings.length !== origMappings.length) return true;
    for (let i = 0; i < accountMappings.length; i += 1) {
      if ((accountMappings[i].circleWalletId || "") !== (origMappings[i].circleWalletId || "")) {
        return true;
      }
    }
    return false;
  }, [config, signingMode, approvedSigners, accountMappings]);

  const handleAddSigner = () => {
    if (!canEditWallets) return;
    const trimmed = newSignerInput.trim();
    if (!EVM_ADDRESS_RE.test(trimmed)) {
      setSignerInputError("Enter a valid 42-character EVM address (0x followed by 40 hex characters).");
      return;
    }
    const exists = approvedSigners.some((addr) => addr.toLowerCase() === trimmed.toLowerCase());
    if (exists) {
      setSignerInputError("This signer address is already in the approved allowlist.");
      return;
    }

    setSignerInputError(undefined);
    setApprovedSigners((prev) => [...prev, trimmed]);
    setNewSignerInput("");
  };

  const handleRemoveSigner = (addressToRemove: string) => {
    if (!canEditWallets) return;
    setApprovedSigners((prev) =>
      prev.filter((addr) => addr.toLowerCase() !== addressToRemove.toLowerCase())
    );
  };

  const handleCircleWalletIdChange = (accountId: string, nextValue: string) => {
    if (!canEditWallets) return;
    setAccountMappings((prev) =>
      prev.map((m) =>
        m.accountId === accountId
          ? {
              ...m,
              circleWalletId: nextValue,
            }
          : m
      )
    );
  };

  const handleSave = async () => {
    if (!canEditWallets || !config) return;
    setFeedback(null);

    // Validate all signers before saving
    const invalidSigner = approvedSigners.find((addr) => !EVM_ADDRESS_RE.test(addr.trim()));
    if (invalidSigner) {
      setFeedback({
        tone: "danger",
        title: "Invalid Signer Address",
        detail: `Approved signer "${invalidSigner}" is not a valid 0x EVM address.`,
      });
      return;
    }

    setSaving(true);
    const res = await updateWalletsConfig({
      signingMode,
      approvedSigners: approvedSigners.map((s) => s.trim()),
      accountMappings: accountMappings.map((m) => ({
        accountId: m.accountId,
        circleWalletId: m.circleWalletId && m.circleWalletId.trim() !== "" ? m.circleWalletId.trim() : null,
      })),
    });
    setSaving(false);

    const updatedCfg = res.data?.config ?? (res as unknown as { config?: WalletsConfigDto }).config;
    if (res.success && updatedCfg) {
      setConfig(updatedCfg);
      hydrateDraftFromConfig(updatedCfg);
      setFeedback({
        tone: "auto",
        title: "Wallets Configuration Saved",
        detail: `Execution signing mode set to ${updatedCfg.signingMode} with ${updatedCfg.approvedSigners.length} approved signer(s).`,
      });
    } else {
      setFeedback({
        tone: "danger",
        title: "Failed to Save Configuration",
        detail: res.error || "Server rejected wallets configuration update.",
      });
    }
  };

  const mappingColumns: Column<AccountWalletMappingDto>[] = [
    {
      key: "accountId",
      header: "Account ID",
      render: (row) => <CopyChip value={row.accountId} label="account ID" />,
    },
    {
      key: "accountName",
      header: "Account Name",
      render: (row) => <strong style={{ color: "var(--ink)" }}>{row.accountName}</strong>,
    },
    {
      key: "role",
      header: "Role",
      render: (row) => <Badge tone="info">{row.role}</Badge>,
    },
    {
      key: "walletAddress",
      header: "On-Chain Wallet",
      render: (row) =>
        row.walletAddress ? (
          <CopyChip value={row.walletAddress} label="account wallet address" />
        ) : (
          <span className="bz-muted">—</span>
        ),
    },
    {
      key: "circleWalletId",
      header: "Circle Wallet ID",
      render: (row) => (
        <TextInput
          aria-label={`Circle Wallet ID for ${row.accountName}`}
          placeholder="e.g. wlt_arc_..."
          value={row.circleWalletId ?? ""}
          disabled={!canEditWallets || saving}
          onChange={(e) => handleCircleWalletIdChange(row.accountId, e.target.value)}
          style={{ minWidth: 190 }}
        />
      ),
    },
  ];

  return (
    <div style={{ display: "grid", gap: 20 }}>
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
          <h1
            className="bz-fig"
            style={{ margin: 0, fontSize: "var(--fs-3)", color: "var(--ink)" }}
          >
            Wallets &amp; Execution Config
          </h1>
          <p className="bz-muted" style={{ margin: "4px 0 0", fontSize: "var(--fs-0)" }}>
            Configure transaction execution signing mode, inspect server execution balances, manage
            officer EIP-712 signers, and map Circle Programmable Wallets.
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
          <Button
            variant="secondary"
            loading={refreshing}
            disabled={saving}
            onClick={() => void fetchConfig(false)}
          >
            <RefreshCw size={15} />
            Refresh
          </Button>
          {isDirty && canEditWallets && config && (
            <Button
              variant="quiet"
              disabled={saving}
              onClick={() => hydrateDraftFromConfig(config)}
            >
              <RotateCcw size={15} />
              Discard Changes
            </Button>
          )}
          <Button
            variant="primary"
            disabled={!canEditWallets || loading || !config}
            loading={saving}
            onClick={() => void handleSave()}
          >
            <Save size={15} />
            Save Configuration
          </Button>
        </div>
      </div>

      {!canEditWallets && (
        <Banner tone="gate" title="Restricted Configuration Access">
          Your active role (<strong>{effectiveRole || "UNASSIGNED"}</strong>) has read-only
          visibility. Editing signing modes, officer allowlists, or Circle wallet mappings requires{" "}
          <strong>OWNER</strong>, <strong>ADMIN</strong>, or <strong>MASTER_ADMIN</strong>.
        </Banner>
      )}

      {error && (
        <Banner tone="danger" title="Configuration Load Failed">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 12,
            }}
          >
            <span>{error}</span>
            <Button variant="secondary" onClick={() => void fetchConfig(false)}>
              Retry
            </Button>
          </div>
        </Banner>
      )}

      {feedback && (
        <Banner tone={feedback.tone} title={feedback.title}>
          {feedback.detail}
        </Banner>
      )}

      {loading ? (
        <div style={{ display: "grid", gap: 16 }}>
          <Panel title="Signing Mode">
            <div style={{ display: "grid", gap: 10 }}>
              <Skeleton h={64} />
              <Skeleton h={20} w="70%" />
            </div>
          </Panel>
          <div className="bz-grid">
            <Panel title="Server Execution Wallet">
              <div style={{ display: "grid", gap: 10 }}>
                <Skeleton h={20} />
                <Skeleton h={20} />
                <Skeleton h={20} />
              </div>
            </Panel>
            <Panel title="Approved Officer Signers">
              <div style={{ display: "grid", gap: 10 }}>
                <Skeleton h={36} />
                <Skeleton h={20} />
              </div>
            </Panel>
          </div>
        </div>
      ) : !config ? (
        <Panel title="Wallets Configuration">
          <EmptyState
            title="Configuration unavailable"
            action={
              <Button variant="secondary" onClick={() => void fetchConfig(true)}>
                Retry
              </Button>
            }
          >
            No wallet configuration payload was returned by the server.
          </EmptyState>
        </Panel>
      ) : (
        <div style={{ display: "grid", gap: 16 }}>
          {/* Signing Mode Selector */}
          <Panel
            title={
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                <KeyRound size={18} />
                Execution Signing Mode
              </span>
            }
            actions={
              <span className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
                Last updated: {formatDateTime(config.updatedAt)}
              </span>
            }
          >
            <fieldset className="bz-rails" disabled={!canEditWallets || saving}>
              {SIGNING_MODES.map((mode) => {
                const selected = signingMode === mode.value;
                return (
                  <label
                    key={mode.value}
                    className="bz-rail"
                    style={
                      !canEditWallets
                        ? { cursor: "not-allowed", opacity: selected ? 0.9 : 0.65 }
                        : undefined
                    }
                  >
                    <input
                      type="radio"
                      name="execution-signing-mode"
                      value={mode.value}
                      checked={selected}
                      disabled={!canEditWallets || saving}
                      onChange={() => setSigningMode(mode.value)}
                    />
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 8,
                        flexWrap: "wrap",
                      }}
                    >
                      <strong style={{ color: "var(--ink)" }}>{mode.title}</strong>
                      <Badge tone={selected ? "auto" : "neutral"} hollow={!selected}>
                        {mode.badge}
                      </Badge>
                    </div>
                    <span className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
                      {mode.description}
                    </span>
                  </label>
                );
              })}
            </fieldset>

            <div style={{ marginTop: 14 }}>
              <Banner tone="info" title="EIP-712 Approval Policy">
                Human SPRS approvals always verify cryptographic <strong>EIP-712</strong> officer
                signatures regardless of the execution signing mode selected above.
              </Banner>
            </div>
          </Panel>

          <div
            style={{
              display: "grid",
              gap: 16,
              gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))",
            }}
          >
            {/* Server Execution Wallet Panel */}
            <Panel
              title={
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <Wallet size={18} />
                  Server Execution Wallet
                </span>
              }
              actions={
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <Badge tone={config.circleConfigured ? "auto" : "gate"}>
                    {config.circleConfigured
                      ? "Circle SDK Configured"
                      : "Circle SDK Not Configured"}
                  </Badge>
                  <Badge
                    tone={config.serverWalletBalances.rpcReachable ? "auto" : "danger"}
                    hollow
                  >
                    {config.serverWalletBalances.rpcReachable ? "RPC Reachable" : "RPC Unreachable"}
                  </Badge>
                </div>
              }
            >
              <dl className="bz-kv" style={{ marginBottom: 14 }}>
                <dt>Public Wallet Address</dt>
                <dd>
                  {config.serverWalletAddress ? (
                    <CopyChip
                      value={config.serverWalletAddress}
                      label="server wallet address"
                    />
                  ) : (
                    <span className="bz-muted">Not configured</span>
                  )}
                </dd>

                <dt>Native Gas Balance (Arc)</dt>
                <dd className="bz-fig" style={{ fontWeight: 600 }}>
                  {config.serverWalletBalances.nativeBalance || "0"}
                </dd>

                <dt>USDC Balance</dt>
                <dd className="bz-fig" style={{ fontWeight: 600, color: "var(--liquid)" }}>
                  {config.serverWalletBalances.usdcBalance || "0.000000"} USDC
                </dd>

                <dt>Key Custody</dt>
                <dd className="bz-muted">Public address only (private keys never exposed)</dd>
              </dl>

              {config.serverWalletBalances.error && (
                <Banner tone="gate" title="Balance Feed Warning">
                  {config.serverWalletBalances.error}
                </Banner>
              )}
            </Panel>

            {/* Approved Officer Signers Allowlist Editor */}
            <Panel
              title={
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <ShieldCheck size={18} />
                  Approved Officer Signers ({approvedSigners.length})
                </span>
              }
            >
              <div style={{ display: "grid", gap: 14 }}>
                <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                  <div style={{ flex: 1 }}>
                    <Field
                      label="Add Authorized EVM Signer"
                      hint="Must be a 42-character 0x EVM address authorized for EIP-712 SPRS approvals."
                      error={signerInputError}
                    >
                      {(id, describedBy) => (
                        <TextInput
                          id={id}
                          aria-describedby={describedBy}
                          aria-invalid={Boolean(signerInputError)}
                          placeholder="0x71C7656EC7ab88b098defB751B7401B5f6d8976F"
                          value={newSignerInput}
                          disabled={!canEditWallets || saving}
                          onChange={(e) => {
                            setNewSignerInput(e.target.value);
                            if (signerInputError) setSignerInputError(undefined);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              handleAddSigner();
                            }
                          }}
                        />
                      )}
                    </Field>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={!canEditWallets || saving}
                    onClick={handleAddSigner}
                    style={{ marginTop: 22 }}
                  >
                    <Plus size={15} />
                    Add
                  </Button>
                </div>

                {approvedSigners.length === 0 ? (
                  <EmptyState title="No approved officer signers">
                    Add an authorized EVM signer address to enforce the EIP-712 officer allowlist.
                  </EmptyState>
                ) : (
                  <ul
                    style={{
                      listStyle: "none",
                      margin: 0,
                      padding: 0,
                      display: "grid",
                      gap: 8,
                    }}
                  >
                    {approvedSigners.map((addr) => (
                      <li
                        key={addr}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          padding: "8px 10px",
                          border: "1px solid var(--rule)",
                          borderRadius: "var(--r-ctl)",
                          background: "var(--sunken)",
                        }}
                      >
                        <CopyChip value={addr} label="approved signer address" />
                        <Button
                          type="button"
                          variant="quiet"
                          disabled={!canEditWallets || saving}
                          aria-label={`Remove signer ${addr}`}
                          onClick={() => handleRemoveSigner(addr)}
                          style={{ padding: "4px 8px", color: "var(--danger)" }}
                        >
                          <Trash2 size={14} />
                          Remove
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </Panel>
          </div>

          {/* Per-Account Circle Wallet Mappings Table */}
          <Panel
            title={`Per-Account Circle Wallet Mappings (${accountMappings.length})`}
            actions={
              isDirty ? (
                <Badge tone="gate">Unsaved Changes</Badge>
              ) : (
                <Badge tone="auto" hollow>
                  Synced
                </Badge>
              )
            }
          >
            <DataTable
              columns={mappingColumns}
              rows={accountMappings}
              rowKey={(row) => row.accountId}
              empty={
                <EmptyState title="No treasury accounts found">
                  Create treasury accounts to map Circle Programmable Wallet IDs.
                </EmptyState>
              }
            />
          </Panel>
        </div>
      )}
    </div>
  );
}
