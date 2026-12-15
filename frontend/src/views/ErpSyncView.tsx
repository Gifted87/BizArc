import React, { useCallback, useEffect, useState } from "react";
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
  type Column,
  type Tone,
} from "../primitives";
import {
  getErpSyncOverview,
  normalizeErpProvider,
  runErpSync,
  type ErpProviderId,
  type ErpSyncCheckpointDto,
  type ErpSyncStatus,
  type ErpSyncSummaryDto,
} from "../api/integrationsPhase4Api";
import { useAuth } from "../context/AuthContext";

type ErpEntityType =
  | "PAYMENT_ENTRY"
  | "PURCHASE_INVOICE"
  | "PURCHASE_ORDER"
  | "STOCK_PICKING";

const ERP_PROVIDER_OPTIONS: { value: ErpProviderId; label: string }[] = [
  { value: "QUICKBOOKS", label: "QuickBooks Online" },
  { value: "XERO", label: "Xero Accounting" },
  { value: "NETSUITE", label: "Oracle NetSuite" },
  { value: "ERPNEXT", label: "ERPNext" },
  { value: "ODOO", label: "Odoo Enterprise" },
];

const ERP_ENTITY_OPTIONS: { value: ErpEntityType; label: string }[] = [
  { value: "PAYMENT_ENTRY", label: "Payment Entry (PAYMENT_ENTRY)" },
  { value: "PURCHASE_INVOICE", label: "Purchase Invoice (PURCHASE_INVOICE)" },
  { value: "PURCHASE_ORDER", label: "Purchase Order (PURCHASE_ORDER)" },
  { value: "STOCK_PICKING", label: "Stock Picking (STOCK_PICKING)" },
];

const VALID_ERP_PROVIDERS = new Set<string>([
  "QUICKBOOKS",
  "QUICKBOOKS_ONLINE",
  ...ERP_PROVIDER_OPTIONS.map((p) => p.value),
]);

const STATUS_TONES: Record<ErpSyncStatus, Tone> = {
  SYNCED: "auto",
  SYNCING: "info",
  FAILED: "danger",
};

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

function providerDisplayLabel(provider: string): string {
  const normalized = normalizeErpProvider(provider);
  if (normalized === "QUICKBOOKS") return "QuickBooks Online";
  const found = ERP_PROVIDER_OPTIONS.find(
    (p) => p.value === normalized || p.value === (provider || "").trim().toUpperCase()
  );
  return found ? found.label : provider;
}

