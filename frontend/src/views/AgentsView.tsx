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
  Switch,
  Tabs,
  TextInput,
  type Column,
  type Tone,
} from "../primitives";
import {
  getLlmConfig,
  getSystemHealth,
  listContextSessions,
  listSwarmAgents,
  testLlmConfig,
  updateLlmConfig,
  type ContextSessionDto,
  type LlmConfigDto,
  type LlmMode,
  type LlmTestResponse,
  type SwarmAgentDto,
  type SystemHealthResponse,
} from "../api/swarmPhase5Api";
import { useAuth } from "../context/AuthContext";
import { useTreasury } from "../context/TreasuryContext";

const READ_ONLY_ROLES = new Set(["VIEWER", "AUDITOR", "AUDITOR_VIEWER"]);
const LLM_MUTATION_ROLES = new Set([
  "OWNER",
  "CFO",
  "ADMIN",
  "TREASURY_MANAGER",
  "TREASURY_OFFICER",
  "MASTER_ADMIN",
  "OPERATOR",
]);

const AGENT_STATUS_TONES: Record<string, Tone> = {
  ACTIVE: "auto",
  WORKING: "auto",
  READY: "auto",
  IDLE: "neutral",
  PAUSED: "gate",
  WAITING: "gate",
  BLOCKED: "danger",
  ERROR: "danger",
  OFFLINE: "neutral",
};

const PROVIDER_PRESETS: Array<{ label: string; provider: string; baseUrl: string; model: string }> = [
  {
    label: "OpenAI",
    provider: "openai",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
  },
  {
    label: "Anthropic",
    provider: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    model: "claude-3-5-sonnet-latest",
  },
  {
    label: "Groq",
    provider: "groq",
    baseUrl: "https://api.groq.com/openai/v1",
    model: "llama-3.3-70b-versatile",
  },
  {
    label: "Ollama (Local)",
    provider: "ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "llama3.2",
  },
];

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

