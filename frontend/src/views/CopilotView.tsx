import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Badge,
  Banner,
  Button,
  CopyChip,
  EmptyState,
  Field,
  Panel,
  Select,
  Skeleton,
  Tabs,
  TextInput,
  type Tone,
} from "../primitives";
import { getActiveCompanyId, getAuthToken } from "../api/httpClient";
import {
  executeAgentTask,
  listContextEvents,
  listContextSessions,
  listSwarmAgents,
  sendSwarmChat,
  type ContextSessionDto,
  type SwarmAgentDto,
  type SwarmTraceStepDto,
} from "../api/swarmPhase5Api";
import { useAuth } from "../context/AuthContext";
import { useTreasury } from "../context/TreasuryContext";

const READ_ONLY_ROLES = new Set(["VIEWER", "AUDITOR", "AUDITOR_VIEWER"]);

interface ChatMessageItem {
  id: string;
  role: "user" | "assistant" | "system";
  agentId?: string;
  agentName?: string;
  content: string;
  mode?: string;
  timestamp: string;
  traceCount?: number;
  toolCalls?: any[];
}

interface StreamTraceItem {
  id: string;
  source: "SSE" | "TRACE";
  eventType: string;
  agentName: string;
  agentId?: string | number;
  toolName?: string;
  content: string;
  payload?: any;
  durationMs?: number;
  timestamp: string;
}

