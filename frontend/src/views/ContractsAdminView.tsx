import React, { useCallback, useEffect, useState } from "react";
import {
  Cpu,
  ExternalLink,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  Shield,
  Trash2,
} from "lucide-react";
import {
  getContractsStatus,
  pauseVault,
  unpauseVault,
  updateVaultWhitelist,
  type ContractsStatusResponse,
  type ContractDescriptor,
  type VaultWhitelistEntry,
} from "../api/governancePhase3Api";
import {
  Panel,
  Button,
  Badge,
  Field,
  TextInput,
  Banner,
  EmptyState,
  DataTable,
  CopyChip,
  Skeleton,
  type Column,
  type Tone,
} from "../primitives";
import { useAuth } from "../context/AuthContext";

const HEX_ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;
const DEFAULT_ARCSCAN_URL = "https://testnet.arcscan.app";

function rpcTone(connected?: boolean): Tone {
  return connected ? "auto" : "danger";
}

export function ContractsAdminView() {
  const { role, demoMode } = useAuth();
  const upperRole = (role || "").trim().toUpperCase();
  const isReadOnlyRole =
    !demoMode &&
    (!upperRole ||
      upperRole === "VIEWER" ||
      upperRole === "AUDITOR" ||
      upperRole === "AUDITOR_VIEWER");
  const isAdminRole =
    demoMode || ["OWNER", "ADMIN", "CFO", "MASTER_ADMIN"].includes(upperRole);
  const canManageContracts = !isReadOnlyRole && isAdminRole;

  const [status, setStatus] = useState<ContractsStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: Tone; title: string; detail: string } | null>(
    null
  );

  // Pause / Unpause controls
  const [pauseReason, setPauseReason] = useState("");
  const [pauseBusy, setPauseBusy] = useState(false);

  // Whitelist add form
  const [newAddress, setNewAddress] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [whitelistBusy, setWhitelistBusy] = useState(false);
  const [removingAddress, setRemovingAddress] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await getContractsStatus();
    if (!res.success) {
      setError(res.error || "Failed to load Arc Testnet contracts status.");
      setLoading(false);
      return;
    }
    const payload: ContractsStatusResponse | null = res.data || null;
    if (payload && typeof payload === "object" && payload.network) {
      setStatus(payload);
    } else {
      setStatus(null);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const explorerBase = (status?.explorerUrl || DEFAULT_ARCSCAN_URL).replace(
    /\/+$/,
    ""
  );

  const handleTogglePause = async (shouldPause: boolean) => {
    if (!canManageContracts) return;
    setFeedback(null);
    setPauseBusy(true);
    const vaultAddress = status?.addresses?.disbursalVault || undefined;
    const res = shouldPause
      ? await pauseVault({
          reason: pauseReason.trim() || "Administrative emergency pause",
          vaultAddress,
        })
      : await unpauseVault({
          reason: pauseReason.trim() || "Administrative resume",
          vaultAddress,
        });
    setPauseBusy(false);

    if (!res.success) {
      setFeedback({
        tone: "danger",
        title: shouldPause ? "Pause Vault Failed" : "Unpause Vault Failed",
        detail: res.error || "Unable to update vault pause state.",
      });
      return;
    }

    setPauseReason("");
    setFeedback({
      tone: shouldPause ? "gate" : "auto",
      title: shouldPause ? "Vault Paused" : "Vault Unpaused",
      detail: shouldPause
        ? "On-chain disbursal vault has been paused."
        : "On-chain disbursal vault is active and accepting disbursals.",
    });
    await loadStatus();
  };

  const handleAddWhitelist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageContracts) return;
    setFeedback(null);

    const addr = newAddress.trim();
    if (!HEX_ADDRESS_RE.test(addr)) {
      setFeedback({
        tone: "danger",
        title: "Invalid Address",
        detail: "Whitelist address must be a valid 42-character 0x EVM hex address.",
      });
      return;
    }

    setWhitelistBusy(true);
    const res = await updateVaultWhitelist({
      action: "ADD",
      address: addr,
      label: newLabel.trim() || undefined,
    });
    setWhitelistBusy(false);

    if (!res.success) {
      setFeedback({
        tone: "danger",
        title: "Failed to Whitelist Address",
        detail: res.error || "Server rejected whitelist addition.",
      });
      return;
    }

    setNewAddress("");
    setNewLabel("");
    setFeedback({
      tone: "auto",
      title: "Address Whitelisted",
      detail: `Added ${addr} to the Disbursal Vault recipient whitelist.`,
    });
    await loadStatus();
  };

  const handleRemoveWhitelist = async (address: string) => {
    if (!canManageContracts) return;
    setFeedback(null);
    setRemovingAddress(address);
    const res = await updateVaultWhitelist({
      action: "REMOVE",
      address,
    });
    setRemovingAddress(null);

    if (!res.success) {
      setFeedback({
        tone: "danger",
        title: "Failed to Remove Address",
        detail: res.error || "Server rejected whitelist removal.",
      });
      return;
    }

    setFeedback({
      tone: "gate",
      title: "Address Removed from Whitelist",
      detail: `Removed ${address} from the Disbursal Vault whitelist.`,
    });
    await loadStatus();
  };

  const contractColumns: Column<ContractDescriptor>[] = [
    {
      key: "name",
      header: "Contract",
      render: (c) => (
        <div>
          <strong>{c.name}</strong>
          {c.role && (
            <div className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
              {c.role}
            </div>
          )}
        </div>
      ),
    },
    {
      key: "address",
      header: "Address",
      render: (c) =>
        c.address ? (
          <CopyChip value={c.address} label={c.name} />
        ) : (
          <span className="bz-muted">Not configured</span>
        ),
    },
    {
      key: "status",
      header: "Status",
      render: (c) => (
        <Badge
          tone={
            (c.status || "").toUpperCase() === "PAUSED"
              ? "danger"
              : c.address
                ? "auto"
                : "gate"
          }
        >
          {c.status || (c.address ? "CONFIGURED" : "UNCONFIGURED")}
        </Badge>
      ),
    },
    {
      key: "explorer",
      header: "ArcScan",
      align: "r",
      render: (c) =>
        c.address ? (
          <a
            href={c.explorerUrl || `${explorerBase}/address/${c.address}`}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              color: "var(--liquid)",
              textDecoration: "none",
              fontSize: "var(--fs-0)",
              fontWeight: 600,
            }}
          >
            View on ArcScan
            <ExternalLink size={13} />
          </a>
        ) : (
          <span className="bz-muted">—</span>
        ),
    },
  ];

  const whitelistColumns: Column<VaultWhitelistEntry>[] = [
    {
      key: "address",
      header: "Whitelisted Address",
      render: (w) => <CopyChip value={w.address} label="Whitelisted address" />,
    },
    {
      key: "label",
      header: "Label",
      render: (w) => <span>{w.label || "—"}</span>,
    },
    {
      key: "addedBy",
      header: "Added By",
      render: (w) => <span className="bz-muted">{w.addedBy || "—"}</span>,
    },
    {
      key: "addedAt",
      header: "Added At",
      render: (w) => (
        <span className="bz-muted">
          {w.addedAt ? new Date(w.addedAt).toLocaleString() : "—"}
        </span>
      ),
    },
    {
      key: "actions",
      header: "",
      align: "r",
      render: (w) => (
        <Button
          variant="danger"
          disabled={!canManageContracts}
          loading={removingAddress === w.address}
          onClick={() => handleRemoveWhitelist(w.address)}
        >
          <Trash2 size={14} style={{ marginRight: 4 }} />
          Remove
        </Button>
      ),
    },
  ];

  const isPaused = Boolean(status?.vaultPaused);

  return (
    <div style={{ display: "grid", gap: 20 }}>
      <header
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          alignItems: "flex-start",
          gap: 12,
        }}
      >
        <div>
          <h2 style={{ font: "600 var(--fs-4)/1.1 var(--font-figure)", margin: 0 }}>
            Smart Contracts &amp; Vault Administration
          </h2>
          <p className="bz-muted" style={{ margin: "6px 0 0", maxWidth: "74ch" }}>
            Inspect Arc Testnet deployments, manage Disbursal Vault emergency pause state, and
            control the on-chain recipient whitelist.
          </p>
        </div>

        <Button variant="secondary" loading={loading} onClick={loadStatus}>
          <RefreshCw size={14} style={{ marginRight: 6 }} />
          Refresh Status
        </Button>
      </header>

      {!canManageContracts && (
        <Banner
          tone="gate"
          title={isReadOnlyRole ? "Read-Only Contracts View" : "Admin Role Required"}
        >
          Your current role ({upperRole || "VIEWER"}) has read-only access to smart contract
          telemetry. Vault Pause/Unpause and Recipient Whitelist modifications require OWNER, CFO,
          ADMIN, or MASTER_ADMIN privileges.
        </Banner>
      )}

      {feedback && (
        <Banner tone={feedback.tone} title={feedback.title}>
          {feedback.detail}
        </Banner>
      )}

      {error && (
        <Banner tone="danger" title="Failed to load contracts status">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
            <span>{error}</span>
            <Button variant="secondary" onClick={loadStatus}>
              Retry
            </Button>
          </div>
        </Banner>
      )}

      {loading ? (
        <div style={{ display: "grid", gap: 16 }}>
          <Skeleton h={80} />
          <Skeleton h={180} />
          <Skeleton h={140} />
        </div>
      ) : !status ? (
        <EmptyState
          title="No contract telemetry available"
          action={
            <Button variant="secondary" onClick={loadStatus}>
              Retry
            </Button>
          }
        />
      ) : (
        <>
          {/* Arc Testnet Network Header */}
          <Panel
            title={
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                <Cpu size={16} />
                {status.network || "Arc Testnet"}
              </span>
            }
            actions={
              <Badge tone={rpcTone(status.rpcConnected)}>
                RPC: {status.rpcConnected ? "CONNECTED" : "OFFLINE"}
              </Badge>
            }
          >
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
                gap: 16,
                alignItems: "center",
              }}
            >
              <div>
                <div className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
                  Chain ID
                </div>
                <div style={{ fontFamily: "var(--font-hash)", fontWeight: 600, marginTop: 4 }}>
                  {status.chainId ?? 5042002}
                </div>
              </div>
              <div>
                <div className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
                  Latest Block
                </div>
                <div style={{ fontFamily: "var(--font-hash)", fontWeight: 600, marginTop: 4 }}>
                  {status.latestBlock !== null && status.latestBlock !== undefined
                    ? `#${status.latestBlock}`
                    : "—"}
                </div>
              </div>
              <div>
                <div className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
                  Block Explorer
                </div>
                <div style={{ marginTop: 4 }}>
                  <a
                    href={explorerBase}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 5,
                      color: "var(--liquid)",
                      textDecoration: "none",
                      fontWeight: 600,
                      fontSize: "var(--fs-0)",
                    }}
                  >
                    ArcScan Explorer
                    <ExternalLink size={13} />
                  </a>
                </div>
              </div>
            </div>
          </Panel>

          {/* Configured Contracts Table */}
          <Panel title="Configured Arc Testnet Contracts">
            <DataTable
              columns={contractColumns}
              rows={status.contracts || []}
              rowKey={(c) => c.id || c.key || c.name}
              empty={<EmptyState title="No smart contracts configured" />}
            />
          </Panel>

          {/* Vault Pause / Unpause Control Panel */}
          <Panel
            tone={isPaused ? "danger" : undefined}
            title={
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                <Shield size={16} />
                Disbursal Vault Pause / Unpause Control
              </span>
            }
            actions={
              <Badge tone={isPaused ? "danger" : "auto"}>
                {isPaused ? "PAUSED" : "ACTIVE"}
              </Badge>
            }
          >
            <div style={{ display: "grid", gap: 14 }}>
              {isPaused && status.pausedReason && (
                <Banner tone="danger" title="Vault Currently Paused">
                  Reason: {status.pausedReason}
                  {status.pausedAt && (
                    <span className="bz-muted" style={{ marginLeft: 8 }}>
                      ({new Date(status.pausedAt).toLocaleString()})
                    </span>
                  )}
                </Banner>
              )}

              <Field
                label="Administrative Reason"
                hint="Recorded alongside the pause/unpause state transition."
              >
                {(id, d) => (
                  <TextInput
                    id={id}
                    aria-describedby={d}
                    disabled={!canManageContracts}
                    value={pauseReason}
                    onChange={(e) => setPauseReason(e.target.value)}
                    placeholder="e.g., Scheduled vault maintenance or incident response"
                  />
                )}
              </Field>

              <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                <Button
                  variant="danger"
                  disabled={!canManageContracts || isPaused || pauseBusy}
                  loading={pauseBusy && !isPaused}
                  onClick={() => handleTogglePause(true)}
                >
                  <PauseCircle size={15} style={{ marginRight: 6 }} />
                  Pause Vault
                </Button>

                <Button
                  variant="primary"
                  disabled={!canManageContracts || !isPaused || pauseBusy}
                  loading={pauseBusy && isPaused}
                  onClick={() => handleTogglePause(false)}
                >
                  <PlayCircle size={15} style={{ marginRight: 6 }} />
                  Unpause Vault
                </Button>
              </div>
            </div>
          </Panel>

          {/* Whitelist Manager */}
          <Panel
            title="Disbursal Vault Recipient Whitelist"
            actions={<Badge tone="info">{status.whitelist?.length ?? 0} Whitelisted</Badge>}
          >
            <div style={{ display: "grid", gap: 18 }}>
              <form
                onSubmit={handleAddWhitelist}
                style={{
                  display: "grid",
                  gridTemplateColumns: "minmax(240px, 2fr) minmax(180px, 1fr) auto",
                  gap: 12,
                  alignItems: "end",
                }}
              >
                <Field label="Recipient Address (0x...)">
                  {(id) => (
                    <TextInput
                      id={id}
                      disabled={!canManageContracts}
                      value={newAddress}
                      onChange={(e) => setNewAddress(e.target.value)}
                      placeholder="0x..."
                      style={{ fontFamily: "var(--font-hash)" }}
                    />
                  )}
                </Field>

                <Field label="Label (Optional)">
                  {(id) => (
                    <TextInput
                      id={id}
                      disabled={!canManageContracts}
                      value={newLabel}
                      onChange={(e) => setNewLabel(e.target.value)}
                      placeholder="e.g., AWS Cloud Settlement"
                    />
                  )}
                </Field>

                <Button
                  type="submit"
                  variant="primary"
                  disabled={!canManageContracts}
                  loading={whitelistBusy}
                >
                  <Plus size={15} style={{ marginRight: 6 }} />
                  Add to Whitelist
                </Button>
              </form>

              <DataTable
                columns={whitelistColumns}
                rows={status.whitelist || []}
                rowKey={(w) => w.address}
                empty={
                  <EmptyState title="No whitelisted addresses">
                    <p className="bz-muted">
                      Add verified vendor or treasury settlement addresses above.
                    </p>
                  </EmptyState>
                }
              />
            </div>
          </Panel>
        </>
      )}
    </div>
  );
}

export default ContractsAdminView;
