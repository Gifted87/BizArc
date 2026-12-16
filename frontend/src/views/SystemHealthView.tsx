import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  Cpu,
  Database,
  ExternalLink,
  Globe,
  RefreshCw,
  ShieldAlert,
  Wifi,
} from "lucide-react";
import {
  getHealthCheck,
  getSystemNetwork,
  type HealthCheckDto,
  type HealthCheckItemDto,
  type SystemNetworkDto,
} from "../api/opsPhase5Api";
import { useTreasury } from "../context/TreasuryContext";
import {
  Badge,
  Banner,
  Button,
  CopyChip,
  EmptyState,
  Panel,
  Skeleton,
  type Tone,
} from "../primitives";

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
  if (!iso) return "—";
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

function isCheckEntryHealthy(entry: unknown): boolean | null {
  if (typeof entry === "boolean") return entry;
  if (typeof entry === "string") {
    const upper = entry.trim().toUpperCase();
    if (["OK", "UP", "HEALTHY", "CONNECTED", "READY", "PASS"].includes(upper)) return true;
    if (["FAIL", "FAILED", "DOWN", "ERROR", "UNHEALTHY", "DISCONNECTED"].includes(upper)) {
      return false;
    }
    return null;
  }
  if (entry && typeof entry === "object") {
    const item = entry as HealthCheckItemDto;
    if (typeof item.ok === "boolean") return item.ok;
    if (typeof item.status === "string") return isCheckEntryHealthy(item.status);
  }
  return null;
}

function extractCheckLatency(entry: unknown): number | null {
  if (entry && typeof entry === "object") {
    const latency = (entry as HealthCheckItemDto).latencyMs;
    if (typeof latency === "number" && Number.isFinite(latency)) {
      return latency;
    }
  }
  return null;
}

function resolveDbStatus(health: HealthCheckDto | null, network: SystemNetworkDto | null) {
  const healthDbEntry =
    health?.checks?.database ??
    health?.checks?.db ??
    health?.checks?.postgres ??
    health?.db ??
    health?.dependencies?.database;

  const ok =
    typeof network?.dbOk === "boolean"
      ? network.dbOk
      : isCheckEntryHealthy(healthDbEntry);

  const latencyMs =
    typeof network?.dbLatencyMs === "number"
      ? network.dbLatencyMs
      : extractCheckLatency(healthDbEntry);

  const error =
    healthDbEntry && typeof healthDbEntry === "object" && typeof (healthDbEntry as HealthCheckItemDto).error === "string"
      ? (healthDbEntry as HealthCheckItemDto).error
      : undefined;

  return {
    ok,
    latencyMs,
    error,
    label: ok === true ? "Connected (SELECT 1 OK)" : ok === false ? "Unreachable" : "Unknown",
    tone: (ok === true ? "auto" : ok === false ? "danger" : "neutral") as Tone,
  };
}

function resolveRpcStatus(health: HealthCheckDto | null, network: SystemNetworkDto | null) {
  const healthRpcEntry =
    health?.checks?.rpc ??
    health?.checks?.arcRpc ??
    health?.checks?.blockchainRpc ??
    health?.dependencies?.blockchainRpc;

  const ok =
    typeof network?.rpcOk === "boolean"
      ? network.rpcOk
      : isCheckEntryHealthy(healthRpcEntry);

  const latencyMs =
    typeof network?.rpcLatencyMs === "number"
      ? network.rpcLatencyMs
      : extractCheckLatency(healthRpcEntry);

  const latestBlock =
    typeof network?.latestBlock === "number" ? network.latestBlock : null;

  return {
    ok,
    latencyMs,
    latestBlock,
    label: ok === true ? "Connected" : ok === false ? "Unreachable" : "Unknown",
    tone: (ok === true ? "auto" : ok === false ? "danger" : "neutral") as Tone,
  };
}

