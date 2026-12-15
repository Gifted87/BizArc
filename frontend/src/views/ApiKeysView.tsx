import React, { useCallback, useEffect, useState } from "react";
import { KeyRound, Plus, RefreshCw, ShieldAlert, X } from "lucide-react";
import {
  Panel,
  Button,
  Badge,
  DataTable,
  CopyChip,
  Banner,
  Field,
  TextInput,
  Select,
  EmptyState,
  Skeleton,
  type Column,
  type Tone,
} from "../primitives";
import {
  listApiKeys,
  createApiKey,
  revokeApiKey,
  type TenantApiKeyDto,
} from "../api/settingsPhase6Api";
import { useAuth } from "../context/AuthContext";

const BACKEND_SCOPE_CATALOG: Array<{ id: string; domain: string; label: string }> = [
  { id: "read:treasury", domain: "Treasury", label: "Read balances, accounts & safe-to-invest" },
  { id: "write:treasury", domain: "Treasury", label: "Execute sweeps, recalls & inter-account transfers" },
  { id: "read:liabilities", domain: "Payables", label: "Read bills, radar & liability schedules" },
  { id: "write:liabilities", domain: "Payables", label: "Create, update & dispute liabilities" },
  { id: "read:vendors", domain: "Vendors", label: "Read vendor master & ChangeLock status" },
  { id: "write:vendors", domain: "Vendors", label: "Register & update vendor payouts" },
  { id: "read:sprs", domain: "SPRS", label: "Read pending & historical SPRS gates" },
  { id: "write:sprs", domain: "SPRS", label: "Submit SPRS decisions & co-signatures" },
  { id: "read:governance", domain: "Governance", label: "Read policies, readiness & circuit breakers" },
  { id: "write:governance", domain: "Governance", label: "Mutate policies & emergency controls" },
  { id: "read:journal", domain: "Audit", label: "Read cryptographic hash-chained journal" },
  { id: "read:audit", domain: "Audit", label: "Read audit log & tx witness records" },
  { id: "write:payments", domain: "Payments", label: "Execute fiat & crypto rail disbursals" },
  { id: "read:integrations", domain: "Integrations", label: "Read connector status & ERP checkpoints" },
  { id: "write:integrations", domain: "Integrations", label: "Configure connectors & trigger ERP/polling sync" },
];

const EXPIRATION_OPTIONS = [
  { value: "", label: "Never expires" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "365", label: "365 days (1 year)" },
];

