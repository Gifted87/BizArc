import React, { useCallback, useEffect, useState } from "react";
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
import {
  compactContextSession,
  listContextEpisodes,
  listContextEvents,
  listContextSessions,
  type CompactionEpisodeDto,
  type ContextEventDto,
  type ContextSessionDto,
} from "../api/swarmPhase5Api";
import { formatUsdc } from "../money";
import { useAuth } from "../context/AuthContext";
import { useTreasury } from "../context/TreasuryContext";

const READ_ONLY_ROLES = new Set(["VIEWER", "AUDITOR", "AUDITOR_VIEWER"]);

const EVENT_TYPE_TONES: Record<string, Tone> = {
  LLM_DELIBERATION: "info",
  USER_MESSAGE: "neutral",
  ASSISTANT_MESSAGE: "invested",
  TOOL_CALLED: "gate",
  TOOL_CALL: "gate",
  TOOL_RESULT: "auto",
  INVARIANT_CHECK: "auto",
  SYSTEM_INTERRUPT: "danger",
  STATE_MUTATION: "liquid",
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

export function ContextInspectorView() {
  const { role, demoMode } = useAuth();
  const { currentUser } = useTreasury();

  const resolvedRole = (role || currentUser?.role || "").trim().toUpperCase();
  const isReadOnlyRole = !demoMode && (!resolvedRole || READ_ONLY_ROLES.has(resolvedRole));

  // Sessions list
  const [sessions, setSessions] = useState<ContextSessionDto[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState<boolean>(true);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [selectedSessionId, setSelectedSessionId] = useState<string>("");

  // Inspector detail tabs
  const [detailTab, setDetailTab] = useState<"timeline" | "episodes">("timeline");

  // Events (Timeline)
  const [events, setEvents] = useState<ContextEventDto[]>([]);
  const [eventsLoading, setEventsLoading] = useState<boolean>(false);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [agentFilter, setAgentFilter] = useState<string>("");
  const [typeFilter, setTypeFilter] = useState<string>("");

  // Episodes
  const [episodes, setEpisodes] = useState<CompactionEpisodeDto[]>([]);
  const [episodesLoading, setEpisodesLoading] = useState<boolean>(false);
  const [episodesError, setEpisodesError] = useState<string | null>(null);

  // Compaction action
  const [compacting, setCompacting] = useState<boolean>(false);
  const [compactFeedback, setCompactFeedback] = useState<{
    tone: Tone;
    title?: string;
    message: string;
  } | null>(null);

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true);
    setSessionsError(null);
    const res = await listContextSessions();
    if (res.success && res.data && Array.isArray(res.data.sessions)) {
      const list = res.data.sessions;
      setSessions(list);
      setSelectedSessionId((prev) => {
        if (prev && list.some((s) => s.sessionId === prev)) return prev;
        return list[0]?.sessionId || "";
      });
    } else {
      setSessions([]);
      setSessionsError(res.error || "Failed to load context sessions.");
    }
    setSessionsLoading(false);
  }, []);

  const loadSessionDetail = useCallback(
    async (sessionId: string, agent?: string, type?: string) => {
      if (!sessionId) {
        setEvents([]);
        setEpisodes([]);
        return;
      }

      setEventsLoading(true);
      setEpisodesLoading(true);
      setEventsError(null);
      setEpisodesError(null);

      const [evRes, epRes] = await Promise.all([
        listContextEvents(sessionId, {
          agent: agent?.trim() || undefined,
          type: type?.trim() || undefined,
        }),
        listContextEpisodes(sessionId),
      ]);

      if (evRes.success && evRes.data && Array.isArray(evRes.data.events)) {
        setEvents(evRes.data.events);
      } else {
        setEvents([]);
        setEventsError(evRes.error || "Failed to load session event timeline.");
      }
      setEventsLoading(false);

      if (epRes.success && epRes.data && Array.isArray(epRes.data.episodes)) {
        setEpisodes(epRes.data.episodes);
      } else {
        setEpisodes([]);
        setEpisodesError(epRes.error || "Failed to load compaction episodes.");
      }
      setEpisodesLoading(false);
    },
    []
  );

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  useEffect(() => {
    if (selectedSessionId) {
      void loadSessionDetail(selectedSessionId, agentFilter, typeFilter);
    } else {
      setEvents([]);
      setEpisodes([]);
    }
  }, [selectedSessionId, agentFilter, typeFilter, loadSessionDetail]);

  const handleCompactNow = async () => {
    if (isReadOnlyRole || !selectedSessionId || compacting) return;
    setCompacting(true);
    setCompactFeedback(null);

    const res = await compactContextSession(selectedSessionId);
    setCompacting(false);

    if (res.success && res.data) {
      const { compacted, episode, session } = res.data;
      if (session) {
        setSessions((prev) =>
          prev.map((s) => (s.sessionId === session.sessionId ? session : s))
        );
      }
      setCompactFeedback({
        tone: compacted ? "auto" : "info",
        title: compacted ? "Context Compaction Completed" : "No Compaction Needed",
        message: compacted && episode
          ? `Created Episode #${episode.episodeIndex} covering events ${episode.startSeq}–${episode.endSeq} with verified financial anchors.`
          : "All recent events are already compacted or below the compaction threshold.",
      });
      await Promise.all([
        loadSessions(),
        loadSessionDetail(selectedSessionId, agentFilter, typeFilter),
      ]);
    } else {
      setCompactFeedback({
        tone: "danger",
        title: "Compaction Failed",
        message: res.error || "Failed to compact context session.",
      });
    }
  };

  const selectedSession = sessions.find((s) => s.sessionId === selectedSessionId) || null;

  const uniqueAgents = Array.from(
    new Set(events.map((e) => e.agentName).filter(Boolean))
  );
  const uniqueTypes = Array.from(
    new Set(events.map((e) => e.eventType).filter(Boolean))
  );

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
            Continuous Context & Compaction Inspector
          </h2>
          <p className="bz-muted" style={{ margin: "4px 0 0", maxWidth: "75ch" }}>
            Inspect append-only swarm event timelines, verify compacted episode summaries, and audit preserved 6-decimal USDC solvency anchors (`B_L`, `B_Y`, `B_E`).
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <Button variant="secondary" onClick={() => void loadSessions()} loading={sessionsLoading}>
            Refresh
          </Button>
          <Button
            onClick={() => void handleCompactNow()}
            loading={compacting}
            disabled={isReadOnlyRole || !selectedSessionId}
          >
            Compact Now
          </Button>
        </div>
      </header>

      {isReadOnlyRole && (
        <Banner tone="gate" title={`Read-Only Role (${resolvedRole || "VIEWER"})`}>
          You can inspect all context sessions, event timelines, and compacted financial episodes. Triggering manual context compaction (`Compact Now`) is disabled for read-only roles.
        </Banner>
      )}

      {compactFeedback && (
        <Banner tone={compactFeedback.tone} title={compactFeedback.title}>
          {compactFeedback.message}
        </Banner>
      )}

      {sessionsError && (
        <Banner tone="danger" title="Failed to Load Sessions">
          {sessionsError}
        </Banner>
      )}

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "minmax(280px, 340px) minmax(0, 1fr)",
          gap: 16,
          alignItems: "start",
        }}
      >
        {/* Left Session List */}
        <Panel title={`Context Sessions (${sessions.length})`}>
          {sessionsLoading ? (
            <div style={{ display: "grid", gap: 10 }}>
              <Skeleton h={64} />
              <Skeleton h={64} />
              <Skeleton h={64} />
            </div>
          ) : sessions.length === 0 ? (
            <EmptyState title="No Context Sessions">
              No swarm context sessions recorded yet. Start a conversation in AI Copilot to initialize one.
            </EmptyState>
          ) : (
            <div style={{ display: "grid", gap: 8 }}>
              {sessions.map((s) => {
                const isSelected = s.sessionId === selectedSessionId;
                return (
                  <button
                    key={s.sessionId}
                    type="button"
                    onClick={() => {
                      setSelectedSessionId(s.sessionId);
                      setCompactFeedback(null);
                    }}
                    style={{
                      textAlign: "left",
                      padding: "10px 12px",
                      borderRadius: "var(--r-ctl)",
                      border: `1px solid ${isSelected ? "var(--ink)" : "var(--rule)"}`,
                      backgroundColor: isSelected ? "var(--sunken)" : "var(--surface)",
                      color: "var(--ink)",
                      cursor: "pointer",
                      display: "grid",
                      gap: 6,
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 8,
                      }}
                    >
                      <span
                        className="bz-hash"
                        style={{
                          fontWeight: 600,
                          fontSize: "0.82rem",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {s.title || s.sessionId}
                      </span>
                      <Badge
                        tone={
                          s.status === "ACTIVE"
                            ? "auto"
                            : s.status === "COMPACTED"
                            ? "info"
                            : "neutral"
                        }
                      >
                        {s.status}
                      </Badge>
                    </div>

                    <div
                      className="bz-faint"
                      style={{
                        display: "flex",
                        gap: 10,
                        flexWrap: "wrap",
                        fontSize: "0.76rem",
                      }}
                    >
                      <span>{s.eventCount} events</span>
                      <span>{s.uncompactedCount} uncompacted</span>
                      <span>{s.episodeCount} episodes</span>
                      <span>~{s.tokenEstimate.toLocaleString()} tok</span>
                    </div>

                    <div className="bz-faint" style={{ fontSize: "0.74rem" }}>
                      Compacted: {formatDateTime(s.lastCompactedAt)}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </Panel>

        {/* Right Detail Inspector */}
        <div style={{ display: "grid", gap: 16 }}>
          {selectedSession && (
            <Panel
              title={
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <span>Session Telemetry</span>
                  <CopyChip value={selectedSession.sessionId} label="session id" />
                </div>
              }
              actions={
                <Badge tone={selectedSession.status === "ACTIVE" ? "auto" : "info"}>
                  {selectedSession.status}
                </Badge>
              }
            >
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
                  gap: 12,
                }}
              >
                <div className="bz-kpi">
                  <span className="bz-faint" style={{ fontSize: "0.76rem" }}>
                    Total Events
                  </span>
                  <strong className="bz-fig" style={{ fontSize: "1.25rem" }}>
                    {selectedSession.eventCount}
                  </strong>
                </div>
                <div className="bz-kpi">
                  <span className="bz-faint" style={{ fontSize: "0.76rem" }}>
                    Uncompacted Buffer
                  </span>
                  <strong className="bz-fig" style={{ fontSize: "1.25rem" }}>
                    {selectedSession.uncompactedCount}
                  </strong>
                </div>
                <div className="bz-kpi">
                  <span className="bz-faint" style={{ fontSize: "0.76rem" }}>
                    Episodes Sealed
                  </span>
                  <strong className="bz-fig" style={{ fontSize: "1.25rem" }}>
                    {selectedSession.episodeCount}
                  </strong>
                </div>
                <div className="bz-kpi">
                  <span className="bz-faint" style={{ fontSize: "0.76rem" }}>
                    Token Estimate
                  </span>
                  <strong className="bz-fig" style={{ fontSize: "1.25rem" }}>
                    {selectedSession.tokenEstimate.toLocaleString()}
                  </strong>
                </div>
                <div className="bz-kpi">
                  <span className="bz-faint" style={{ fontSize: "0.76rem" }}>
                    Last Compacted
                  </span>
                  <span style={{ fontSize: "0.86rem", color: "var(--ink)" }}>
                    {formatDateTime(selectedSession.lastCompactedAt)}
                  </span>
                </div>
              </div>
            </Panel>
          )}

          <Tabs
            value={detailTab}
            onChange={setDetailTab}
            tabs={[
              { id: "timeline", label: "Event Timeline", count: events.length },
              { id: "episodes", label: "Compaction Episodes", count: episodes.length },
            ]}
          />

          {detailTab === "timeline" && (
            <Panel
              title="Session Event Timeline"
              actions={
                <Button
                  variant="quiet"
                  style={{ padding: "4px 10px", fontSize: "0.8rem" }}
                  onClick={() => {
                    setAgentFilter("");
                    setTypeFilter("");
                  }}
                  disabled={!agentFilter && !typeFilter}
                >
                  Clear Filters
                </Button>
              }
            >
              <div style={{ display: "grid", gap: 14 }}>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
                    gap: 12,
                  }}
                >
                  <Field label="Filter by Agent">
                    {(id) => (
                      <div style={{ display: "flex", gap: 6 }}>
                        <TextInput
                          id={id}
                          value={agentFilter}
                          placeholder="e.g. TreasurySentinelAgent"
                          onChange={(e) => setAgentFilter(e.target.value)}
                        />
                        {uniqueAgents.length > 0 && (
                          <div style={{ width: 130 }}>
                            <Select<string>
                              value={uniqueAgents.includes(agentFilter) ? agentFilter : ""}
                              onChange={setAgentFilter}
                              options={[
                                { value: "", label: "All agents" },
                                ...uniqueAgents.map((a) => ({ value: a, label: a })),
                              ]}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </Field>

                  <Field label="Filter by Event Type">
                    {(id) => (
                      <div style={{ display: "flex", gap: 6 }}>
                        <TextInput
                          id={id}
                          value={typeFilter}
                          placeholder="e.g. TOOL_CALLED"
                          onChange={(e) => setTypeFilter(e.target.value)}
                        />
                        {uniqueTypes.length > 0 && (
                          <div style={{ width: 130 }}>
                            <Select<string>
                              value={uniqueTypes.includes(typeFilter) ? typeFilter : ""}
                              onChange={setTypeFilter}
                              options={[
                                { value: "", label: "All types" },
                                ...uniqueTypes.map((t) => ({ value: t, label: t })),
                              ]}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </Field>
                </div>

                {eventsError && (
                  <Banner tone="danger" title="Failed to Load Events">
                    {eventsError}
                  </Banner>
                )}

                {!selectedSessionId ? (
                  <EmptyState title="Select a Context Session">
                    Choose a session on the left to inspect its event log.
                  </EmptyState>
                ) : eventsLoading ? (
                  <div style={{ display: "grid", gap: 10 }}>
                    <Skeleton h={56} />
                    <Skeleton h={56} />
                    <Skeleton h={56} />
                  </div>
                ) : events.length === 0 ? (
                  <EmptyState title="No Matching Events">
                    No context events match the selected session and filters.
                  </EmptyState>
                ) : (
                  <div style={{ display: "grid", gap: 10 }}>
                    {events.map((ev) => (
                      <div
                        key={ev.id}
                        style={{
                          padding: "12px 14px",
                          borderRadius: "var(--r-ctl)",
                          border: "1px solid var(--rule)",
                          backgroundColor: ev.isCompacted ? "var(--sunken)" : "var(--surface)",
                          display: "grid",
                          gap: 8,
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            gap: 8,
                            alignItems: "center",
                            flexWrap: "wrap",
                          }}
                        >
                          <strong className="bz-fig" style={{ color: "var(--ink)" }}>
                            #{ev.eventSeq}
                          </strong>
                          <Badge tone={EVENT_TYPE_TONES[ev.eventType] || "neutral"}>
                            {ev.eventType}
                          </Badge>
                          <Badge tone="neutral" hollow>
                            {ev.agentName} (#{ev.agentId})
                          </Badge>
                          <Badge tone="info" hollow>
                            {ev.role}
                          </Badge>
                          {ev.isCompacted && (
                            <Badge tone="auto" hollow>
                              Compacted
                            </Badge>
                          )}
                          <span className="bz-faint" style={{ fontSize: "0.78rem", marginLeft: "auto" }}>
                            {formatDateTime(ev.createdAt)}
                          </span>
                        </div>

                        <div
                          style={{
                            whiteSpace: "pre-wrap",
                            fontSize: "0.9rem",
                            color: "var(--ink)",
                            lineHeight: 1.5,
                          }}
                        >
                          {ev.content}
                        </div>

                        {(ev.toolCalls ||
                          ev.toolCallId ||
                          (ev.metadata && Object.keys(ev.metadata).length > 0)) && (
                          <details style={{ fontSize: "0.8rem", color: "var(--ink-2)" }}>
                            <summary style={{ cursor: "pointer" }}>
                              Tool Calls & Metadata
                              {ev.toolCallId ? ` (${ev.toolCallId})` : ""}
                            </summary>
                            <pre
                              className="bz-hash"
                              style={{
                                margin: "6px 0 0",
                                padding: 10,
                                backgroundColor: "var(--sunken)",
                                border: "1px solid var(--rule)",
                                borderRadius: 4,
                                overflowX: "auto",
                              }}
                            >
                              {JSON.stringify(
                                {
                                  ...(ev.toolCallId ? { toolCallId: ev.toolCallId } : {}),
                                  ...(ev.toolCalls ? { toolCalls: ev.toolCalls } : {}),
                                  metadata: ev.metadata,
                                },
                                null,
                                2
                              )}
                            </pre>
                          </details>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </Panel>
          )}

          {detailTab === "episodes" && (
            <Panel title="Compacted Episodic Memory & Deterministic Anchors">
              {episodesError && (
                <div style={{ marginBottom: 12 }}>
                  <Banner tone="danger" title="Failed to Load Episodes">
                    {episodesError}
                  </Banner>
                </div>
              )}

              {!selectedSessionId ? (
                <EmptyState title="Select a Context Session">
                  Choose a session on the left to inspect its compacted episodes.
                </EmptyState>
              ) : episodesLoading ? (
                <div style={{ display: "grid", gap: 12 }}>
                  <Skeleton h={90} />
                  <Skeleton h={90} />
                </div>
              ) : episodes.length === 0 ? (
                <EmptyState
                  title="No Compaction Episodes Yet"
                  action={
                    <Button
                      variant="secondary"
                      onClick={() => void handleCompactNow()}
                      disabled={isReadOnlyRole || compacting}
                    >
                      Compact Now
                    </Button>
                  }
                >
                  This session has not yet been compacted into episodic summaries.
                </EmptyState>
              ) : (
                <div style={{ display: "grid", gap: 14 }}>
                  {episodes.map((ep) => {
                    const anchors = ep.deterministicAnchors;
                    const extraAnchorKeys = Object.keys(anchors || {}).filter(
                      (k) =>
                        ![
                          "liquidCashUsdc",
                          "investedYieldUsdc",
                          "availableBalanceUsdc",
                          "safeToInvestUsdc",
                          "invariantCheckPassed",
                        ].includes(k)
                    );

                    return (
                      <Panel
                        key={ep.id}
                        title={`Episode #${ep.episodeIndex} · Events ${ep.startSeq}–${ep.endSeq}`}
                        actions={
                          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                            <Badge tone={anchors?.invariantCheckPassed ? "auto" : "danger"}>
                              {anchors?.invariantCheckPassed
                                ? "Invariant Solvency Verified"
                                : "Invariant Check Failed"}
                            </Badge>
                            <span className="bz-faint" style={{ fontSize: "0.8rem" }}>
                              {formatDateTime(ep.createdAt)}
                            </span>
                          </div>
                        }
                      >
                        <div style={{ display: "grid", gap: 14 }}>
                          <p style={{ margin: 0, color: "var(--ink)", fontSize: "0.94rem", lineHeight: 1.55 }}>
                            {ep.narrativeSummary}
                          </p>

                          <div
                            style={{
                              display: "grid",
                              gridTemplateColumns: "repeat(auto-fit, minmax(175px, 1fr))",
                              gap: 12,
                              padding: 12,
                              backgroundColor: "var(--sunken)",
                              border: "1px solid var(--rule)",
                              borderRadius: "var(--r-ctl)",
                            }}
                          >
                            <div>
                              <span className="bz-faint" style={{ fontSize: "0.75rem", display: "block" }}>
                                Liquid Cash (B_L)
                              </span>
                              <strong className="bz-fig" style={{ color: "var(--liquid)" }}>
                                {formatUsdc(anchors?.liquidCashUsdc, { symbol: true })}
                              </strong>
                            </div>
                            <div>
                              <span className="bz-faint" style={{ fontSize: "0.75rem", display: "block" }}>
                                Invested Yield (B_Y)
                              </span>
                              <strong className="bz-fig" style={{ color: "var(--invested)" }}>
                                {formatUsdc(anchors?.investedYieldUsdc, { symbol: true })}
                              </strong>
                            </div>
                            <div>
                              <span className="bz-faint" style={{ fontSize: "0.75rem", display: "block" }}>
                                Effective Available (B_E)
                              </span>
                              <strong className="bz-fig">
                                {formatUsdc(anchors?.availableBalanceUsdc, { symbol: true })}
                              </strong>
                            </div>
                            <div>
                              <span className="bz-faint" style={{ fontSize: "0.75rem", display: "block" }}>
                                Safe to Invest
                              </span>
                              <strong className="bz-fig">
                                {formatUsdc(anchors?.safeToInvestUsdc, { symbol: true })}
                              </strong>
                            </div>
                          </div>

                          {extraAnchorKeys.length > 0 && (
                            <details style={{ fontSize: "0.8rem", color: "var(--ink-2)" }}>
                              <summary style={{ cursor: "pointer" }}>
                                Additional Deterministic Anchors ({extraAnchorKeys.length})
                              </summary>
                              <pre
                                className="bz-hash"
                                style={{
                                  margin: "6px 0 0",
                                  padding: 10,
                                  backgroundColor: "var(--sunken)",
                                  border: "1px solid var(--rule)",
                                  borderRadius: 4,
                                  overflowX: "auto",
                                }}
                              >
                                {JSON.stringify(
                                  Object.fromEntries(
                                    extraAnchorKeys.map((k) => [k, anchors[k]])
                                  ),
                                  null,
                                  2
                                )}
                              </pre>
                            </details>
                          )}
                        </div>
                      </Panel>
                    );
                  })}
                </div>
              )}
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}
