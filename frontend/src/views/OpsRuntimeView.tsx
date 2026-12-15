import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Clock,
  PauseCircle,
  Play,
  PlayCircle,
  Radio,
  RefreshCw,
  Server,
} from "lucide-react";
import {
  getDaemonStatus,
  refreshDaemonListener,
  runDaemonSchedulerTick,
  toggleDaemonScheduler,
  type DaemonStatusResponse,
  type RunSchedulerTickResponse,
} from "../api/opsPhase5Api";
import { useAuth } from "../context/AuthContext";
import { useTreasury } from "../context/TreasuryContext";
import {
  Badge,
  Banner,
  Button,
  CopyChip,
  EmptyState,
  Panel,
  Skeleton,
  Switch,
  type Tone,
} from "../primitives";

const DAEMON_CONTROL_ROLES = new Set([
  "OWNER",
  "ADMIN",
  "TREASURY_MANAGER",
  "MASTER_ADMIN",
]);

function formatUptime(totalSeconds: number | null | undefined): string {
  if (typeof totalSeconds !== "number" || !Number.isFinite(totalSeconds) || totalSeconds < 0) {
    return "—";
  }
  const s = Math.floor(totalSeconds);
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0 || days > 0) parts.push(`${hours}h`);
  if (mins > 0 || hours > 0 || days > 0) parts.push(`${mins}m`);
  parts.push(`${secs}s`);
  return parts.join(" ");
}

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

function formatDuration(seconds: number | null | undefined): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return "—";
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) {
    const m = Math.floor(seconds / 60);
    const rem = seconds % 60;
    return rem === 0 ? `${m}m` : `${m}m ${rem}s`;
  }
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

function formatCountdown(
  nextRunAt: string | null | undefined,
  nowMs: number,
  enabled: boolean
): string {
  if (!enabled) return "Paused";
  if (!nextRunAt) return "Not scheduled";
  const target = new Date(nextRunAt).getTime();
  if (Number.isNaN(target)) return "—";
  const diffSec = Math.ceil((target - nowMs) / 1000);
  if (diffSec <= 0) return "Due now";
  return `in ${formatUptime(diffSec)}`;
}

