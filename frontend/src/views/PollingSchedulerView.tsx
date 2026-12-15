import React, { useCallback, useEffect, useState } from "react";
import {
  Badge,
  Banner,
  Button,
  DataTable,
  EmptyState,
  Field,
  Panel,
  Select,
  Skeleton,
  Switch,
  TextInput,
  type Column,
  type Tone,
} from "../primitives";
import {
  listPollingJobs,
  runPollingJobNow,
  togglePollingJob,
  upsertPollingJob,
  type PollingJobDto,
  type PollingJobStatus,
} from "../api/integrationsPhase4Api";
import { useAuth } from "../context/AuthContext";

const APP_TYPE_PRESETS: { value: string; label: string }[] = [
  { value: "QUICKBOOKS_ONLINE", label: "QuickBooks Online (QUICKBOOKS_ONLINE)" },
  { value: "XERO", label: "Xero Accounting (XERO)" },
  { value: "NETSUITE", label: "Oracle NetSuite (NETSUITE)" },
  { value: "STRIPE_TREASURY", label: "Stripe Treasury (STRIPE_TREASURY)" },
  { value: "PLAID", label: "Plaid Banking (PLAID)" },
  { value: "WISE_BUSINESS", label: "Wise Business (WISE_BUSINESS)" },
  { value: "CIRCLE_WALLETS", label: "Circle Wallets (CIRCLE_WALLETS)" },
  { value: "ARC_RPC", label: "Arc Chain RPC (ARC_RPC)" },
  { value: "SLACK", label: "Slack Notifications (SLACK)" },
  { value: "__CUSTOM__", label: "Custom App Type…" },
];

const PRESET_APP_TYPE_SET = new Set(
  APP_TYPE_PRESETS.filter((p) => p.value !== "__CUSTOM__").map((p) => p.value)
);

const INTERVAL_PRESETS: { label: string; seconds: number; cron: string }[] = [
  { label: "5m", seconds: 300, cron: "*/5 * * * *" },
  { label: "15m", seconds: 900, cron: "*/15 * * * *" },
  { label: "1h", seconds: 3600, cron: "0 * * * *" },
  { label: "6h", seconds: 21600, cron: "0 */6 * * *" },
];

const STATUS_TONES: Record<PollingJobStatus, Tone> = {
  IDLE: "auto",
  RUNNING: "info",
  FAILED: "danger",
  PAUSED: "neutral",
};

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function formatInterval(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "—";
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) {
    const mins = Math.round(seconds / 60);
    return `${mins}m`;
  }
  const hrs = seconds / 3600;
  return Number.isInteger(hrs) ? `${hrs}h` : `${hrs.toFixed(1)}h`;
}