function resolveCircuitBreaker(
  health: HealthCheckDto | null,
  trippedFromContext: boolean,
  reasonFromContext?: string
) {
  const cb = health?.circuitBreaker;
  let healthTripped = false;
  let healthReason: string | undefined;

  if (typeof cb === "boolean") {
    healthTripped = cb;
  } else if (cb && typeof cb === "object") {
    healthTripped = Boolean(
      cb.tripped ?? cb.active ?? (typeof cb.status === "string" && cb.status.toUpperCase() === "HALTED")
    );
    if (typeof cb.reason === "string" && cb.reason.trim()) {
      healthReason = cb.reason;
    }
  }

  const tripped = trippedFromContext || healthTripped;
  return {
    tripped,
    reason: reasonFromContext || healthReason,
    label: tripped ? "TRIPPED (HALTED)" : "ARMED",
    tone: (tripped ? "danger" : "auto") as Tone,
  };
}

function resolveOverallStatus(
  health: HealthCheckDto | null,
  dbOk: boolean | null,
  rpcOk: boolean | null,
  breakerTripped: boolean
): { label: string; tone: Tone } {
  if (breakerTripped) {
    return { label: "DEGRADED (BREAKER TRIPPED)", tone: "danger" };
  }
  if (typeof health?.status === "string") {
    const upper = health.status.trim().toUpperCase();
    if (upper === "HEALTHY" || upper === "OK") {
      if (dbOk === false || rpcOk === false) {
        return { label: "DEGRADED", tone: "gate" };
      }
      return { label: upper, tone: "auto" };
    }
    if (upper === "DEGRADED") {
      return { label: "DEGRADED", tone: "gate" };
    }
    return { label: upper, tone: "danger" };
  }
  if (typeof health?.ok === "boolean") {
    if (health.ok && dbOk !== false && rpcOk !== false) {
      return { label: "HEALTHY", tone: "auto" };
    }
    return { label: health.ok ? "DEGRADED" : "UNHEALTHY", tone: health.ok ? "gate" : "danger" };
  }
  if (dbOk === true && rpcOk === true) return { label: "HEALTHY", tone: "auto" };
  if (dbOk === false || rpcOk === false) return { label: "DEGRADED", tone: "gate" };
  return { label: "UNKNOWN", tone: "neutral" };
}

function sseTone(status: string): Tone {
  switch (status) {
    case "connected":
      return "auto";
    case "connecting":
      return "info";
    case "disconnected":
      return "gate";
    default:
      return "danger";
  }
}