export function OpsRuntimeView() {
  const auth = useAuth();
  const { currentUser } = useTreasury();

  const authRole = (auth.role || "").trim().toUpperCase();
  const memberRole = (currentUser?.role || "").trim().toUpperCase();
  const effectiveRole = auth.demoMode ? memberRole || authRole : authRole || memberRole;
  const canControlDaemon = DAEMON_CONTROL_ROLES.has(effectiveRole);

  const [status, setStatus] = useState<DaemonStatusResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState<boolean>(false);
  const [lastFetchedAt, setLastFetchedAt] = useState<string | null>(null);

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [addressesExpanded, setAddressesExpanded] = useState<boolean>(false);

  const [togglingScheduler, setTogglingScheduler] = useState<boolean>(false);
  const [tickingNow, setTickingNow] = useState<boolean>(false);
  const [reloadingListener, setReloadingListener] = useState<boolean>(false);
  const [lastTickResult, setLastTickResult] = useState<RunSchedulerTickResponse | null>(null);

  const [feedback, setFeedback] = useState<{
    tone: Tone;
    title: string;
    detail: string;
  } | null>(null);

  const fetchStatus = useCallback(async (isInitial = false) => {
    if (isInitial) {
      setLoading(true);
    } else {
      setRefreshing(true);
    }
    setError(null);

    const res = await getDaemonStatus();
    if (res.success && res.data && typeof res.data.isRunning === "boolean") {
      setStatus(res.data);
      setLastFetchedAt(new Date().toISOString());
    } else {
      setError(res.error || "Failed to load daemon & runtime telemetry.");
    }

    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    void fetchStatus(true);
  }, [fetchStatus]);

  useEffect(() => {
    if (!autoRefresh) return;
    const id = window.setInterval(() => {
      void fetchStatus(false);
    }, 10_000);
    return () => window.clearInterval(id);
  }, [autoRefresh, fetchStatus]);

  useEffect(() => {
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  const handleToggleScheduler = async () => {
    if (!canControlDaemon || !status) return;
    setFeedback(null);
    setTogglingScheduler(true);

    const nextEnabled = !status.scheduler.enabled;
    const res = await toggleDaemonScheduler(nextEnabled);
    setTogglingScheduler(false);

    if (res.success && res.data?.scheduler) {
      setStatus((prev) =>
        prev
          ? {
              ...prev,
              daemonAttached: res.data!.daemonAttached ?? prev.daemonAttached,
              scheduler: res.data!.scheduler,
            }
          : prev
      );
      setFeedback({
        tone: res.data.scheduler.enabled ? "auto" : "gate",
        title: res.data.scheduler.enabled ? "Autonomous Scheduler Enabled" : "Autonomous Scheduler Paused",
        detail: res.data.scheduler.enabled
          ? `Scheduler is active with a ${res.data.scheduler.intervalSeconds}s cadence.`
          : "Autonomous background ticks are paused until re-enabled.",
      });
    } else {
      setFeedback({
        tone: "danger",
        title: "Scheduler Toggle Failed",
        detail: res.error || "Unable to update scheduler state.",
      });
    }
  };

  const handleRunTickNow = async () => {
    if (!canControlDaemon) return;
    setFeedback(null);
    setTickingNow(true);

    const res = await runDaemonSchedulerTick();
    setTickingNow(false);

    if (res.success && res.data) {
      setLastTickResult(res.data);
      const { summary, executedAt } = res.data;
      setFeedback({
        tone: "auto",
        title: "Scheduler Tick Executed",
        detail: `Polled ${summary?.polledJobs ?? 0} jobs, discovered ${summary?.discoveredLiabilities ?? 0} liabilities, settled ${summary?.settledDisbursals ?? 0} disbursals at ${formatDateTime(executedAt)}.`,
      });
      await fetchStatus(false);
    } else {
      setFeedback({
        tone: "danger",
        title: "Manual Tick Failed",
        detail: res.error || "Failed to execute scheduler tick.",
      });
    }
  };

  const handleReloadListener = async () => {
    if (!canControlDaemon) return;
    setFeedback(null);
    setReloadingListener(true);

    const res = await refreshDaemonListener();
    setReloadingListener(false);

    if (res.success && res.data) {
      setStatus((prev) =>
        prev
          ? {
              ...prev,
              blockchainListener: {
                ...prev.blockchainListener,
                watchedAccountsCount: res.data!.watchedAccountsCount,
                watchedAddresses: Array.isArray(res.data!.watchedAddresses)
                  ? res.data!.watchedAddresses
                  : prev.blockchainListener.watchedAddresses,
              },
            }
          : prev
      );
      setFeedback({
        tone: "info",
        title: "Watched Accounts Reloaded",
        detail: `ArcEventListener is now watching ${res.data.watchedAccountsCount} unique address(es) across ${res.data.accountCount} account(s).`,
      });
    } else {
      setFeedback({
        tone: "danger",
        title: "Listener Refresh Failed",
        detail: res.error || "Unable to reload watched accounts on ArcEventListener.",
      });
    }
  };

  const watchedAddresses = status?.blockchainListener?.watchedAddresses ?? [];
  const visibleAddresses = addressesExpanded ? watchedAddresses : watchedAddresses.slice(0, 4);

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
            Operations Runtime &amp; Daemon
          </h1>
          <p className="bz-muted" style={{ margin: "4px 0 0", fontSize: "var(--fs-0)" }}>
            Live runtime telemetry for the API server, ArcEventListener on-chain indexer, and
            autonomous treasury scheduler.
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
          <Switch
            checked={autoRefresh}
            onChange={setAutoRefresh}
            label="Auto-refresh (10s)"
          />
          <Button
            variant="secondary"
            loading={refreshing}
            onClick={() => void fetchStatus(false)}
          >
            <RefreshCw size={15} />
            Refresh
          </Button>
        </div>
      </div>

      {!canControlDaemon && (
        <Banner tone="gate" title="Read-Only Runtime Access">
          Your active role (<strong>{effectiveRole || "UNASSIGNED"}</strong>) can inspect daemon
          telemetry, but mutating controls require <strong>OWNER</strong>, <strong>ADMIN</strong>,{" "}
          <strong>TREASURY_MANAGER</strong>, or <strong>MASTER_ADMIN</strong>.
        </Banner>
      )}

      {error && (
        <Banner tone="danger" title="Runtime Telemetry Unavailable">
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
            <Button variant="secondary" onClick={() => void fetchStatus(false)}>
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
        <div className="bz-grid">
          <Panel title="API Server Runtime">
            <div style={{ display: "grid", gap: 10 }}>
              <Skeleton h={20} w="60%" />
              <Skeleton h={16} />
              <Skeleton h={16} />
              <Skeleton h={16} w="80%" />
            </div>
          </Panel>
          <Panel title="Blockchain Listener (ArcEventListener)">
            <div style={{ display: "grid", gap: 10 }}>
              <Skeleton h={20} w="55%" />
              <Skeleton h={16} />
              <Skeleton h={16} />
              <Skeleton h={36} />
            </div>
          </Panel>
          <Panel title="Autonomous Scheduler">
            <div style={{ display: "grid", gap: 10 }}>
              <Skeleton h={20} w="50%" />
              <Skeleton h={16} />
              <Skeleton h={16} />
              <Skeleton h={36} />
            </div>
          </Panel>
        </div>
      ) : !status ? (
        <Panel title="Operations Runtime">
          <EmptyState
            title="No runtime telemetry returned"
            action={
              <Button variant="secondary" onClick={() => void fetchStatus(true)}>
                Retry Fetch
              </Button>
            }
          >
            Unable to retrieve daemon status from the backend server.
          </EmptyState>
        </Panel>
      ) : (
        <div style={{ display: "grid", gap: 16 }}>
          {/* Panel 1: API Server Runtime */}
          <Panel
            title={
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                <Server size={18} />
                API Server Runtime
              </span>
            }
            actions={
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <Badge tone={status.isRunning ? "auto" : "danger"}>
                  {status.isRunning ? "Online" : "Stopped"}
                </Badge>
                <Badge tone={status.daemonAttached ? "auto" : "gate"} hollow>
                  {status.daemonAttached ? "Full Daemon" : "HTTP Server Standalone"}
                </Badge>
              </div>
            }
          >
            <div
              style={{
                display: "grid",
                gap: 16,
                gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
              }}
            >
              <div className="bz-stat">
                <span className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
                  Process Uptime
                </span>
                <strong className="bz-fig" style={{ fontSize: "var(--fs-3)", color: "var(--ink)" }}>
                  {formatUptime(status.uptimeSeconds)}
                </strong>
              </div>

              <div className="bz-stat">
                <span className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
                  Started At
                </span>
                <strong style={{ fontSize: "var(--fs-1)", color: "var(--ink)" }}>
                  {formatDateTime(status.startedAt)}
                </strong>
              </div>

              <div className="bz-stat">
                <span className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
                  Runtime Topology
                </span>
                <strong style={{ fontSize: "var(--fs-1)", color: "var(--ink)" }}>
                  {status.daemonAttached
                    ? "Attached TreasuryDaemon + Ingress"
                    : "HTTP Server Standalone"}
                </strong>
              </div>

              <div className="bz-stat">
                <span className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
                  Last Telemetry Sync
                </span>
                <strong style={{ fontSize: "var(--fs-1)", color: "var(--ink)" }}>
                  {formatDateTime(lastFetchedAt)}
                </strong>
              </div>
            </div>

            {!status.daemonAttached && (
              <div style={{ marginTop: 14 }}>
                <Banner tone="info" title="Standalone HTTP Mode">
                  The HTTP ingress server is running without an attached background daemon loop.
                  Manual ticks and listener reloads remain available on demand.
                </Banner>
              </div>
            )}
          </Panel>

          <div
            style={{
              display: "grid",
              gap: 16,
              gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))",
            }}
          >
            {/* Panel 2: Blockchain Listener (ArcEventListener) */}
            <Panel
              title={
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <Radio size={18} />
                  Blockchain Listener (ArcEventListener)
                </span>
              }
              actions={
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <Badge tone={status.blockchainListener.running ? "auto" : "danger"}>
                    {status.blockchainListener.running ? "Running" : "Stopped"}
                  </Badge>
                  <Badge tone={status.blockchainListener.active ? "info" : "gate"} hollow>
                    {status.blockchainListener.active ? "Active" : "Standby"}
                  </Badge>
                </div>
              }
            >
              <dl className="bz-kv" style={{ marginBottom: 16 }}>
                <dt>Latest Indexed Block</dt>
                <dd className="bz-hash">
                  {status.blockchainListener.latestBlock !== null &&
                  status.blockchainListener.latestBlock !== undefined
                    ? `#${status.blockchainListener.latestBlock.toLocaleString()}`
                    : "—"}
                </dd>

                <dt>Watched Accounts</dt>
                <dd>{status.blockchainListener.watchedAccountsCount.toLocaleString()}</dd>

                <dt>Queued Events</dt>
                <dd>{status.blockchainListener.queuedEventsCount.toLocaleString()}</dd>

                <dt>Last Poll Timestamp</dt>
                <dd>{formatDateTime(status.blockchainListener.lastPollAt)}</dd>
              </dl>

              <div
                style={{
                  borderTop: "1px solid var(--rule)",
                  paddingTop: 12,
                  marginBottom: 16,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginBottom: 8,
                    gap: 8,
                  }}
                >
                  <span style={{ fontWeight: 600, fontSize: "var(--fs-0)", color: "var(--ink)" }}>
                    Watched Addresses ({watchedAddresses.length})
                  </span>
                  {watchedAddresses.length > 4 && (
                    <Button
                      variant="quiet"
                      onClick={() => setAddressesExpanded((v) => !v)}
                      style={{ padding: "4px 8px", fontSize: "var(--fs-0)" }}
                    >
                      {addressesExpanded ? (
                        <>
                          <ChevronUp size={14} /> Collapse
                        </>
                      ) : (
                        <>
                          <ChevronDown size={14} /> Show All ({watchedAddresses.length})
                        </>
                      )}
                    </Button>
                  )}
                </div>

                {watchedAddresses.length === 0 ? (
                  <EmptyState title="No watched addresses">
                    No active treasury account addresses are currently registered with the
                    listener.
                  </EmptyState>
                ) : (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    {visibleAddresses.map((addr) => (
                      <CopyChip key={addr} value={addr} label="watched address" />
                    ))}
                  </div>
                )}
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <Button
                  variant="secondary"
                  disabled={!canControlDaemon}
                  loading={reloadingListener}
                  onClick={() => void handleReloadListener()}
                >
                  <RefreshCw size={15} />
                  Reload Watched Accounts
                </Button>
              </div>
            </Panel>

            {/* Panel 3: Autonomous Scheduler */}
            <Panel
              title={
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <Clock size={18} />
                  Autonomous Scheduler
                </span>
              }
              actions={
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <Badge
                    tone={
                      status.scheduler.enabled
                        ? status.scheduler.running
                          ? "auto"
                          : "info"
                        : "gate"
                    }
                  >
                    {status.scheduler.enabled
                      ? status.scheduler.running
                        ? "Running"
                        : "Enabled"
                      : "Paused"}
                  </Badge>
                </div>
              }
            >
              <dl className="bz-kv" style={{ marginBottom: 16 }}>
                <dt>Cadence Interval</dt>
                <dd>
                  {formatDuration(status.scheduler.intervalSeconds)} (
                  {status.scheduler.intervalSeconds}s)
                </dd>

                <dt>Next Scheduled Tick</dt>
                <dd>
                  <span style={{ fontWeight: 600 }}>
                    {formatCountdown(status.scheduler.nextRunAt, nowMs, status.scheduler.enabled)}
                  </span>
                  {status.scheduler.nextRunAt && status.scheduler.enabled && (
                    <span className="bz-muted" style={{ marginLeft: 8, fontSize: "var(--fs-0)" }}>
                      ({formatDateTime(status.scheduler.nextRunAt)})
                    </span>
                  )}
                </dd>

                <dt>Last Tick Executed</dt>
                <dd>{formatDateTime(status.scheduler.lastTickAt)}</dd>

                <dt>Cumulative Tick Count</dt>
                <dd>{status.scheduler.tickCount.toLocaleString()}</dd>
              </dl>

              {lastTickResult && (
                <div
                  style={{
                    background: "var(--sunken)",
                    border: "1px solid var(--rule)",
                    borderRadius: "var(--r-ctl)",
                    padding: 12,
                    marginBottom: 16,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 8,
                      marginBottom: 8,
                    }}
                  >
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                        fontWeight: 600,
                        fontSize: "var(--fs-0)",
                        color: "var(--ink)",
                      }}
                    >
                      <Activity size={14} />
                      Last Manual Tick Summary
                    </span>
                    <span className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
                      {formatDateTime(lastTickResult.executedAt)}
                      {lastTickResult.summary?.mode ? ` · ${lastTickResult.summary.mode}` : ""}
                    </span>
                  </div>
                  <dl className="bz-kv">
                    <dt>Polled Jobs</dt>
                    <dd>{lastTickResult.summary?.polledJobs ?? 0}</dd>
                    <dt>Discovered Liabilities</dt>
                    <dd>{lastTickResult.summary?.discoveredLiabilities ?? 0}</dd>
                    <dt>Settled Disbursals</dt>
                    <dd>{lastTickResult.summary?.settledDisbursals ?? 0}</dd>
                  </dl>
                </div>
              )}

              <div
                style={{
                  display: "flex",
                  justifyContent: "flex-end",
                  flexWrap: "wrap",
                  gap: 10,
                  borderTop: "1px solid var(--rule)",
                  paddingTop: 12,
                }}
              >
                <Button
                  variant="secondary"
                  disabled={!canControlDaemon}
                  loading={togglingScheduler}
                  onClick={() => void handleToggleScheduler()}
                >
                  {status.scheduler.enabled ? (
                    <>
                      <PauseCircle size={15} />
                      Pause Scheduler
                    </>
                  ) : (
                    <>
                      <PlayCircle size={15} />
                      Enable Scheduler
                    </>
                  )}
                </Button>

                <Button
                  variant="primary"
                  disabled={!canControlDaemon}
                  loading={tickingNow}
                  onClick={() => void handleRunTickNow()}
                >
                  <Play size={15} />
                  Run Tick Now
                </Button>
              </div>
            </Panel>
          </div>
        </div>
      )}
    </div>
  );
}