export function PollingSchedulerView() {
  const { role, demoMode } = useAuth();
  const upperRole = (role || "").trim().toUpperCase();
  const isReadOnlyRole =
    !demoMode &&
    (!upperRole || upperRole === "VIEWER" || upperRole === "AUDITOR" || upperRole === "AUDITOR_VIEWER");

  const [jobs, setJobs] = useState<PollingJobDto[]>([]);
  const [activeCount, setActiveCount] = useState<number>(0);
  const [failedCount, setFailedCount] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [banner, setBanner] = useState<{ tone: Tone; title?: string; message: string } | null>(null);

  // Create / Edit Form state
  const [formOpen, setFormOpen] = useState<boolean>(false);
  const [editingJobId, setEditingJobId] = useState<string | null>(null);
  const [selectedAppType, setSelectedAppType] = useState<string>("QUICKBOOKS_ONLINE");
  const [customAppType, setCustomAppType] = useState<string>("");
  const [cronExpr, setCronExpr] = useState<string>("*/15 * * * *");
  const [intervalSecondsInput, setIntervalSecondsInput] = useState<string>("900");
  const [enabledInput, setEnabledInput] = useState<boolean>(true);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Per-row action loading state
  const [togglingJobId, setTogglingJobId] = useState<string | null>(null);
  const [runningJobId, setRunningJobId] = useState<string | null>(null);

  const fetchJobs = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    const res = await listPollingJobs();
    if (res.success && res.data && Array.isArray(res.data.jobs)) {
      const list = res.data.jobs;
      setJobs(list);
      setActiveCount(
        typeof res.data.activeCount === "number"
          ? res.data.activeCount
          : list.filter((j) => j.enabled && j.status !== "PAUSED").length
      );
      setFailedCount(
        typeof res.data.failedCount === "number"
          ? res.data.failedCount
          : list.filter((j) => j.status === "FAILED").length
      );
    } else {
      setJobs([]);
      setActiveCount(0);
      setFailedCount(0);
      setLoadError(res.error || "Failed to load background polling jobs.");
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void fetchJobs();
  }, [fetchJobs]);

  const openCreateForm = () => {
    if (isReadOnlyRole) return;
    setEditingJobId(null);
    setSelectedAppType("QUICKBOOKS_ONLINE");
    setCustomAppType("");
    setCronExpr("*/15 * * * *");
    setIntervalSecondsInput("900");
    setEnabledInput(true);
    setFormError(null);
    setFormOpen(true);
  };

  const openEditForm = (job: PollingJobDto) => {
    if (isReadOnlyRole) return;
    setEditingJobId(job.jobId);
    if (PRESET_APP_TYPE_SET.has(job.appType)) {
      setSelectedAppType(job.appType);
      setCustomAppType("");
    } else {
      setSelectedAppType("__CUSTOM__");
      setCustomAppType(job.appType);
    }
    setCronExpr(job.pollingFrequencyCron || "*/15 * * * *");
    setIntervalSecondsInput(String(job.intervalSeconds || 900));
    setEnabledInput(job.enabled);
    setFormError(null);
    setFormOpen(true);
  };

  const closeForm = () => {
    if (isSaving) return;
    setFormOpen(false);
    setEditingJobId(null);
    setFormError(null);
  };

  const handleSaveJob = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isReadOnlyRole) return;
    setFormError(null);

    const resolvedAppType =
      selectedAppType === "__CUSTOM__" ? customAppType.trim().toUpperCase() : selectedAppType;

    if (!resolvedAppType) {
      setFormError("Please select or enter an App Type.");
      return;
    }

    const parsedInterval = Number(intervalSecondsInput);
    if (!Number.isFinite(parsedInterval) || parsedInterval < 30) {
      setFormError("Interval must be a number of at least 30 seconds.");
      return;
    }

    setIsSaving(true);
    const res = await upsertPollingJob({
      jobId: editingJobId ?? undefined,
      appType: resolvedAppType,
      pollingFrequencyCron: cronExpr.trim() || undefined,
      intervalSeconds: Math.round(parsedInterval),
      enabled: enabledInput,
    });

    if (res.success && res.data) {
      setBanner({
        tone: "auto",
        title: editingJobId ? "Polling job updated" : "Polling job created",
        message: `${res.data.appType} scheduled (${res.data.pollingFrequencyCron}, every ${formatInterval(
          res.data.intervalSeconds
        )}).`,
      });
      setFormOpen(false);
      setEditingJobId(null);
      await fetchJobs();
    } else {
      setFormError(res.error || "Failed to save polling job.");
    }
    setIsSaving(false);
  };

  const handleToggleJob = async (job: PollingJobDto) => {
    if (isReadOnlyRole) return;
    setTogglingJobId(job.jobId);
    const targetEnabled = !job.enabled;
    const res = await togglePollingJob(job.jobId, targetEnabled);
    if (res.success && res.data) {
      setBanner({
        tone: "info",
        title: `${res.data.appType} ${res.data.enabled ? "enabled" : "paused"}`,
        message: `Status is now ${res.data.status}.`,
      });
      await fetchJobs();
    } else {
      setBanner({
        tone: "danger",
        title: `Failed to toggle ${job.appType}`,
        message: res.error || "Could not update job enabled state.",
      });
    }
    setTogglingJobId(null);
  };

  const handleRunNow = async (job: PollingJobDto) => {
    if (isReadOnlyRole) return;
    setRunningJobId(job.jobId);
    const res = await runPollingJobNow(job.jobId);
    if (res.success && res.data) {
      const { discoveredCount, durationMs, message, job: updatedJob } = res.data;
      setBanner({
        tone: updatedJob.status === "FAILED" ? "danger" : "auto",
        title: `${updatedJob.appType} poll completed`,
        message: `${message} — ${discoveredCount} item(s) discovered in ${durationMs}ms.`,
      });
      await fetchJobs();
    } else {
      setBanner({
        tone: "danger",
        title: `Manual run failed for ${job.appType}`,
        message: res.error || "Could not execute polling job.",
      });
    }
    setRunningJobId(null);
  };

  const columns: Column<PollingJobDto>[] = [
    {
      key: "appType",
      header: "App Type",
      render: (job) => (
        <div style={{ display: "grid", gap: 2 }}>
          <span style={{ fontWeight: 600, color: "var(--ink)" }}>{job.appType}</span>
          <span style={{ fontFamily: "var(--font-hash)", fontSize: "0.72rem", color: "var(--ink-3)" }}>
            {job.jobId}
          </span>
        </div>
      ),
    },
    {
      key: "schedule",
      header: "Schedule",
      render: (job) => (
        <div style={{ display: "grid", gap: 2 }}>
          <span style={{ fontFamily: "var(--font-hash)", fontSize: "0.8rem", color: "var(--ink)" }}>
            {job.pollingFrequencyCron}
          </span>
          <span style={{ fontSize: "0.75rem", color: "var(--ink-3)" }}>
            Every {formatInterval(job.intervalSeconds)} ({job.intervalSeconds}s)
          </span>
        </div>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (job) => (
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <Badge tone={STATUS_TONES[job.status]}>{job.status}</Badge>
          {!job.enabled && <Badge tone="neutral" hollow>Disabled</Badge>}
        </div>
      ),
    },
    {
      key: "lastPolledAt",
      header: "Last Polled",
      render: (job) => (
        <span style={{ fontSize: "0.8rem", color: "var(--ink-2)" }}>
          {formatDateTime(job.lastPolledAt)}
        </span>
      ),
    },
    {
      key: "nextPollAt",
      header: "Next Poll",
      render: (job) => (
        <span style={{ fontSize: "0.8rem", color: "var(--ink-2)" }}>
          {job.enabled ? formatDateTime(job.nextPollAt) : "Paused"}
        </span>
      ),
    },
    {
      key: "lastDiscoveredCount",
      header: "Last Discovered",
      align: "r",
      render: (job) => (
        <span style={{ fontFamily: "var(--font-hash)", fontWeight: 600, color: "var(--ink)" }}>
          {job.lastDiscoveredCount.toLocaleString()}
        </span>
      ),
    },
    {
      key: "lastError",
      header: "Last Error",
      render: (job) =>
        job.lastError ? (
          <div
            style={{
              fontSize: "0.78rem",
              color: "var(--danger)",
              background: "var(--danger-bg)",
              padding: "4px 8px",
              borderRadius: "var(--r-ctl)",
              maxWidth: 240,
              wordBreak: "break-word",
            }}
          >
            {job.lastError}
          </div>
        ) : (
          <span className="bz-faint">None</span>
        ),
    },
    {
      key: "actions",
      header: "Actions",
      render: (job) => (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <Button
            variant={job.enabled ? "quiet" : "secondary"}
            loading={togglingJobId === job.jobId}
            disabled={isReadOnlyRole || runningJobId === job.jobId}
            onClick={() => void handleToggleJob(job)}
          >
            {job.enabled ? "Disable" : "Enable"}
          </Button>
          <Button
            variant="secondary"
            loading={runningJobId === job.jobId}
            disabled={isReadOnlyRole || togglingJobId === job.jobId}
            onClick={() => void handleRunNow(job)}
          >
            Run Now
          </Button>
          <Button variant="quiet" disabled={isReadOnlyRole} onClick={() => openEditForm(job)}>
            Edit
          </Button>
        </div>
      ),
    },
  ];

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
            Background Polling Scheduler
          </h1>
          <p className="bz-faint" style={{ margin: "4px 0 0", fontSize: "var(--fs-0)" }}>
            Manage recurring discovery jobs across connected ERPs, banking rails, treasury wallets, and notification channels.
          </p>
        </div>

        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          <Button variant="secondary" onClick={() => void fetchJobs()} loading={loading}>
            Refresh
          </Button>
          <Button variant="primary" disabled={isReadOnlyRole} onClick={openCreateForm}>
            New Polling Job
          </Button>
        </div>
      </div>

      {isReadOnlyRole && (
        <Banner tone="info" title="Read-Only Access">
          Your role ({upperRole || "UNASSIGNED"}) has read-only access to background polling schedules. Creating, editing, toggling, or running jobs requires operator privileges.
        </Banner>
      )}

      {/* Summary KPI Cards */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
          gap: 16,
        }}
      >
        <Panel>
          <div style={{ display: "grid", gap: 6 }}>
            <span style={{ fontSize: "0.78rem", color: "var(--ink-3)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
              Total Jobs
            </span>
            {loading ? (
              <Skeleton w={64} h={28} />
            ) : (
              <div style={{ fontSize: "var(--fs-3)", fontWeight: 700, fontFamily: "var(--font-figure)", color: "var(--ink)" }}>
                {jobs.length}
              </div>
            )}
          </div>
        </Panel>

        <Panel>
          <div style={{ display: "grid", gap: 6 }}>
            <span style={{ fontSize: "0.78rem", color: "var(--ink-3)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
              Active Jobs
            </span>
            {loading ? (
              <Skeleton w={64} h={28} />
            ) : (
              <div style={{ fontSize: "var(--fs-3)", fontWeight: 700, fontFamily: "var(--font-figure)", color: "var(--auto)" }}>
                {activeCount}
              </div>
            )}
          </div>
        </Panel>

        <Panel tone={failedCount > 0 ? "danger" : undefined}>
          <div style={{ display: "grid", gap: 6 }}>
            <span style={{ fontSize: "0.78rem", color: "var(--ink-3)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
              Failed Jobs
            </span>
            {loading ? (
              <Skeleton w={64} h={28} />
            ) : (
              <div
                style={{
                  fontSize: "var(--fs-3)",
                  fontWeight: 700,
                  fontFamily: "var(--font-figure)",
                  color: failedCount > 0 ? "var(--danger)" : "var(--ink)",
                }}
              >
                {failedCount}
              </div>
            )}
          </div>
        </Panel>
      </div>

      {/* Feedback Banner */}
      {banner && (
        <Banner tone={banner.tone} title={banner.title}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
            <span>{banner.message}</span>
            <Button variant="quiet" onClick={() => setBanner(null)} style={{ padding: "2px 8px" }}>
              Dismiss
            </Button>
          </div>
        </Banner>
      )}

      {/* Load Error */}
      {loadError && (
        <Banner tone="danger" title="Failed to load polling jobs">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
            <span>{loadError}</span>
            <Button variant="secondary" onClick={() => void fetchJobs()}>
              Retry
            </Button>
          </div>
        </Banner>
      )}

      {/* Create / Edit Job Form Panel */}
      {formOpen && (
        <Panel
          title={editingJobId ? `Edit Polling Job (${editingJobId})` : "Create New Polling Job"}
          actions={
            <Button variant="quiet" onClick={closeForm} disabled={isSaving}>
              Cancel
            </Button>
          }
        >
          <form onSubmit={handleSaveJob} style={{ display: "grid", gap: 16 }}>
            {formError && <Banner tone="danger">{formError}</Banner>}

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                gap: 16,
              }}
            >
              <Field
                label="App Type"
                hint={editingJobId !== null ? "Locked while editing existing job" : undefined}
              >
                {(id) => (
                  <Select
                    id={id}
                    value={selectedAppType}
                    onChange={setSelectedAppType}
                    options={APP_TYPE_PRESETS}
                    disabled={editingJobId !== null || isReadOnlyRole}
                  />
                )}
              </Field>

              {selectedAppType === "__CUSTOM__" && (
                <Field
                  label="Custom App Type Identifier"
                  hint={
                    editingJobId !== null
                      ? "Locked while editing existing job"
                      : "Uppercase identifier, e.g. MY_ERP_FEED"
                  }
                >
                  {(id, describedBy) => (
                    <TextInput
                      id={id}
                      aria-describedby={describedBy}
                      value={customAppType}
                      onChange={(e) => setCustomAppType(e.target.value)}
                      placeholder="CUSTOM_PROVIDER_ID"
                      disabled={editingJobId !== null || isReadOnlyRole}
                      readOnly={editingJobId !== null || isReadOnlyRole}
                      required
                    />
                  )}
                </Field>
              )}

              <Field label="Cron Schedule Expression" hint="Standard 5-field cron (e.g. */15 * * * *)">
                {(id, describedBy) => (
                  <TextInput
                    id={id}
                    aria-describedby={describedBy}
                    value={cronExpr}
                    onChange={(e) => setCronExpr(e.target.value)}
                    placeholder="*/15 * * * *"
                    disabled={isReadOnlyRole}
                    required
                  />
                )}
              </Field>

              <Field label="Interval (Seconds)" hint="Minimum 30 seconds">
                {(id, describedBy) => (
                  <TextInput
                    id={id}
                    aria-describedby={describedBy}
                    type="number"
                    min={30}
                    step={1}
                    value={intervalSecondsInput}
                    onChange={(e) => setIntervalSecondsInput(e.target.value)}
                    disabled={isReadOnlyRole}
                    required
                  />
                )}
              </Field>
            </div>

            {/* Quick Interval Presets */}
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span style={{ fontSize: "0.8rem", color: "var(--ink-3)" }}>Quick Presets:</span>
              {INTERVAL_PRESETS.map((preset) => {
                const isSelected = Number(intervalSecondsInput) === preset.seconds;
                return (
                  <Button
                    key={preset.label}
                    type="button"
                    variant={isSelected ? "primary" : "secondary"}
                    disabled={isReadOnlyRole}
                    onClick={() => {
                      setIntervalSecondsInput(String(preset.seconds));
                      setCronExpr(preset.cron);
                    }}
                  >
                    {preset.label}
                  </Button>
                );
              })}
            </div>

            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 12,
                paddingTop: 12,
                borderTop: "1px solid var(--rule)",
              }}
            >
              <Switch
                checked={enabledInput}
                onChange={setEnabledInput}
                disabled={isReadOnlyRole}
                label={enabledInput ? "Job Enabled (Runs on Schedule)" : "Job Paused (Disabled)"}
              />

              <div style={{ display: "flex", gap: 10 }}>
                <Button type="button" variant="quiet" onClick={closeForm} disabled={isSaving}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" loading={isSaving} disabled={isReadOnlyRole}>
                  {editingJobId ? "Save Changes" : "Create Job"}
                </Button>
              </div>
            </div>
          </form>
        </Panel>
      )}

      {/* Polling Jobs Table */}
      <Panel
        title={`Scheduled Polling Jobs (${jobs.length})`}
        actions={
          <Badge tone={activeCount > 0 ? "auto" : "neutral"}>
            {activeCount} Active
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
            rows={jobs}
            rowKey={(job) => job.jobId}
            empty={
              <EmptyState
                title="No polling jobs scheduled"
                action={
                  <Button variant="primary" disabled={isReadOnlyRole} onClick={openCreateForm}>
                    New Polling Job
                  </Button>
                }
              >
                <p className="bz-faint" style={{ margin: "6px 0 0", fontSize: "var(--fs-0)" }}>
                  Create a background polling job to automatically ingest bills, transactions, and ledger updates.
                </p>
              </EmptyState>
            }
          />
        )}
      </Panel>
    </div>
  );
}

export default PollingSchedulerView;