function formatDate(iso?: string | null, emptyText = "—"): string {
  if (!iso) return emptyText;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function getKeyStatus(k: TenantApiKeyDto): { label: string; tone: Tone; revocable: boolean } {
  if (!k.is_active) {
    return { label: "REVOKED", tone: "danger", revocable: false };
  }
  if (k.expires_at) {
    const exp = new Date(k.expires_at).getTime();
    if (!Number.isNaN(exp) && exp < Date.now()) {
      return { label: "EXPIRED", tone: "gate", revocable: false };
    }
  }
  return { label: "ACTIVE", tone: "auto", revocable: true };
}

export function ApiKeysView() {
  const { role, permissions } = useAuth();
  const upperRole = (role || "").trim().toUpperCase();
  const canManageApiKeys =
    upperRole === "OWNER" ||
    upperRole === "CFO" ||
    upperRole === "MASTER_ADMIN" ||
    permissions.includes("API_KEYS_MANAGE") ||
    permissions.includes("*");

  const [keys, setKeys] = useState<TenantApiKeyDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: Tone; title: string; detail: string } | null>(
    null
  );

  // Generate modal state
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [keyName, setKeyName] = useState("");
  const [selectedScopes, setSelectedScopes] = useState<string[]>([
    "read:treasury",
    "write:liabilities",
    "read:journal",
  ]);
  const [expiresInDays, setExpiresInDays] = useState("");
  const [creating, setCreating] = useState(false);
  const [newlyCreatedSecret, setNewlyCreatedSecret] = useState<string | null>(null);

  // Revocation tracking
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const loadKeys = useCallback(async () => {
    setLoading(true);
    setError(null);

    const res = await listApiKeys();
    if (res.success && Array.isArray(res.data)) {
      setKeys(res.data);
    } else {
      setError(res.error || "Failed to load tenant API keys.");
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    loadKeys();
  }, [loadKeys]);

  function handleToggleScope(scopeId: string) {
    setSelectedScopes((prev) =>
      prev.includes(scopeId) ? prev.filter((s) => s !== scopeId) : [...prev, scopeId]
    );
  }

  async function handleCreateKey(e: React.FormEvent) {
    e.preventDefault();
    if (!canManageApiKeys) return;
    setError(null);
    setFeedback(null);

    const trimmedName = keyName.trim();
    if (!trimmedName) {
      setError("A descriptive name is required for the API key.");
      return;
    }
    if (selectedScopes.length === 0) {
      setError("Select at least one authorization scope.");
      return;
    }

    const parsedExpiry = expiresInDays ? Number(expiresInDays) : undefined;

    setCreating(true);
    try {
      const res = await createApiKey({
        name: trimmedName,
        scopes: selectedScopes,
        ...(parsedExpiry ? { expiresInDays: parsedExpiry } : {}),
      });

      if (!res.success || !res.data) {
        setError(res.error || "Failed to provision API key.");
        return;
      }

      setNewlyCreatedSecret(res.data.rawKey || res.data.secretKey || "");
      setKeyName("");
      setExpiresInDays("");
      setShowCreateModal(false);
      await loadKeys();
    } finally {
      setCreating(false);
    }
  }

  async function handleRevokeKey(k: TenantApiKeyDto) {
    if (!canManageApiKeys) return;
    setError(null);
    setFeedback(null);

    setRevokingId(k.key_id);
    try {
      const res = await revokeApiKey(k.key_id);
      if (!res.success) {
        setError(res.error || "Failed to revoke API key.");
        return;
      }
      setConfirmRevokeId(null);
      setKeys((prev) =>
        prev.map((item) => (item.key_id === k.key_id ? { ...item, is_active: false } : item))
      );
      setFeedback({
        tone: "info",
        title: "API Key Revoked",
        detail: `Machine credential "${k.name}" (${k.key_prefix}...) has been deactivated immediately.`,
      });
    } finally {
      setRevokingId(null);
    }
  }

  const activeCount = keys.filter((k) => getKeyStatus(k).label === "ACTIVE").length;

  const columns: Column<TenantApiKeyDto>[] = [
    {
      key: "name",
      header: "Name",
      render: (k) => (
        <div>
          <div style={{ fontWeight: 600, color: "var(--ink)" }}>{k.name}</div>
          <div className="bz-hash bz-faint" style={{ fontSize: "0.75rem" }}>
            {k.key_id}
          </div>
        </div>
      ),
    },
    {
      key: "prefix",
      header: "Key Prefix",
      render: (k) => (
        <span className="bz-hash" style={{ color: "var(--ink-2)" }}>
          {k.key_prefix}…
        </span>
      ),
    },
    {
      key: "scopes",
      header: "Scopes",
      render: (k) => (
        <div style={{ display: "flex", gap: 4, flexWrap: "wrap", maxWidth: 320 }}>
          {k.scopes.map((s) => (
            <Badge key={s} tone="info" hollow>
              {s}
            </Badge>
          ))}
        </div>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (k) => {
        const st = getKeyStatus(k);
        return <Badge tone={st.tone}>{st.label}</Badge>;
      },
    },
    {
      key: "lastUsed",
      header: "Last Used",
      render: (k) => (
        <span className="bz-faint" style={{ fontSize: "var(--fs-0)" }}>
          {formatDate(k.last_used_at, "Never used")}
        </span>
      ),
    },
    {
      key: "expires",
      header: "Expires At",
      render: (k) => (
        <span className="bz-faint" style={{ fontSize: "var(--fs-0)" }}>
          {formatDate(k.expires_at, "Never")}
        </span>
      ),
    },
    {
      key: "actions",
      header: "Action",
      align: "r",
      render: (k) => {
        const st = getKeyStatus(k);
        if (!canManageApiKeys || !st.revocable) {
          return <span className="bz-faint">—</span>;
        }
        if (confirmRevokeId === k.key_id) {
          return (
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Button
                variant="danger"
                type="button"
                loading={revokingId === k.key_id}
                onClick={() => handleRevokeKey(k)}
                style={{ padding: "4px 10px", fontSize: "var(--fs-0)" }}
              >
                Confirm Revoke
              </Button>
              <Button
                variant="quiet"
                type="button"
                onClick={() => setConfirmRevokeId(null)}
                style={{ padding: "4px 8px", fontSize: "var(--fs-0)" }}
              >
                Cancel
              </Button>
            </div>
          );
        }
        return (
          <Button
            variant="quiet"
            type="button"
            onClick={() => setConfirmRevokeId(k.key_id)}
            style={{ padding: "4px 8px", fontSize: "var(--fs-0)", color: "var(--danger)" }}
          >
            Revoke
          </Button>
        );
      },
    },
  ];

  return (
    <div style={{ display: "grid", gap: 24 }}>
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
          <h1 style={{ fontSize: "var(--fs-3)", fontWeight: 700, margin: 0, color: "var(--ink)" }}>
            Developer API Keys & Machine Credentials
          </h1>
          <p className="bz-faint" style={{ margin: "4px 0 0", fontSize: "var(--fs-0)" }}>
            Issue scoped tenant API keys (`x-api-key` or `Bearer`) for billing workers, ERP pipelines, and autonomous agent sidecars.
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Button variant="secondary" type="button" onClick={loadKeys} loading={loading}>
            <RefreshCw size={14} />
            <span>Refresh</span>
          </Button>
          <Button
            variant="primary"
            type="button"
            disabled={!canManageApiKeys}
            onClick={() => {
              setError(null);
              setShowCreateModal(true);
            }}
          >
            <Plus size={15} />
            <span>Create API Key</span>
          </Button>
        </div>
      </div>

      {!canManageApiKeys && (
        <Banner tone="gate" title="Read-Only API Key Directory">
          Your current role (<strong>{upperRole || "VIEWER"}</strong>) cannot create or revoke machine API keys.
          Only <strong>OWNER</strong> and <strong>CFO</strong> roles are authorized to manage API credentials.
        </Banner>
      )}

      {error && (
        <Banner tone="danger" title="API Key Error">
          {error}
        </Banner>
      )}

      {feedback && (
        <Banner tone={feedback.tone} title={feedback.title}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
            <span>{feedback.detail}</span>
            <Button variant="quiet" type="button" onClick={() => setFeedback(null)} style={{ padding: "2px 8px" }}>
              Dismiss
            </Button>
          </div>
        </Banner>
      )}

      {/* One-time Plaintext Reveal Banner */}
      {newlyCreatedSecret && (
        <Banner tone="gate" title="Copy Your Secret API Key Now (Shown Once)">
          <div style={{ display: "grid", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "var(--fs-0)" }}>
              <ShieldAlert size={16} style={{ color: "var(--gate)", flexShrink: 0 }} />
              <span>
                For security, BizArc stores only a cryptographic hash of this credential. Once dismissed, the plaintext key cannot be recovered.
              </span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <CopyChip value={newlyCreatedSecret} label="secret API key" />
              <code
                className="bz-hash"
                style={{
                  padding: "4px 8px",
                  borderRadius: "var(--r-ctl)",
                  backgroundColor: "var(--surface)",
                  border: "1px solid var(--rule)",
                  wordBreak: "break-all",
                }}
              >
                {newlyCreatedSecret}
              </code>
              <Button
                variant="secondary"
                type="button"
                onClick={() => setNewlyCreatedSecret(null)}
                style={{ marginLeft: "auto", padding: "4px 10px", fontSize: "var(--fs-0)" }}
              >
                I Have Saved This Key — Dismiss
              </Button>
            </div>
          </div>
        </Banner>
      )}

      {/* Keys Table */}
      <Panel
        title={
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <KeyRound size={16} />
            <span>Tenant API Keys</span>
          </span>
        }
        actions={<Badge tone={activeCount > 0 ? "auto" : "neutral"}>{activeCount} Active</Badge>}
      >
        {loading ? (
          <div style={{ display: "grid", gap: 10 }}>
            <Skeleton h={38} />
            <Skeleton h={38} />
            <Skeleton h={38} />
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={keys}
            rowKey={(k) => k.key_id}
            empty={
              <EmptyState title="No API keys provisioned yet">
                <span style={{ fontSize: "var(--fs-0)" }}>
                  Create a scoped machine key to authenticate programmatic treasury requests.
                </span>
              </EmptyState>
            }
          />
        )}
      </Panel>

      {/* Create API Key Modal */}
      {showCreateModal && (
        <div className="bz-modal-backdrop" onClick={() => setShowCreateModal(false)}>
          <div
            className="bz-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-apikey-title"
            style={{ padding: 24, maxWidth: 620 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
              <h3 id="create-apikey-title" style={{ margin: 0, fontSize: "var(--fs-2)" }}>
                Create Scoped API Key
              </h3>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                aria-label="Close modal"
                style={{
                  background: "none",
                  border: "none",
                  color: "var(--ink-3)",
                  cursor: "pointer",
                  padding: 4,
                }}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleCreateKey} style={{ display: "grid", gap: 16 }}>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 180px", gap: 12 }}>
                <Field label="Key Name / Workload">
                  {(id) => (
                    <TextInput
                      id={id}
                      value={keyName}
                      onChange={(e) => setKeyName(e.target.value)}
                      placeholder="e.g. NetSuite Settlement Worker"
                      required
                      disabled={creating}
                    />
                  )}
                </Field>

                <Field label="Expiration">
                  {(id) => (
                    <Select
                      id={id}
                      value={expiresInDays}
                      onChange={setExpiresInDays}
                      disabled={creating}
                      options={EXPIRATION_OPTIONS}
                    />
                  )}
                </Field>
              </div>

              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                  <label style={{ fontSize: "var(--fs-0)", fontWeight: 600, color: "var(--ink)" }}>
                    Authorized Domain Scopes ({selectedScopes.length} selected)
                  </label>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button
                      type="button"
                      className="bz-btn"
                      data-v="quiet"
                      style={{ padding: "2px 8px", fontSize: "0.75rem" }}
                      onClick={() => setSelectedScopes(BACKEND_SCOPE_CATALOG.map((s) => s.id))}
                    >
                      Select All
                    </button>
                    <button
                      type="button"
                      className="bz-btn"
                      data-v="quiet"
                      style={{ padding: "2px 8px", fontSize: "0.75rem" }}
                      onClick={() => setSelectedScopes(["read:treasury", "read:journal", "read:audit"])}
                    >
                      Read-Only Preset
                    </button>
                  </div>
                </div>

                <div
                  style={{
                    display: "grid",
                    gap: 8,
                    maxHeight: 280,
                    overflowY: "auto",
                    padding: 12,
                    borderRadius: "var(--r-ctl)",
                    border: "1px solid var(--rule)",
                    backgroundColor: "var(--paper)",
                  }}
                >
                  {BACKEND_SCOPE_CATALOG.map((scope) => (
                    <label
                      key={scope.id}
                      style={{
                        display: "flex",
                        alignItems: "flex-start",
                        gap: 8,
                        fontSize: "var(--fs-0)",
                        cursor: "pointer",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={selectedScopes.includes(scope.id)}
                        onChange={() => handleToggleScope(scope.id)}
                        disabled={creating}
                        style={{ marginTop: 3 }}
                      />
                      <span>
                        <code className="bz-hash" style={{ fontWeight: 600, color: "var(--ink)" }}>
                          {scope.id}
                        </code>{" "}
                        <span className="bz-faint">— {scope.label}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
                <Button variant="quiet" type="button" onClick={() => setShowCreateModal(false)}>
                  Cancel
                </Button>
                <Button variant="primary" type="submit" loading={creating}>
                  Generate API Key
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