export function SystemHealthView() {
  const { sseStatus, llmMode, llmConfigured, llmSimulationAllowed, circuitBreakerTripped, circuitBreakerReason } = useTreasury();

  const [health, setHealth] = useState<HealthCheckDto | null>(null);
  const [network, setNetwork] = useState<SystemNetworkDto | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [runningDiagnostics, setRunningDiagnostics] = useState<boolean>(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [lastCheckedAt, setLastCheckedAt] = useState<string | null>(null);

  const runDiagnostics = useCallback(async (isInitial = false) => {
    if (isInitial) {
      setLoading(true);
    } else {
      setRunningDiagnostics(true);
    }

    const [healthRes, networkRes] = await Promise.all([
      getHealthCheck(),
      getSystemNetwork(),
    ]);

    const nextErrors: string[] = [];

    if (healthRes.success && healthRes.data) {
      setHealth(healthRes.data);
    } else {
      setHealth(null);
      nextErrors.push(`/health: ${healthRes.error || "Health check failed"}`);
    }

    if (networkRes.success && networkRes.data && networkRes.data.name) {
      setNetwork(networkRes.data);
    } else {
      setNetwork(null);
      nextErrors.push(`/api/system/network: ${networkRes.error || "Network diagnostics failed"}`);
    }

    setErrors(nextErrors);
    setLastCheckedAt(
      networkRes.data?.checkedAt || healthRes.data?.timestamp || new Date().toISOString()
    );
    setLoading(false);
    setRunningDiagnostics(false);
  }, []);

  useEffect(() => {
    void runDiagnostics(true);
  }, [runDiagnostics]);

  const dbStatus = resolveDbStatus(health, network);
  const rpcStatus = resolveRpcStatus(health, network);
  const breakerStatus = resolveCircuitBreaker(
    health,
    circuitBreakerTripped,
    circuitBreakerReason
  );
  const overall = resolveOverallStatus(
    health,
    dbStatus.ok,
    rpcStatus.ok,
    breakerStatus.tripped
  );
  const uptimeSeconds = health?.uptimeSeconds ?? health?.uptime ?? null;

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
            System Network &amp; Health Diagnostics
          </h1>
          <p className="bz-muted" style={{ margin: "4px 0 0", fontSize: "var(--fs-0)" }}>
            Live health probes for PostgreSQL, Arc L1 Testnet RPC, SSE telemetry bridge, AI
            inference runtime, and safety circuit breakers.
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <span className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
            Last checked: {formatDateTime(lastCheckedAt)}
          </span>
          <Button
            variant="primary"
            loading={runningDiagnostics}
            onClick={() => void runDiagnostics(false)}
          >
            <RefreshCw size={15} />
            Re-run Diagnostics
          </Button>
        </div>
      </div>

      {errors.length > 0 && (
        <Banner tone="danger" title="Diagnostic Probe Warning">
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {errors.map((err) => (
              <li key={err}>{err}</li>
            ))}
          </ul>
        </Banner>
      )}

      {breakerStatus.tripped && (
        <Banner tone="danger" title="Emergency Circuit Breaker Tripped">
          {breakerStatus.reason ||
            "Autonomous treasury operations are currently halted by the system circuit breaker."}
        </Banner>
      )}

      {loading ? (
        <div className="bz-grid">
          <Panel title="Overall Service Health">
            <div style={{ display: "grid", gap: 10 }}>
              <Skeleton h={24} w="50%" />
              <Skeleton h={16} />
              <Skeleton h={16} />
            </div>
          </Panel>
          <Panel title="PostgreSQL Database">
            <div style={{ display: "grid", gap: 10 }}>
              <Skeleton h={24} w="60%" />
              <Skeleton h={16} />
              <Skeleton h={16} />
            </div>
          </Panel>
          <Panel title="Arc Testnet Network & RPC">
            <div style={{ display: "grid", gap: 10 }}>
              <Skeleton h={24} w="55%" />
              <Skeleton h={16} />
              <Skeleton h={16} />
            </div>
          </Panel>
        </div>
      ) : !health && !network ? (
        <Panel title="Diagnostics">
          <EmptyState
            title="Diagnostics unavailable"
            action={
              <Button variant="secondary" onClick={() => void runDiagnostics(false)}>
                Re-run Diagnostics
              </Button>
            }
          >
            Both /health and /api/system/network failed to respond.
          </EmptyState>
        </Panel>
      ) : (
        <div style={{ display: "grid", gap: 16 }}>
          {/* Top Summary Grid */}
          <div className="bz-grid">
            {/* Overall Health & Uptime */}
            <Panel
              title={
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <Activity size={18} />
                  API Service Health
                </span>
              }
              actions={<Badge tone={overall.tone}>{overall.label}</Badge>}
            >
              <dl className="bz-kv">
                <dt>Server Uptime</dt>
                <dd className="bz-fig" style={{ fontWeight: 600 }}>
                  {formatUptime(uptimeSeconds)}
                </dd>

                <dt>Diagnostic Timestamp</dt>
                <dd>{formatDateTime(health?.timestamp ?? lastCheckedAt)}</dd>

                <dt>Circuit Breaker</dt>
                <dd>
                  <Badge tone={breakerStatus.tone}>{breakerStatus.label}</Badge>
                </dd>
              </dl>
            </Panel>

            {/* PostgreSQL Database */}
            <Panel
              title={
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <Database size={18} />
                  PostgreSQL (SELECT 1)
                </span>
              }
              actions={<Badge tone={dbStatus.tone}>{dbStatus.label}</Badge>}
            >
              <dl className="bz-kv">
                <dt>Probe Status</dt>
                <dd>{dbStatus.ok === true ? "PASS" : dbStatus.ok === false ? "FAIL" : "—"}</dd>

                <dt>Query Latency</dt>
                <dd className="bz-fig" style={{ fontWeight: 600 }}>
                  {dbStatus.latencyMs !== null ? `${dbStatus.latencyMs} ms` : "—"}
                </dd>

                <dt>Health Check Source</dt>
                <dd className="bz-muted">SELECT 1 probe</dd>
              </dl>
              {dbStatus.error && (
                <div style={{ marginTop: 10 }}>
                  <Banner tone="danger" title="Database Error">
                    {dbStatus.error}
                  </Banner>
                </div>
              )}
            </Panel>

            {/* Realtime Telemetry, LLM Mode & Circuit Breaker */}
            <Panel
              title={
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <Wifi size={18} />
                  Runtime Subsystems
                </span>
              }
              actions={
                <Badge tone={sseTone(sseStatus)}>SSE: {sseStatus.toUpperCase()}</Badge>
              }
            >
              <dl className="bz-kv">
                <dt>SSE Event Bridge</dt>
                <dd>
                  <Badge tone={sseTone(sseStatus)}>{sseStatus.toUpperCase()}</Badge>
                </dd>

                <dt>Swarm LLM Mode</dt>
                <dd>
                  <Badge
                    tone={
                      llmSimulationAllowed && llmMode === "simulated"
                        ? "info"
                        : llmConfigured
                        ? "auto"
                        : "gate"
                    }
                  >
                    <Cpu size={12} />
                    {llmSimulationAllowed && llmMode === "simulated"
                      ? "SIMULATED (DEMO)"
                      : llmConfigured
                      ? "LIVE"
                      : "SETUP REQUIRED"}
                  </Badge>
                </dd>

                <dt>Safety Circuit Breaker</dt>
                <dd>
                  <Badge tone={breakerStatus.tone}>
                    <ShieldAlert size={12} />
                    {breakerStatus.label}
                  </Badge>
                </dd>
              </dl>
            </Panel>
          </div>

          {/* Arc Testnet Network & RPC Diagnostics */}
          <Panel
            title={
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                <Globe size={18} />
                Arc L1 Network &amp; RPC Diagnostics
              </span>
            }
            actions={
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <Badge tone={rpcStatus.tone}>{`RPC: ${rpcStatus.label}`}</Badge>
                {network?.explorerUrl && (
                  <a
                    href={network.explorerUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="bz-btn"
                    data-v="secondary"
                    style={{ textDecoration: "none", padding: "6px 12px", fontSize: "var(--fs-0)" }}
                  >
                    Explorer <ExternalLink size={13} />
                  </a>
                )}
              </div>
            }
          >
            {!network ? (
              <EmptyState title="Network telemetry unavailable">
                /api/system/network did not return blockchain network metadata.
              </EmptyState>
            ) : (
              <div
                style={{
                  display: "grid",
                  gap: 16,
                  gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
                }}
              >
                <dl className="bz-kv">
                  <dt>Network Name</dt>
                  <dd style={{ fontWeight: 600 }}>{network.name}</dd>

                  <dt>Chain ID</dt>
                  <dd className="bz-hash">{network.chainId}</dd>

                  <dt>RPC Endpoint URL</dt>
                  <dd>
                    <CopyChip value={network.rpcUrl} label="Arc RPC URL" />
                  </dd>

                  <dt>Block Explorer</dt>
                  <dd>
                    <a
                      href={network.explorerUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{
                        color: "var(--info)",
                        textDecoration: "underline",
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                      }}
                    >
                      {network.explorerUrl}
                      <ExternalLink size={12} />
                    </a>
                  </dd>
                </dl>

                <dl className="bz-kv">
                  <dt>USDC Predeploy Address</dt>
                  <dd>
                    {network.usdcPredeploy ? (
                      <CopyChip value={network.usdcPredeploy} label="USDC predeploy address" />
                    ) : (
                      "—"
                    )}
                  </dd>

                  <dt>RPC Roundtrip Latency</dt>
                  <dd className="bz-fig" style={{ fontWeight: 600 }}>
                    {rpcStatus.latencyMs !== null ? `${rpcStatus.latencyMs} ms` : "—"}
                  </dd>

                  <dt>Latest Block Number</dt>
                  <dd className="bz-hash">
                    {rpcStatus.latestBlock !== null
                      ? `#${rpcStatus.latestBlock.toLocaleString()}`
                      : "—"}
                  </dd>

                  <dt>Checked At</dt>
                  <dd>{formatDateTime(network.checkedAt ?? lastCheckedAt)}</dd>
                </dl>
              </div>
            )}
          </Panel>
        </div>
      )}
    </div>
  );
}