function formatUptime(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return "—";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

function normalizeLlmMode(raw?: string | null): LlmMode {
  return (raw || "").trim().toLowerCase() === "live" ? "live" : "simulation";
}

export function AgentsView() {
  const { role, demoMode } = useAuth();
  const { currentUser, refreshData } = useTreasury();

  const resolvedRole = (role || currentUser?.role || "").trim().toUpperCase();
  const isReadOnlyRole = !demoMode && (!resolvedRole || READ_ONLY_ROLES.has(resolvedRole));
  const canMutateLlm = demoMode || LLM_MUTATION_ROLES.has(resolvedRole);

  const [activeTab, setActiveTab] = useState<"agents" | "llm" | "sessions">("agents");

  // Live Swarm Agents
  const [agents, setAgents] = useState<SwarmAgentDto[]>([]);
  const [agentsLoading, setAgentsLoading] = useState<boolean>(true);
  const [agentsError, setAgentsError] = useState<string | null>(null);

  // Live System Health
  const [health, setHealth] = useState<SystemHealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  // LLM Configuration
  const [llmConfig, setLlmConfig] = useState<LlmConfigDto | null>(null);
  const [llmLoading, setLlmLoading] = useState<boolean>(true);
  const [llmError, setLlmError] = useState<string | null>(null);

  const [modeInput, setModeInput] = useState<LlmMode>("live");
  const [providerInput, setProviderInput] = useState<string>("");
  const [modelInput, setModelInput] = useState<string>("");
  const [baseUrlInput, setBaseUrlInput] = useState<string>("");
  const [apiKeyInput, setApiKeyInput] = useState<string>("");
  const [showApiKey, setShowApiKey] = useState<boolean>(false);

  const [savingLlm, setSavingLlm] = useState<boolean>(false);
  const [testingLlm, setTestingLlm] = useState<boolean>(false);
  const [llmFeedback, setLlmFeedback] = useState<{ tone: Tone; title?: string; message: string } | null>(null);
  const [llmTestResult, setLlmTestResult] = useState<LlmTestResponse | null>(null);

  // Context Sessions summary
  const [sessions, setSessions] = useState<ContextSessionDto[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState<boolean>(true);
  const [sessionsError, setSessionsError] = useState<string | null>(null);

  const syncFormFromConfig = useCallback((cfg: LlmConfigDto) => {
    setModeInput(normalizeLlmMode(cfg.mode));
    setProviderInput(cfg.provider || "");
    setModelInput(cfg.model || "");
    setBaseUrlInput(cfg.baseUrl || "");
    // Never prefill plaintext API key
    setApiKeyInput("");
  }, []);

  const loadAll = useCallback(async () => {
    setAgentsLoading(true);
    setLlmLoading(true);
    setSessionsLoading(true);
    setAgentsError(null);
    setLlmError(null);
    setHealthError(null);
    setSessionsError(null);

    const [agentsRes, llmRes, healthRes, sessionsRes] = await Promise.all([
      listSwarmAgents(),
      getLlmConfig(),
      getSystemHealth(),
      listContextSessions(),
    ]);

    if (agentsRes.success && agentsRes.data && Array.isArray(agentsRes.data.agents)) {
      setAgents(agentsRes.data.agents);
    } else {
      setAgents([]);
      setAgentsError(agentsRes.error || "Failed to load swarm agents from backend.");
    }
    setAgentsLoading(false);

    if (llmRes.success && llmRes.data && llmRes.data.config) {
      const cfg = llmRes.data.config;
      setLlmConfig(cfg);
      syncFormFromConfig(cfg);
    } else {
      setLlmConfig(null);
      setLlmError(llmRes.error || "Failed to load LLM engine configuration.");
    }
    setLlmLoading(false);

    if (healthRes.success && healthRes.data) {
      setHealth(healthRes.data);
    } else {
      setHealth(null);
      setHealthError(healthRes.error || "Health probe unavailable.");
    }

    if (sessionsRes.success && sessionsRes.data && Array.isArray(sessionsRes.data.sessions)) {
      setSessions(sessionsRes.data.sessions);
    } else {
      setSessions([]);
      setSessionsError(sessionsRes.error || "Failed to load context sessions.");
    }
    setSessionsLoading(false);
  }, [syncFormFromConfig]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const simulationAllowed = Boolean(llmConfig?.simulationAllowed);

  const handleSaveLlmConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMutateLlm) return;

    setSavingLlm(true);
    setLlmFeedback(null);

    const effectiveSaveMode: LlmMode = simulationAllowed ? modeInput : "live";
    const payload: {
      mode?: LlmMode;
      provider?: string;
      model?: string;
      baseUrl?: string;
      apiKey?: string;
    } = {
      mode: effectiveSaveMode,
      provider: providerInput.trim(),
      model: modelInput.trim(),
      baseUrl: baseUrlInput.trim(),
    };
    if (apiKeyInput.trim().length > 0) {
      payload.apiKey = apiKeyInput.trim();
    }

    const res = await updateLlmConfig(payload);
    setSavingLlm(false);

    if (res.success && res.data && res.data.config) {
      setLlmConfig(res.data.config);
      syncFormFromConfig(res.data.config);
      setLlmFeedback({
        tone: "auto",
        title: "AI Engine Configuration Saved",
        message: `Mode set to ${normalizeLlmMode(res.data.config.mode).toUpperCase()} (${res.data.config.provider || "default"} / ${res.data.config.model || "default"}).`,
      });
      void refreshData();
    } else {
      setLlmFeedback({
        tone: "danger",
        title: "Could Not Save LLM Settings",
        message: res.error || "Failed to update AI engine configuration.",
      });
    }
  };

  const handleTestLlmConnection = async () => {
    if (isReadOnlyRole) return;
    setTestingLlm(true);
    setLlmFeedback(null);
    setLlmTestResult(null);

    const res = await testLlmConfig();
    setTestingLlm(false);

    if (res.success && res.data) {
      setLlmTestResult(res.data);
      setLlmFeedback({
        tone: res.data.ok ? "auto" : "danger",
        title: res.data.ok ? "LLM Connection Verified" : "LLM Connection Test Failed",
        message: `${res.data.message} (${res.data.provider} / ${res.data.model}, ${res.data.latencyMs}ms)`,
      });
    } else {
      setLlmFeedback({
        tone: "danger",
        title: "LLM Test Request Failed",
        message: res.error || "Unable to test LLM connection.",
      });
    }
  };

  const sessionColumns: Column<ContextSessionDto>[] = [
    {
      key: "sessionId",
      header: "Session ID",
      render: (s) => (
        <div style={{ display: "grid", gap: 4 }}>
          <CopyChip value={s.sessionId} label="session id" />
          {s.title && (
            <span className="bz-faint" style={{ fontSize: "0.78rem" }}>
              {s.title}
            </span>
          )}
        </div>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (s) => (
        <Badge tone={s.status === "ACTIVE" ? "auto" : s.status === "COMPACTED" ? "info" : "neutral"}>
          {s.status}
        </Badge>
      ),
    },
    {
      key: "events",
      header: "Events (Uncompacted)",
      align: "r",
      render: (s) => (
        <span className="bz-fig">
          {s.eventCount} <span className="bz-faint">({s.uncompactedCount})</span>
        </span>
      ),
    },
    {
      key: "episodes",
      header: "Episodes",
      align: "r",
      render: (s) => <span className="bz-fig">{s.episodeCount}</span>,
    },
    {
      key: "tokens",
      header: "Est. Tokens",
      align: "r",
      render: (s) => <span className="bz-fig">{s.tokenEstimate.toLocaleString()}</span>,
    },
    {
      key: "lastEventAt",
      header: "Last Activity",
      render: (s) => (
        <span className="bz-muted" style={{ fontSize: "0.82rem" }}>
          {formatDateTime(s.lastEventAt || s.startedAt)}
        </span>
      ),
    },
  ];

  const effectiveMode = llmConfig ? normalizeLlmMode(llmConfig.mode) : modeInput;

  return (
    <div style={{ display: "grid", gap: 24 }}>
      <header
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          flexWrap: "wrap",
          gap: 12,
        }}
      >
        <div>
          <h2 style={{ font: "600 var(--fs-4)/1.1 var(--font-figure)", margin: 0 }}>
            Swarm Command Center
          </h2>
          <p className="bz-muted" style={{ margin: "4px 0 0", maxWidth: "75ch" }}>
            Live governance status for the 6 autonomous treasury agents, AI inference engine settings, and active context sessions. Ledger Witness (#105) holds exclusive ledger write authority; only Onboarding (#100), Sentinel (#101), and Router (#103) hold signing capabilities.
          </p>
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          {llmConfig && (
            <Badge tone={effectiveMode === "live" ? "auto" : "gate"}>
              {effectiveMode === "live" ? "Live LLM" : "Simulation Mode"}
              {llmConfig.model ? ` · ${llmConfig.model}` : ""}
            </Badge>
          )}
          <Button variant="secondary" onClick={() => void loadAll()} loading={agentsLoading}>
            Refresh
          </Button>
        </div>
      </header>

      {isReadOnlyRole && (
        <Banner tone="gate" title={`Read-Only Role (${resolvedRole || "VIEWER"})`}>
          Your current role permits viewing agent status, AI configuration metadata, and context sessions. Mutating AI Engine settings or running connection tests requires an operator or admin role.
        </Banner>
      )}

      {/* Live Operational Health Bar */}
      <div
        style={{
          display: "flex",
          gap: 12,
          padding: "12px 16px",
          backgroundColor: "var(--surface)",
          border: "1px solid var(--rule)",
          borderRadius: "var(--r-panel)",
          fontSize: "0.85rem",
          alignItems: "center",
          flexWrap: "wrap",
        }}
      >
        <span style={{ fontWeight: 600, color: "var(--ink)" }}>System Health:</span>
        {health ? (
          <>
            <Badge tone={health.status === "HEALTHY" ? "auto" : "danger"}>{health.status}</Badge>
            <span className="bz-faint">
              Uptime: {formatUptime(health.uptimeSeconds ?? health.uptime)}
            </span>
            {health.dependencies &&
              Object.entries(health.dependencies).map(([dep, state]) => (
                <div key={dep} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span className="bz-faint">{dep}:</span>
                  <Badge
                    tone={
                      state === "CONNECTED" || state === "READY" || state === "OK"
                        ? "auto"
                        : "danger"
                    }
                    hollow
                  >
                    {state}
                  </Badge>
                </div>
              ))}
            {Array.isArray(health.checks) &&
              health.checks.map((c) => (
                <div key={c.name} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span className="bz-faint">{c.name}:</span>
                  <Badge tone={c.ok ? "auto" : "danger"} hollow>
                    {c.ok ? (c.latencyMs ? `${c.latencyMs}ms` : "OK") : "FAIL"}
                  </Badge>
                </div>
              ))}
            {health.circuitBreaker && (
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginLeft: "auto" }}>
                <span className="bz-faint">Circuit Breaker:</span>
                <Badge tone={health.circuitBreaker.tripped ? "danger" : "auto"}>
                  {health.circuitBreaker.tripped
                    ? health.circuitBreaker.status || "TRIPPED"
                    : health.circuitBreaker.status || "ARMED"}
                </Badge>
              </div>
            )}
          </>
        ) : healthError ? (
          <Badge tone="danger" hollow>
            {healthError}
          </Badge>
        ) : (
          <Skeleton w={240} h={18} />
        )}
      </div>

      <Tabs
        value={activeTab}
        onChange={setActiveTab}
        tabs={[
          { id: "agents", label: "Agent Swarm Roster", count: agents.length },
          { id: "llm", label: "AI Engine Settings" },
          { id: "sessions", label: "Context Sessions", count: sessions.length },
        ]}
      />

      {activeTab === "agents" && (
        <div style={{ display: "grid", gap: 16 }}>
          {agentsError && (
            <Banner tone="danger" title="Failed to Load Swarm Agents">
              {agentsError}
            </Banner>
          )}

          {agentsLoading ? (
            <div className="bz-grid">
              {[1, 2, 3, 4, 5, 6].map((idx) => (
                <Panel key={idx} title={<Skeleton w={140} h={18} />}>
                  <div style={{ display: "grid", gap: 10 }}>
                    <Skeleton h={14} />
                    <Skeleton w="80%" h={14} />
                    <Skeleton w="60%" h={24} />
                  </div>
                </Panel>
              ))}
            </div>
          ) : agents.length === 0 ? (
            <Panel>
              <EmptyState
                title="No Swarm Agents Registered"
                action={
                  <Button variant="secondary" onClick={() => void loadAll()}>
                    Retry
                  </Button>
                }
              >
                The backend returned an empty agent roster for this workspace.
              </EmptyState>
            </Panel>
          ) : (
            <div className="bz-grid">
              {agents.map((agent) => {
                const upperStatus = (agent.status || "IDLE").toUpperCase();
                const statusTone = AGENT_STATUS_TONES[upperStatus] || "neutral";

                return (
                  <Panel
                    key={agent.id || agent.persona}
                    title={
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <span>{agent.name}</span>
                        <span className="bz-hash bz-faint">#{agent.numericId}</span>
                      </div>
                    }
                    actions={<Badge tone={statusTone}>{upperStatus}</Badge>}
                  >
                    <div style={{ display: "grid", gap: 12 }}>
                      <div>
                        <div
                          className="bz-faint"
                          style={{ fontSize: "0.78rem", textTransform: "uppercase", letterSpacing: "0.03em" }}
                        >
                          {agent.role}
                        </div>
                        <p className="bz-muted" style={{ margin: "4px 0 0", fontSize: "0.88rem" }}>
                          {agent.description}
                        </p>
                      </div>

                      <div
                        style={{
                          display: "flex",
                          gap: 6,
                          flexWrap: "wrap",
                          padding: "8px 0",
                          borderTop: "1px solid var(--rule)",
                          borderBottom: "1px solid var(--rule)",
                        }}
                      >
                        <Badge tone={agent.canSign ? "gate" : "neutral"} hollow>
                          {agent.canSign ? "Can Sign Transactions" : "Cannot Sign"}
                        </Badge>
                        <Badge tone={agent.canWriteLedger ? "invested" : "neutral"} hollow>
                          {agent.canWriteLedger ? "Writes Ledger" : "Read-Only Ledger"}
                        </Badge>
                      </div>

                      <dl className="bz-kv" style={{ fontSize: "0.84rem" }}>
                        <dt>Agent ID</dt>
                        <dd className="bz-hash">{agent.id}</dd>
                        <dt>Persona</dt>
                        <dd>{agent.persona}</dd>
                        <dt>Actions (24h)</dt>
                        <dd>{agent.actions24h ?? 0}</dd>
                        <dt>Last Run</dt>
                        <dd>{formatDateTime(agent.lastRunAt)}</dd>
                        {agent.lastAction && (
                          <>
                            <dt>Last Action</dt>
                            <dd
                              title={agent.lastAction}
                              style={{
                                maxWidth: 190,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {agent.lastAction}
                            </dd>
                          </>
                        )}
                      </dl>

                      <div>
                        <div
                          className="bz-faint"
                          style={{ fontSize: "0.75rem", marginBottom: 6, fontWeight: 600 }}
                        >
                          Allowed Tools ({agent.allowedTools.length})
                        </div>
                        {agent.allowedTools.length > 0 ? (
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                            {agent.allowedTools.map((tool) => (
                              <span
                                key={tool}
                                className="bz-hash"
                                style={{
                                  fontSize: "0.74rem",
                                  padding: "2px 7px",
                                  borderRadius: 4,
                                  backgroundColor: "var(--sunken)",
                                  border: "1px solid var(--rule)",
                                  color: "var(--ink-2)",
                                }}
                              >
                                {tool}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="bz-faint" style={{ fontSize: "0.8rem" }}>
                            No external tools bound
                          </span>
                        )}
                      </div>
                    </div>
                  </Panel>
                );
              })}
            </div>
          )}
        </div>
      )}

      {activeTab === "llm" && (
        <Panel
          title="AI Engine Settings (Runtime LLM Router)"
          actions={
            llmConfig && (
              <Badge
                tone={
                  !simulationAllowed && !llmConfig.hasApiKey
                    ? "gate"
                    : effectiveMode === "live"
                    ? "auto"
                    : "info"
                }
              >
                {!simulationAllowed && !llmConfig.hasApiKey
                  ? "SETUP REQUIRED (NO API KEY)"
                  : effectiveMode === "live"
                  ? "LIVE MODE"
                  : "SIMULATION MODE (DEMO ONLY)"}
              </Badge>
            )
          }
        >
          {!simulationAllowed && llmConfig && !llmConfig.hasApiKey && (
            <div style={{ marginBottom: 16 }}>
              <Banner tone="gate" title="LLM Provider Not Configured (LLM_PROVIDER_NOT_CONFIGURED)">
                Simulated AI is disabled for live organizations. Choose a provider preset below and
                save your API key (or configure OPENROUTER_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY
                on the server) before invoking autonomous agent reasoning.
              </Banner>
            </div>
          )}
          {llmError && (
            <div style={{ marginBottom: 16 }}>
              <Banner tone="danger" title="Failed to Load AI Engine Settings">
                {llmError}
              </Banner>
            </div>
          )}

          {llmFeedback && (
            <div style={{ marginBottom: 16 }}>
              <Banner tone={llmFeedback.tone} title={llmFeedback.title}>
                {llmFeedback.message}
              </Banner>
            </div>
          )}

          {!canMutateLlm && !isReadOnlyRole && (
            <div style={{ marginBottom: 16 }}>
              <Banner tone="gate" title={`Restricted AI Settings (${resolvedRole || "VIEWER"})`}>
                Modifying AI Engine settings requires OWNER, CFO, ADMIN, TREASURY_OFFICER, MASTER_ADMIN, or OPERATOR role. You may still view the current configuration and run connection tests.
              </Banner>
            </div>
          )}

          {llmLoading ? (
            <div style={{ display: "grid", gap: 14 }}>
              <Skeleton h={32} />
              <Skeleton h={36} />
              <Skeleton h={36} />
              <Skeleton h={36} />
            </div>
          ) : (
            <form onSubmit={handleSaveLlmConfig} style={{ display: "grid", gap: 16 }}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 12,
                  padding: 12,
                  backgroundColor: "var(--sunken)",
                  borderRadius: "var(--r-ctl)",
                  border: "1px solid var(--rule)",
                }}
              >
                <div style={{ display: "grid", gap: 4 }}>
                  <strong style={{ color: "var(--ink)", fontSize: "0.92rem" }}>
                    Inference Mode
                  </strong>
                  <span className="bz-muted" style={{ fontSize: "0.82rem" }}>
                    {simulationAllowed
                      ? "Seeded demo organization: switch between deterministic simulation and live OpenAI-compatible or Anthropic LLM reasoning."
                      : "Live LLM inference only. Real organizations never run on simulated responses."}
                  </span>
                </div>
                {simulationAllowed ? (
                  <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
                    <Switch
                      checked={modeInput === "live"}
                      onChange={(checked) => setModeInput(checked ? "live" : "simulation")}
                      label={modeInput === "live" ? "Live LLM" : "Simulation"}
                      disabled={!canMutateLlm || savingLlm}
                    />
                    <div style={{ width: 170 }}>
                      <Select<LlmMode>
                        value={modeInput}
                        onChange={setModeInput}
                        disabled={!canMutateLlm || savingLlm}
                        options={[
                          { value: "simulation", label: "Simulation" },
                          { value: "live", label: "Live LLM" },
                        ]}
                      />
                    </div>
                  </div>
                ) : (
                  <Badge tone="auto">Live Inference Only</Badge>
                )}
              </div>

              {/* Quick provider presets */}
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <span className="bz-faint" style={{ fontSize: "0.8rem" }}>
                  Presets:
                </span>
                {PROVIDER_PRESETS.map((preset) => (
                  <Button
                    key={preset.provider}
                    type="button"
                    variant="quiet"
                    disabled={!canMutateLlm || savingLlm}
                    style={{
                      padding: "4px 10px",
                      fontSize: "0.8rem",
                      border: "1px solid var(--rule)",
                    }}
                    onClick={() => {
                      setProviderInput(preset.provider);
                      setBaseUrlInput(preset.baseUrl);
                      setModelInput(preset.model);
                    }}
                  >
                    {preset.label}
                  </Button>
                ))}
              </div>

              <div className="bz-grid">
                <Field label="Provider" hint="e.g. openai, anthropic, groq, ollama">
                  {(id, d) => (
                    <TextInput
                      id={id}
                      aria-describedby={d}
                      value={providerInput}
                      disabled={!canMutateLlm || savingLlm}
                      placeholder="openai"
                      onChange={(e) => setProviderInput(e.target.value)}
                    />
                  )}
                </Field>

                <Field label="Model Identifier" hint="Model used by Swarm Chat & Task Execution">
                  {(id, d) => (
                    <TextInput
                      id={id}
                      aria-describedby={d}
                      value={modelInput}
                      disabled={!canMutateLlm || savingLlm}
                      placeholder="gpt-4o-mini"
                      onChange={(e) => setModelInput(e.target.value)}
                    />
                  )}
                </Field>
              </div>

              <Field label="Base URL" hint="OpenAI-compatible or provider endpoint URL">
                {(id, d) => (
                  <TextInput
                    id={id}
                    aria-describedby={d}
                    value={baseUrlInput}
                    disabled={!canMutateLlm || savingLlm}
                    placeholder="https://api.openai.com/v1"
                    onChange={(e) => setBaseUrlInput(e.target.value)}
                  />
                )}
              </Field>

              <Field
                label="API Key"
                hint={
                  llmConfig?.hasApiKey
                    ? `A key is currently stored (${llmConfig.maskedApiKey || "••••••••"}). Leave blank to preserve the existing key.`
                    : "No API key stored yet. Enter a key to enable Live LLM calls."
                }
              >
                {(id, d) => (
                  <div style={{ display: "flex", gap: 8 }}>
                    <TextInput
                      id={id}
                      aria-describedby={d}
                      type={showApiKey ? "text" : "password"}
                      autoComplete="off"
                      value={apiKeyInput}
                      disabled={!canMutateLlm || savingLlm}
                      placeholder={
                        llmConfig?.hasApiKey
                          ? llmConfig.maskedApiKey || "•••••••• (configured)"
                          : "sk-..."
                      }
                      onChange={(e) => setApiKeyInput(e.target.value)}
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={!canMutateLlm || savingLlm}
                      onClick={() => setShowApiKey((v) => !v)}
                    >
                      {showApiKey ? "Hide" : "Show"}
                    </Button>
                  </div>
                )}
              </Field>

              <div
                style={{
                  display: "flex",
                  gap: 10,
                  flexWrap: "wrap",
                  alignItems: "center",
                  paddingTop: 8,
                  borderTop: "1px solid var(--rule)",
                }}
              >
                <Button
                  type="submit"
                  loading={savingLlm}
                  disabled={!canMutateLlm || testingLlm}
                  title={
                    !canMutateLlm
                      ? `Role ${resolvedRole || "VIEWER"} cannot update LLM settings (requires OWNER, ADMIN, CFO, TREASURY_MANAGER, TREASURY_OFFICER, MASTER_ADMIN, or OPERATOR).`
                      : undefined
                  }
                >
                  Save Settings
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  loading={testingLlm}
                  disabled={isReadOnlyRole || savingLlm}
                  onClick={() => void handleTestLlmConnection()}
                >
                  Test Connection
                </Button>

                {llmTestResult && (
                  <div style={{ display: "flex", gap: 8, alignItems: "center", marginLeft: "auto" }}>
                    <Badge tone={llmTestResult.ok ? "auto" : "danger"}>
                      {llmTestResult.ok ? "PASS" : "FAIL"} · {llmTestResult.latencyMs}ms
                    </Badge>
                    <span className="bz-faint" style={{ fontSize: "0.82rem" }}>
                      {llmTestResult.mode} · {llmTestResult.provider}/{llmTestResult.model}
                    </span>
                  </div>
                )}
              </div>
            </form>
          )}
        </Panel>
      )}

      {activeTab === "sessions" && (
        <Panel
          title="Recent Swarm Context Sessions"
          actions={
            <Button variant="secondary" onClick={() => void loadAll()} loading={sessionsLoading}>
              Reload Sessions
            </Button>
          }
        >
          {sessionsError && (
            <div style={{ marginBottom: 16 }}>
              <Banner tone="danger" title="Failed to Load Context Sessions">
                {sessionsError}
              </Banner>
            </div>
          )}

          {sessionsLoading ? (
            <div style={{ display: "grid", gap: 10 }}>
              <Skeleton h={28} />
              <Skeleton h={28} />
              <Skeleton h={28} />
            </div>
          ) : (
            <DataTable
              columns={sessionColumns}
              rows={sessions}
              rowKey={(s) => s.sessionId}
              empty={
                <EmptyState title="No Context Sessions Yet">
                  Start a conversation in AI Copilot or execute an agent task to create a continuous context session.
                </EmptyState>
              }
            />
          )}
        </Panel>
      )}
    </div>
  );
}