export function ErpSyncView() {
  const { role, demoMode } = useAuth();
  const upperRole = (role || "").trim().toUpperCase();
  const isReadOnlyRole =
    !demoMode &&
    (!upperRole ||
      upperRole === "VIEWER" ||
      upperRole === "AUDITOR" ||
      upperRole === "AUDITOR_VIEWER");

  const [checkpoints, setCheckpoints] = useState<ErpSyncCheckpointDto[]>([]);
  const [summary, setSummary] = useState<ErpSyncSummaryDto>({
    totalSynced: 0,
    failedCount: 0,
    lastSyncAt: null,
  });
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Manual trigger state
  const [selectedProvider, setSelectedProvider] = useState<ErpProviderId>("QUICKBOOKS");
  const [selectedEntityType, setSelectedEntityType] = useState<ErpEntityType>("PAYMENT_ENTRY");
  const [isTriggering, setIsTriggering] = useState<boolean>(false);
  const [syncingRowId, setSyncingRowId] = useState<string | null>(null);

  const [executionBanner, setExecutionBanner] = useState<{
    tone: Tone;
    title: string;
    message: string;
  } | null>(null);
  const [expandedErrorId, setExpandedErrorId] = useState<string | null>(null);

  const fetchOverview = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    const res = await getErpSyncOverview();
    if (res.success && res.data) {
      setCheckpoints(Array.isArray(res.data.checkpoints) ? res.data.checkpoints : []);
      setSummary(
        res.data.summary ?? {
          totalSynced: 0,
          failedCount: 0,
          lastSyncAt: null,
        }
      );
    } else {
      setCheckpoints([]);
      setSummary({ totalSynced: 0, failedCount: 0, lastSyncAt: null });
      setLoadError(res.error || "Failed to load ERP sync checkpoints.");
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void fetchOverview();
  }, [fetchOverview]);

  const executeSync = async (provider: ErpProviderId, entityType: string, rowSyncId?: string) => {
    if (isReadOnlyRole) return;
    if (rowSyncId) {
      setSyncingRowId(rowSyncId);
    } else {
      setIsTriggering(true);
    }
    setExecutionBanner(null);

    const res = await runErpSync({ provider, entityType });
    if (res.success && res.data) {
      const { checkpoint, recordsProcessed, durationMs, message } = res.data;
      setExecutionBanner({
        tone: checkpoint.status === "FAILED" ? "danger" : "auto",
        title: `${providerDisplayLabel(provider)} · ${entityType} (${checkpoint.status})`,
        message: `${message} — ${recordsProcessed} record(s) processed in ${durationMs}ms.`,
      });
      await fetchOverview();
    } else {
      setExecutionBanner({
        tone: "danger",
        title: `Sync failed for ${providerDisplayLabel(provider)}`,
        message: res.error || "Unable to execute ERP sync run.",
      });
    }

    if (rowSyncId) {
      setSyncingRowId(null);
    } else {
      setIsTriggering(false);
    }
  };

  const handleManualSyncSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await executeSync(selectedProvider, selectedEntityType);
  };

  const columns: Column<ErpSyncCheckpointDto>[] = [
    {
      key: "provider",
      header: "Provider",
      render: (row) => (
        <div style={{ display: "grid", gap: 4 }}>
          <Badge tone="invested">{providerDisplayLabel(row.provider)}</Badge>
          <span style={{ fontFamily: "var(--font-hash)", fontSize: "0.72rem", color: "var(--ink-3)" }}>
            {row.provider}
          </span>
        </div>
      ),
    },
    {
      key: "entityType",
      header: "Entity Type",
      render: (row) => (
        <span style={{ fontFamily: "var(--font-hash)", fontSize: "0.82rem", color: "var(--ink)" }}>
          {row.entityType}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (row) => <Badge tone={STATUS_TONES[row.status]}>{row.status}</Badge>,
    },
    {
      key: "lastSyncedDocumentId",
      header: "Last Synced Doc ID",
      render: (row) =>
        row.lastSyncedDocumentId ? (
          <CopyChip value={row.lastSyncedDocumentId} label="Document ID" />
        ) : (
          <span className="bz-faint">—</span>
        ),
    },
    {
      key: "recordsSynced",
      header: "Records Synced",
      align: "r",
      render: (row) => (
        <span style={{ fontFamily: "var(--font-hash)", fontWeight: 600, color: "var(--ink)" }}>
          {row.recordsSynced.toLocaleString()}
        </span>
      ),
    },
    {
      key: "lastSyncTimestamp",
      header: "Last Sync Timestamp",
      render: (row) => (
        <span style={{ fontSize: "0.82rem", color: "var(--ink-2)" }}>
          {formatDateTime(row.lastSyncTimestamp)}
        </span>
      ),
    },
    {
      key: "errorMessage",
      header: "Error Details",
      render: (row) => {
        if (!row.errorMessage) {
          return <span className="bz-faint">None</span>;
        }
        const isExpanded = expandedErrorId === row.syncId;
        return (
          <div style={{ display: "grid", gap: 4, maxWidth: 260 }}>
            <div
              style={{
                fontSize: "0.78rem",
                color: "var(--danger)",
                background: "var(--danger-bg)",
                padding: "4px 8px",
                borderRadius: "var(--r-ctl)",
                wordBreak: "break-word",
              }}
            >
              {isExpanded || row.errorMessage.length <= 68
                ? row.errorMessage
                : `${row.errorMessage.slice(0, 68)}…`}
            </div>
            {row.errorMessage.length > 68 && (
              <button
                type="button"
                onClick={() => setExpandedErrorId(isExpanded ? null : row.syncId)}
                style={{
                  background: "none",
                  border: "none",
                  padding: 0,
                  textAlign: "left",
                  fontSize: "0.75rem",
                  color: "var(--info)",
                  cursor: "pointer",
                }}
              >
                {isExpanded ? "Hide details" : "Show full error"}
              </button>
            )}
          </div>
        );
      },
    },
    {
      key: "actions",
      header: "Action",
      render: (row) => {
        const normalizedProvider = (row.provider || "").trim().toUpperCase();
        const isSupportedProvider = VALID_ERP_PROVIDERS.has(normalizedProvider);
        return (
          <Button
            variant="secondary"
            loading={syncingRowId === row.syncId}
            disabled={isReadOnlyRole || !isSupportedProvider || isTriggering}
            onClick={() => {
              if (!isReadOnlyRole && isSupportedProvider) {
                void executeSync(normalizedProvider as ErpProviderId, row.entityType, row.syncId);
              }
            }}
          >
            Sync Now
          </Button>
        );
      },
    },
  ];

  const totalRecordsSynced = checkpoints.reduce(
    (sum, cp) => sum + (Number(cp.recordsSynced) || 0),
    0
  );

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {/* Header */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          alignItems: "flex-end",
          gap: 16,
        }}
      >
        <div>
          <h1 style={{ fontSize: "var(--fs-3)", fontWeight: 700, margin: 0, color: "var(--ink)" }}>
            ERP Sync &amp; Checkpoints
          </h1>
          <p className="bz-faint" style={{ margin: "4px 0 0", fontSize: "var(--fs-0)" }}>
            Trigger incremental ledger synchronizations and audit per-entity sync watermarks across connected ERPs.
          </p>
        </div>

        <Button variant="secondary" onClick={() => void fetchOverview()} loading={loading}>
          Refresh
        </Button>
      </div>

      {isReadOnlyRole && (
        <Banner tone="info" title="Read-Only Access">
          Signed in with role <strong>{upperRole || "VIEWER"}</strong>. Manual ERP sync triggers and checkpoint sync actions are disabled.
        </Banner>
      )}

      {/* Summary KPI Cards */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
          gap: 16,
        }}
      >
        <Panel>
          <div style={{ display: "grid", gap: 6 }}>
            <span style={{ fontSize: "0.78rem", color: "var(--ink-3)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
              Total Records Synced
            </span>
            {loading ? (
              <Skeleton w={90} h={28} />
            ) : (
              <div style={{ fontSize: "var(--fs-3)", fontWeight: 700, fontFamily: "var(--font-figure)", color: "var(--ink)" }}>
                {totalRecordsSynced.toLocaleString()}
              </div>
            )}
          </div>
        </Panel>

        <Panel tone={summary.failedCount > 0 ? "danger" : undefined}>
          <div style={{ display: "grid", gap: 6 }}>
            <span style={{ fontSize: "0.78rem", color: "var(--ink-3)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
              Failed Checkpoints
            </span>
            {loading ? (
              <Skeleton w={64} h={28} />
            ) : (
              <div
                style={{
                  fontSize: "var(--fs-3)",
                  fontWeight: 700,
                  fontFamily: "var(--font-figure)",
                  color: summary.failedCount > 0 ? "var(--danger)" : "var(--ink)",
                }}
              >
                {summary.failedCount}
              </div>
            )}
          </div>
        </Panel>

        <Panel>
          <div style={{ display: "grid", gap: 6 }}>
            <span style={{ fontSize: "0.78rem", color: "var(--ink-3)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
              Last Sync Timestamp
            </span>
            {loading ? (
              <Skeleton w={160} h={24} />
            ) : (
              <div style={{ fontSize: "var(--fs-1)", fontWeight: 600, color: "var(--ink)" }}>
                {formatDateTime(summary.lastSyncAt)}
              </div>
            )}
          </div>
        </Panel>
      </div>

      {/* Execution Feedback */}
      {executionBanner && (
        <Banner tone={executionBanner.tone} title={executionBanner.title}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
            <span>{executionBanner.message}</span>
            <Button variant="quiet" onClick={() => setExecutionBanner(null)} style={{ padding: "2px 8px" }}>
              Dismiss
            </Button>
          </div>
        </Banner>
      )}

      {/* Load Error */}
      {loadError && (
        <Banner tone="danger" title="Failed to load ERP checkpoints">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
            <span>{loadError}</span>
            <Button variant="secondary" onClick={() => void fetchOverview()}>
              Retry
            </Button>
          </div>
        </Banner>
      )}

      {/* Manual Sync Trigger Panel */}
      <Panel title="Manual Sync Trigger">
        <form
          onSubmit={handleManualSyncSubmit}
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
            gap: 16,
            alignItems: "end",
          }}
        >
          <Field label="ERP Provider">
            {(id) =>
              isReadOnlyRole ? (
                <select id={id} className="bz-input" value={selectedProvider} disabled>
                  {ERP_PROVIDER_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              ) : (
                <Select
                  id={id}
                  value={selectedProvider}
                  onChange={setSelectedProvider}
                  options={ERP_PROVIDER_OPTIONS}
                />
              )
            }
          </Field>

          <Field label="Entity Type">
            {(id) =>
              isReadOnlyRole ? (
                <select id={id} className="bz-input" value={selectedEntityType} disabled>
                  {ERP_ENTITY_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              ) : (
                <Select
                  id={id}
                  value={selectedEntityType}
                  onChange={setSelectedEntityType}
                  options={ERP_ENTITY_OPTIONS}
                />
              )
            }
          </Field>

          <div style={{ display: "flex", justifyContent: "flex-start" }}>
            <Button
              type="submit"
              variant="primary"
              loading={isTriggering}
              disabled={isReadOnlyRole || Boolean(syncingRowId)}
            >
              Sync Now
            </Button>
          </div>
        </form>
      </Panel>

      {/* Checkpoints History Table */}
      <Panel
        title={`Sync Checkpoints History (${checkpoints.length})`}
        actions={
          <Badge tone={summary.failedCount > 0 ? "danger" : "auto"}>
            {checkpoints.filter((c) => c.status === "SYNCED").length} Synced
          </Badge>
        }
      >
        {loading ? (
          <div style={{ display: "grid", gap: 10 }}>
            <Skeleton w="100%" h={32} />
            <Skeleton w="100%" h={32} />
            <Skeleton w="100%" h={32} />
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={checkpoints}
            rowKey={(row) => row.syncId}
            empty={
              <EmptyState title="No ERP sync checkpoints recorded yet">
                <p className="bz-faint" style={{ margin: "6px 0 0", fontSize: "var(--fs-0)" }}>
                  Select a provider and entity type above, then click Sync Now to create your first sync checkpoint.
                </p>
              </EmptyState>
            }
          />
        )}
      </Panel>
    </div>
  );
}

export default ErpSyncView;