const STREAM_TONES: Record<string, Tone> = {
  "agent:thinking": "info",
  "agent:tool_call": "gate",
  "agent:tool_result": "auto",
  "agent:response": "invested",
  "agent:error": "danger",
  THINKING: "info",
  TOOL_CALL: "gate",
  TOOL_RESULT: "auto",
  RESPONSE: "invested",
  ERROR: "danger",
};

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function normalizeTraceStep(step: SwarmTraceStepDto, idx: number): StreamTraceItem {
  const rawType = (step.type || step.status || "TRACE").toUpperCase();
  const eventType = rawType.includes("THINK")
    ? "THINKING"
    : rawType.includes("CALL")
    ? "TOOL_CALL"
    : rawType.includes("RESULT")
    ? "TOOL_RESULT"
    : rawType.includes("ERR")
    ? "ERROR"
    : rawType;

  const finalText = step.finalResponse ?? step.reply ?? step.content;
  const content =
    step.thought ||
    finalText ||
    step.message ||
    step.error ||
    (step.toolName ? `Tool ${step.toolName}` : "") ||
    JSON.stringify(step);

  const stepOutput = step.data ?? step.result ?? step.toolResult;
  const stepArgs = step.args ?? step.toolArgs;
  const payload =
    stepOutput !== undefined
      ? stepOutput
      : stepArgs !== undefined
      ? stepArgs
      : undefined;

  return {
    id: `trace-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
    source: "TRACE",
    eventType,
    agentName: step.agentName || (step.agentId ? `Agent ${step.agentId}` : "Swarm"),
    agentId: step.agentId,
    toolName: step.toolName,
    content: typeof content === "string" ? content : JSON.stringify(content),
    payload,
    durationMs: step.durationMs,
    timestamp: step.timestamp || new Date().toISOString(),
  };
}

export function CopilotView() {
  const { role, demoMode, token: authToken, tenant } = useAuth();
  const { currentUser } = useTreasury();

  const resolvedRole = (role || currentUser?.role || "").trim().toUpperCase();
  const isReadOnlyRole = !demoMode && (!resolvedRole || READ_ONLY_ROLES.has(resolvedRole));

  const [modeTab, setModeTab] = useState<"chat" | "execute">("chat");

  // Agents & Sessions
  const [agents, setAgents] = useState<SwarmAgentDto[]>([]);
  const [agentsLoading, setAgentsLoading] = useState<boolean>(true);
  const [agentsError, setAgentsError] = useState<string | null>(null);

  const [sessions, setSessions] = useState<ContextSessionDto[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>("");
  const [sessionLoading, setSessionLoading] = useState<boolean>(false);

  // Chat state
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [chatInput, setChatInput] = useState<string>("");
  const [chatTargetAgentId, setChatTargetAgentId] = useState<string>("");
  const [sendingChat, setSendingChat] = useState<boolean>(false);

  // Single-Agent Task Runner state
  const [runnerAgentId, setRunnerAgentId] = useState<string>("");
  const [runnerTask, setRunnerTask] = useState<string>("");
  const [runnerParamsJson, setRunnerParamsJson] = useState<string>("{}");
  const [runnerParamsError, setRunnerParamsError] = useState<string | null>(null);
  const [executingTask, setExecutingTask] = useState<boolean>(false);

  // Feedback / Errors
  const [actionError, setActionError] = useState<string | null>(null);

  // Live SSE + Returned Trace Stream
  const [sseState, setSseState] = useState<"disconnected" | "connecting" | "connected" | "error">(
    "disconnected"
  );
  const [streamItems, setStreamItems] = useState<StreamTraceItem[]>([]);
  const streamEndRef = useRef<HTMLDivElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  const loadMetadata = useCallback(async () => {
    setAgentsLoading(true);
    setAgentsError(null);
    const [agentsRes, sessionsRes] = await Promise.all([
      listSwarmAgents(),
      listContextSessions(),
    ]);

    if (agentsRes.success && agentsRes.data && Array.isArray(agentsRes.data.agents)) {
      const list = agentsRes.data.agents;
      setAgents(list);
      setRunnerAgentId((prev) => prev || list[0]?.id || "");
    } else {
      setAgents([]);
      setAgentsError(agentsRes.error || "Failed to load swarm agents.");
    }
    setAgentsLoading(false);

    if (sessionsRes.success && sessionsRes.data && Array.isArray(sessionsRes.data.sessions)) {
      setSessions(sessionsRes.data.sessions);
    }
  }, []);

  useEffect(() => {
    void loadMetadata();
  }, [loadMetadata]);

  // Subscribe to /api/events SSE stream for live reasoning & tool-call events
  useEffect(() => {
    const token = authToken || getAuthToken();
    const companyId = tenant?.companyId || getActiveCompanyId();

    if (!token) {
      setSseState("disconnected");
      return;
    }

    setSseState("connecting");
    const url = `/api/events?token=${encodeURIComponent(token)}${
      companyId ? `&companyId=${encodeURIComponent(companyId)}` : ""
    }`;

    const es = new EventSource(url);

    const pushSseEvent = (eventType: string, raw: string) => {
      let data: any = {};
      try {
        data = JSON.parse(raw);
      } catch {
        data = { content: raw };
      }

      const effectiveType =
        eventType === "message" && typeof data?.type === "string" ? data.type : eventType;

      const relevantEvents = new Set([
        "agent:thinking",
        "agent:tool_call",
        "agent:tool_result",
        "agent:response",
        "agent:error",
      ]);
      if (!relevantEvents.has(effectiveType)) return;

      const p: Record<string, any> =
        data && typeof data === "object" && data.payload && typeof data.payload === "object"
          ? data.payload
          : data && typeof data === "object"
          ? data
          : {};

      const toolName = p?.toolName ?? data?.toolName;
      const content =
        p?.thought ||
        p?.finalResponse ||
        p?.content ||
        p?.message ||
        p?.reply ||
        p?.task ||
        p?.error ||
        data?.thought ||
        data?.finalResponse ||
        data?.content ||
        data?.message ||
        data?.reply ||
        data?.error ||
        (toolName ? `Invoked tool ${toolName}` : effectiveType);

      const outputVal = p?.data ?? p?.result ?? p?.toolResult ?? data?.data ?? data?.result ?? data?.toolResult;
      const argsVal = p?.args ?? p?.toolArgs ?? data?.args ?? data?.toolArgs;
      const payload =
        outputVal !== undefined
          ? outputVal
          : argsVal !== undefined
          ? argsVal
          : undefined;

      const resolvedAgentId = p?.agentId ?? data?.agentId;
      const resolvedAgentName =
        p?.agentName ||
        data?.agentName ||
        (resolvedAgentId ? `Agent ${resolvedAgentId}` : "Swarm");

      setStreamItems((prev) =>
        [
          ...prev,
          {
            id: `sse-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            source: "SSE" as const,
            eventType: effectiveType,
            agentName: resolvedAgentName,
            agentId: resolvedAgentId,
            toolName,
            content: typeof content === "string" ? content : JSON.stringify(content),
            payload,
            durationMs: p?.durationMs ?? data?.durationMs,
            timestamp: p?.timestamp || data?.timestamp || new Date().toISOString(),
          },
        ].slice(-120)
      );
    };

    es.onopen = () => setSseState("connected");
    es.onerror = () => setSseState("error");
    es.onmessage = (e: MessageEvent) => pushSseEvent("message", e.data);

    const eventNames = [
      "agent:thinking",
      "agent:tool_call",
      "agent:tool_result",
      "agent:response",
      "agent:error",
    ];
    for (const evName of eventNames) {
      es.addEventListener(evName, (e: Event) => {
        pushSseEvent(evName, (e as MessageEvent).data);
      });
    }

    return () => {
      es.close();
      setSseState("disconnected");
    };
  }, [authToken, tenant?.companyId]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  useEffect(() => {
    streamEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [streamItems]);

  const handleSelectSession = async (sessionId: string) => {
    setActiveSessionId(sessionId);
    setActionError(null);
    if (!sessionId) {
      setMessages([]);
      return;
    }

    setSessionLoading(true);
    const res = await listContextEvents(sessionId);
    setSessionLoading(false);

    if (res.success && res.data && Array.isArray(res.data.events)) {
      const hydrated: ChatMessageItem[] = res.data.events
        .filter((ev) => ev.role === "user" || ev.role === "assistant")
        .map((ev) => ({
          id: ev.id,
          role: ev.role === "user" ? "user" : "assistant",
          agentName: ev.agentName,
          content: ev.content,
          timestamp: ev.createdAt,
          toolCalls: Array.isArray(ev.toolCalls) ? ev.toolCalls : undefined,
        }));
      setMessages(hydrated);
    } else {
      setActionError(res.error || "Failed to load session conversation history.");
    }
  };

  const handleNewSession = () => {
    setActiveSessionId("");
    setMessages([]);
    setActionError(null);
  };

  const appendTraceSteps = (steps: SwarmTraceStepDto[] | undefined) => {
    if (!Array.isArray(steps) || steps.length === 0) return;
    const normalized = steps.map((s, idx) => normalizeTraceStep(s, idx));
    setStreamItems((prev) => [...prev, ...normalized].slice(-120));
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isReadOnlyRole || sendingChat) return;
    const text = chatInput.trim();
    if (!text) return;

    setActionError(null);
    const userMsg: ChatMessageItem = {
      id: `msg-u-${Date.now()}`,
      role: "user",
      content: text,
      timestamp: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMsg]);
    setChatInput("");
    setSendingChat(true);

    const res = await sendSwarmChat({
      message: text,
      sessionId: activeSessionId || undefined,
      agentId: chatTargetAgentId || undefined,
    });
    setSendingChat(false);

    if (res.success && res.data) {
      const d = res.data;
      if (d.sessionId) {
        setActiveSessionId(d.sessionId);
      }
      appendTraceSteps(d.trace);
      setMessages((prev) => [
        ...prev,
        {
          id: `msg-a-${Date.now()}`,
          role: "assistant",
          agentId: d.agentId,
          agentName: d.agentName,
          content: d.reply,
          mode: d.mode,
          timestamp: new Date().toISOString(),
          traceCount: Array.isArray(d.trace) ? d.trace.length : 0,
          toolCalls: d.toolCalls,
        },
      ]);
      void loadMetadata();
    } else {
      setActionError(res.error || "Swarm chat request failed.");
    }
  };

  const handleExecuteTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isReadOnlyRole || executingTask) return;
    const task = runnerTask.trim();
    if (!runnerAgentId || !task) return;

    let parsedParams: Record<string, any> | undefined;
    const trimmedJson = runnerParamsJson.trim();
    if (trimmedJson.length > 0 && trimmedJson !== "{}") {
      try {
        const parsed = JSON.parse(trimmedJson);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          setRunnerParamsError("Parameters must be a JSON object (e.g. {\"limit\": 5}).");
          return;
        }
        parsedParams = parsed;
        setRunnerParamsError(null);
      } catch (err: any) {
        setRunnerParamsError(err?.message || "Invalid JSON syntax.");
        return;
      }
    } else {
      setRunnerParamsError(null);
    }

    setActionError(null);
    const selectedAgent = agents.find((a) => a.id === runnerAgentId);
    setMessages((prev) => [
      ...prev,
      {
        id: `task-u-${Date.now()}`,
        role: "user",
        content: `[Task → ${selectedAgent?.name || runnerAgentId}] ${task}`,
        timestamp: new Date().toISOString(),
      },
    ]);

    setExecutingTask(true);
    const res = await executeAgentTask(runnerAgentId, {
      task,
      sessionId: activeSessionId || undefined,
      parameters: parsedParams,
    });
    setExecutingTask(false);

    if (res.success && res.data) {
      const d = res.data;
      if (d.sessionId) {
        setActiveSessionId(d.sessionId);
      }
      appendTraceSteps(d.trace);
      setMessages((prev) => [
        ...prev,
        {
          id: `task-a-${Date.now()}`,
          role: "assistant",
          agentId: d.agentId,
          agentName: d.agentName,
          content: d.reply || d.result,
          mode: d.mode,
          timestamp: new Date().toISOString(),
          traceCount: Array.isArray(d.trace) ? d.trace.length : 0,
          toolCalls: d.toolCalls,
        },
      ]);
      setRunnerTask("");
      void loadMetadata();
    } else {
      setActionError(res.error || "Targeted agent task execution failed.");
    }
  };

  return (
    <div style={{ display: "grid", gap: 20 }}>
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
            AI Treasury Copilot
          </h2>
          <p className="bz-muted" style={{ margin: "4px 0 0", maxWidth: "75ch" }}>
            Converse with the autonomous treasury swarm or dispatch targeted single-agent tasks (#100–#105) while watching live reasoning and tool-call telemetry.
          </p>
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <div style={{ minWidth: 230 }}>
            <Select<string>
              value={activeSessionId}
              onChange={(val) => void handleSelectSession(val)}
              options={[
                { value: "", label: "New / Auto Session" },
                ...sessions.map((s) => ({
                  value: s.sessionId,
                  label: `${s.title || s.sessionId.slice(0, 14)} (${s.eventCount} events)`,
                })),
              ]}
            />
          </div>
          <Button variant="secondary" onClick={handleNewSession}>
            New Session
          </Button>
          {activeSessionId && <CopyChip value={activeSessionId} label="session id" />}
        </div>
      </header>

      {isReadOnlyRole && (
        <Banner tone="gate" title={`Read-Only Role (${resolvedRole || "VIEWER"})`}>
          Chatting with the swarm and executing agent tasks are disabled for read-only roles. You may still browse existing sessions and observe the live telemetry stream.
        </Banner>
      )}

      {agentsError && (
        <Banner tone="danger" title="Could Not Load Swarm Roster">
          {agentsError}
        </Banner>
      )}

      {actionError && (
        <Banner tone="danger" title="Execution Error">
          {actionError}
        </Banner>
      )}

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))",
          gap: 16,
          alignItems: "start",
        }}
      >
        {/* Left: Swarm Chat & Task Runner */}
        <Panel
          title="Swarm Command Console"
          actions={
            <Tabs
              value={modeTab}
              onChange={setModeTab}
              tabs={[
                { id: "chat", label: "Swarm Chat" },
                { id: "execute", label: "Task Runner" },
              ]}
            />
          }
        >
          <div style={{ display: "grid", gap: 16 }}>
            {/* Conversation Thread */}
            <div
              style={{
                minHeight: 340,
                maxHeight: 460,
                overflowY: "auto",
                padding: 12,
                backgroundColor: "var(--sunken)",
                border: "1px solid var(--rule)",
                borderRadius: "var(--r-ctl)",
                display: "flex",
                flexDirection: "column",
                gap: 12,
              }}
            >
              {sessionLoading ? (
                <div style={{ display: "grid", gap: 10 }}>
                  <Skeleton h={48} />
                  <Skeleton w="75%" h={64} />
                </div>
              ) : messages.length === 0 ? (
                <EmptyState title="Ready for Instructions">
                  Ask about cash positions, yield sweeps, overdue liabilities, or policy clearances — or switch to Task Runner to target a specific agent (#100–#105).
                </EmptyState>
              ) : (
                messages.map((msg) => {
                  const isUser = msg.role === "user";
                  return (
                    <div
                      key={msg.id}
                      style={{
                        alignSelf: isUser ? "flex-end" : "flex-start",
                        maxWidth: "88%",
                        padding: "10px 14px",
                        borderRadius: "var(--r-panel)",
                        backgroundColor: isUser ? "var(--surface-elevated)" : "var(--surface)",
                        border: `1px solid ${isUser ? "var(--rule-strong)" : "var(--rule)"}`,
                        display: "grid",
                        gap: 6,
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          gap: 8,
                          alignItems: "center",
                          flexWrap: "wrap",
                          fontSize: "0.78rem",
                        }}
                      >
                        <strong style={{ color: "var(--ink)" }}>
                          {isUser ? "Operator" : msg.agentName || "Swarm"}
                        </strong>
                        {!isUser && msg.agentId && (
                          <span className="bz-hash bz-faint">#{msg.agentId}</span>
                        )}
                        {msg.mode && (
                          <Badge tone={msg.mode === "live" ? "auto" : "neutral"} hollow>
                            {msg.mode}
                          </Badge>
                        )}
                        {msg.traceCount !== undefined && msg.traceCount > 0 && (
                          <Badge tone="info" hollow>
                            {msg.traceCount} trace step{msg.traceCount === 1 ? "" : "s"}
                          </Badge>
                        )}
                        <span className="bz-faint" style={{ marginLeft: "auto" }}>
                          {formatTime(msg.timestamp)}
                        </span>
                      </div>
                      <div
                        style={{
                          whiteSpace: "pre-wrap",
                          color: "var(--ink)",
                          fontSize: "0.92rem",
                          lineHeight: 1.5,
                        }}
                      >
                        {msg.content}
                      </div>
                      {Array.isArray(msg.toolCalls) && msg.toolCalls.length > 0 && (
                        <details style={{ fontSize: "0.8rem", color: "var(--ink-2)" }}>
                          <summary style={{ cursor: "pointer" }}>
                            Tool Calls ({msg.toolCalls.length})
                          </summary>
                          <pre
                            className="bz-hash"
                            style={{
                              margin: "6px 0 0",
                              padding: 8,
                              backgroundColor: "var(--sunken)",
                              borderRadius: 4,
                              overflowX: "auto",
                            }}
                          >
                            {JSON.stringify(msg.toolCalls, null, 2)}
                          </pre>
                        </details>
                      )}
                    </div>
                  );
                })
              )}
              <div ref={chatEndRef} />
            </div>

            {/* Composer */}
            {modeTab === "chat" ? (
              <form onSubmit={handleSendChat} style={{ display: "grid", gap: 12 }}>
                <Field label="Target Agent (Optional)">
                  {(id) => (
                    <Select<string>
                      id={id}
                      value={chatTargetAgentId}
                      onChange={setChatTargetAgentId}
                      disabled={isReadOnlyRole || sendingChat || agentsLoading}
                      options={[
                        { value: "", label: "Auto-Route via Swarm Coordinator" },
                        ...agents.map((a) => ({
                          value: a.id,
                          label: `#${a.numericId} ${a.name} (${a.role})`,
                        })),
                      ]}
                    />
                  )}
                </Field>

                <Field label="Message to Swarm">
                  {(id) => (
                    <div style={{ display: "flex", gap: 8 }}>
                      <TextInput
                        id={id}
                        value={chatInput}
                        disabled={isReadOnlyRole || sendingChat}
                        placeholder="e.g. Summarize liquid vs USYC balances and check safe-to-invest headroom..."
                        onChange={(e) => setChatInput(e.target.value)}
                      />
                      <Button
                        type="submit"
                        loading={sendingChat}
                        disabled={isReadOnlyRole || !chatInput.trim()}
                      >
                        Send
                      </Button>
                    </div>
                  )}
                </Field>
              </form>
            ) : (
              <form onSubmit={handleExecuteTask} style={{ display: "grid", gap: 12 }}>
                <Field label="Select Specialist Agent (#100–#105)">
                  {(id) =>
                    agentsLoading ? (
                      <Skeleton h={36} />
                    ) : (
                      <Select<string>
                        id={id}
                        value={runnerAgentId}
                        onChange={setRunnerAgentId}
                        disabled={isReadOnlyRole || executingTask || agents.length === 0}
                        options={
                          agents.length > 0
                            ? agents.map((a) => ({
                                value: a.id,
                                label: `#${a.numericId} ${a.name} — ${a.role}`,
                              }))
                            : [{ value: "", label: "No agents available" }]
                        }
                      />
                    )
                  }
                </Field>

                <Field label="Task Instruction">
                  {(id) => (
                    <TextInput
                      id={id}
                      value={runnerTask}
                      disabled={isReadOnlyRole || executingTask}
                      placeholder="e.g. Scan overdue liabilities and compute optimal waterfall plan"
                      onChange={(e) => setRunnerTask(e.target.value)}
                    />
                  )}
                </Field>

                <Field
                  label="JSON Parameters (Optional)"
                  error={runnerParamsError || undefined}
                  hint="Structured JSON object passed directly into the agent execution payload."
                >
                  {(id, d) => (
                    <textarea
                      id={id}
                      aria-describedby={d}
                      className="bz-input bz-hash"
                      rows={3}
                      disabled={isReadOnlyRole || executingTask}
                      value={runnerParamsJson}
                      onChange={(e) => {
                        setRunnerParamsJson(e.target.value);
                        setRunnerParamsError(null);
                      }}
                    />
                  )}
                </Field>

                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <Button
                    type="submit"
                    loading={executingTask}
                    disabled={isReadOnlyRole || !runnerAgentId || !runnerTask.trim()}
                  >
                    Execute Agent Task
                  </Button>
                </div>
              </form>
            )}
          </div>
        </Panel>

        {/* Right: Live Reasoning & Tool-Call Stream */}
        <Panel
          title="Live Reasoning & Tool-Call Stream"
          actions={
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <Badge
                tone={
                  sseState === "connected"
                    ? "auto"
                    : sseState === "connecting"
                    ? "info"
                    : sseState === "error"
                    ? "danger"
                    : "neutral"
                }
              >
                SSE: {sseState.toUpperCase()}
              </Badge>
              <Button
                variant="quiet"
                style={{ padding: "4px 10px", fontSize: "0.8rem" }}
                onClick={() => setStreamItems([])}
                disabled={streamItems.length === 0}
              >
                Clear
              </Button>
            </div>
          }
        >
          <div
            style={{
              minHeight: 460,
              maxHeight: 600,
              overflowY: "auto",
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            {streamItems.length === 0 ? (
              <EmptyState title="Awaiting Agent Deliberation">
                Live SSE events (`agent:thinking`, `agent:tool_call`, `agent:tool_result`, `agent:response`, `agent:error`) and returned execution traces will stream here in real time.
              </EmptyState>
            ) : (
              streamItems.map((item) => (
                <div
                  key={item.id}
                  style={{
                    padding: "10px 12px",
                    borderRadius: "var(--r-ctl)",
                    backgroundColor: "var(--sunken)",
                    border: "1px solid var(--rule)",
                    display: "grid",
                    gap: 6,
                  }}
                >
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <Badge tone={STREAM_TONES[item.eventType] || "neutral"}>
                      {item.eventType}
                    </Badge>
                    <strong style={{ fontSize: "0.84rem", color: "var(--ink)" }}>
                      {item.agentName}
                    </strong>
                    {item.toolName && (
                      <span
                        className="bz-hash"
                        style={{
                          fontSize: "0.75rem",
                          padding: "1px 6px",
                          borderRadius: 4,
                          backgroundColor: "var(--surface)",
                          border: "1px solid var(--rule)",
                        }}
                      >
                        {item.toolName}
                      </span>
                    )}
                    <Badge tone="neutral" hollow>
                      {item.source}
                    </Badge>
                    {item.durationMs !== undefined && (
                      <span className="bz-faint" style={{ fontSize: "0.75rem" }}>
                        {item.durationMs}ms
                      </span>
                    )}
                    <span className="bz-faint" style={{ fontSize: "0.75rem", marginLeft: "auto" }}>
                      {formatTime(item.timestamp)}
                    </span>
                  </div>

                  <div style={{ fontSize: "0.86rem", color: "var(--ink-2)", whiteSpace: "pre-wrap" }}>
                    {item.content}
                  </div>

                  {item.payload !== undefined && (
                    <details style={{ fontSize: "0.78rem", color: "var(--ink-2)" }}>
                      <summary style={{ cursor: "pointer" }}>Inspect Payload</summary>
                      <pre
                        className="bz-hash"
                        style={{
                          margin: "6px 0 0",
                          padding: 8,
                          backgroundColor: "var(--surface)",
                          border: "1px solid var(--rule)",
                          borderRadius: 4,
                          overflowX: "auto",
                        }}
                      >
                        {typeof item.payload === "string"
                          ? item.payload
                          : JSON.stringify(item.payload, null, 2)}
                      </pre>
                    </details>
                  )}
                </div>
              ))
            )}
            <div ref={streamEndRef} />
          </div>
        </Panel>
      </div>
    </div>
  );
}
