import React, { useCallback, useEffect, useRef, useState } from "react";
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
  TextInput,
  type Column,
  type Tone,
} from "../primitives";
import { getActiveCompanyId, getAuthToken } from "../api/httpClient";
import {
  getOrchestrationRunDetail,
  listOrchestrationMachines,
  listOrchestrationRuns,
  resumeOrchestrationRun,
  type OrchestrationRunDto,
  type StateMachineDefDto,
  type StateTransitionDto,
} from "../api/swarmPhase5Api";
import { useAuth } from "../context/AuthContext";
import { useTreasury } from "../context/TreasuryContext";

const READ_ONLY_ROLES = new Set(["VIEWER", "AUDITOR", "AUDITOR_VIEWER"]);

type TransitionRecord = StateTransitionDto & {
  actorAgentName?: string | null;
  details?: string | Record<string, any> | null;
};

function formatTransitionDetails(
  details: unknown,
  fallbackReason?: string
): string | null {
  if (details == null) {
    return fallbackReason?.trim() || null;
  }
  if (typeof details === "string") {
    return details.trim() || fallbackReason?.trim() || null;
  }
  if (typeof details === "object") {
    const record = details as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 0) {
      return fallbackReason?.trim() || null;
    }
    if (keys.length === 1 && typeof record.reason === "string") {
      return record.reason.trim() || fallbackReason?.trim() || null;
    }
    return JSON.stringify(record);
  }
  return String(details);
}

function statusTone(status: string): Tone {
  const s = (status || "").toUpperCase();
  if (s === "COMPLETED" || s === "SETTLED" || s === "APPROVED" || s === "ACTIVE") return "auto";
  if (s === "WAITING_APPROVAL" || s === "PAUSED" || s === "PENDING" || s.includes("WAITING"))
    return "gate";
  if (s === "FAILED" || s === "REJECTED" || s === "ERROR" || s === "CANCELLED" || s === "HALTED")
    return "danger";
  if (s === "RUNNING" || s === "IN_PROGRESS") return "info";
  return "neutral";
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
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

function isWaitingApproval(run: OrchestrationRunDto | null): boolean {
  if (!run) return false;
  const st = (run.status || "").toUpperCase();
  const cs = (run.currentState || "").toUpperCase();
  return (
    cs === "WAITING_APPROVAL" ||
    st === "WAITING_APPROVAL" ||
    st === "PAUSED" ||
    cs.includes("WAITING_APPROVAL") ||
    cs === "AWAITING_HUMAN_APPROVAL" ||
    cs === "SPRS_APPROVAL_REQUIRED" ||
    cs === "ESCALATED_TO_SPRS"
  );
}

export function WorkflowsView() {
  const { role, demoMode, token: authToken, tenant } = useAuth();
  const { currentUser } = useTreasury();

  const resolvedRole = (role || currentUser?.role || "").trim().toUpperCase();
  const isReadOnlyRole = !demoMode && (!resolvedRole || READ_ONLY_ROLES.has(resolvedRole));

  // State Machine Definitions
  const [machines, setMachines] = useState<StateMachineDefDto[]>([]);
  const [machinesLoading, setMachinesLoading] = useState<boolean>(true);
  const [machinesError, setMachinesError] = useState<string | null>(null);
  const [selectedMachineName, setSelectedMachineName] = useState<string>("");
  const [focusedStateNode, setFocusedStateNode] = useState<string | null>(null);

  // Orchestration Runs
  const [runs, setRuns] = useState<OrchestrationRunDto[]>([]);
  const [runsLoading, setRunsLoading] = useState<boolean>(true);
  const [runsError, setRunsError] = useState<string | null>(null);
  const [machineFilter, setMachineFilter] = useState<string>("ALL");

  // Run Inspector
  const [selectedRunId, setSelectedRunId] = useState<string>("");
  const [inspectedRun, setInspectedRun] = useState<OrchestrationRunDto | null>(null);
  const [inspectedTransitions, setInspectedTransitions] = useState<StateTransitionDto[]>([]);
  const [detailLoading, setDetailLoading] = useState<boolean>(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  // Resume Controls
  const [resumeReason, setResumeReason] = useState<string>("");
  const [resumeSignature, setResumeSignature] = useState<string>("");
  const [resumingDecision, setResumingDecision] = useState<"APPROVE" | "REJECT" | null>(null);
  const [resumeFeedback, setResumeFeedback] = useState<{
    tone: Tone;
    title?: string;
    message: string;
  } | null>(null);

  // SSE status
  const [sseState, setSseState] = useState<"disconnected" | "connecting" | "connected" | "error">(
    "disconnected"
  );
  const selectedRunIdRef = useRef<string>("");
  selectedRunIdRef.current = selectedRunId;

  const loadMachinesAndRuns = useCallback(async () => {
    setMachinesLoading(true);
    setRunsLoading(true);
    setMachinesError(null);
    setRunsError(null);

    const [machinesRes, runsRes] = await Promise.all([
      listOrchestrationMachines(),
      listOrchestrationRuns(),
    ]);

    if (machinesRes.success && machinesRes.data && Array.isArray(machinesRes.data.machines)) {
      const mList = machinesRes.data.machines;
      setMachines(mList);
      setSelectedMachineName((prev) =>
        prev && mList.some((m) => m.name === prev) ? prev : mList[0]?.name || ""
      );
    } else {
      setMachines([]);
      setMachinesError(machinesRes.error || "Failed to load state machine definitions.");
    }
    setMachinesLoading(false);

    if (runsRes.success && runsRes.data && Array.isArray(runsRes.data.runs)) {
      const rList = runsRes.data.runs;
      setRuns(rList);
      setSelectedRunId((prev) =>
        prev && rList.some((r) => r.runId === prev) ? prev : rList[0]?.runId || ""
      );
    } else {
      setRuns([]);
      setRunsError(runsRes.error || "Failed to load orchestration runs.");
    }
    setRunsLoading(false);
  }, []);

  const loadRunDetail = useCallback(async (runId: string) => {
    if (!runId) {
      setInspectedRun(null);
      setInspectedTransitions([]);
      return;
    }
    setDetailLoading(true);
    setDetailError(null);

    const res = await getOrchestrationRunDetail(runId);
    setDetailLoading(false);

    if (res.success && res.data && res.data.run) {
      setInspectedRun(res.data.run);
      setInspectedTransitions(
        Array.isArray(res.data.transitions) ? res.data.transitions : []
      );
      if (res.data.run.machineName) {
        setSelectedMachineName(res.data.run.machineName);
      }
    } else {
      setInspectedRun(null);
      setInspectedTransitions([]);
      setDetailError(res.error || "Failed to load workflow run details.");
    }
  }, []);

  useEffect(() => {
    void loadMachinesAndRuns();
  }, [loadMachinesAndRuns]);

  useEffect(() => {
    if (selectedRunId) {
      void loadRunDetail(selectedRunId);
    } else {
      setInspectedRun(null);
      setInspectedTransitions([]);
    }
  }, [selectedRunId, loadRunDetail]);

  // Live SSE auto-refresh on `state_machine:transition`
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

    const handleTransitionEvent = () => {
      void loadMachinesAndRuns();
      if (selectedRunIdRef.current) {
        void loadRunDetail(selectedRunIdRef.current);
      }
    };

    es.onopen = () => setSseState("connected");
    es.onerror = () => setSseState("error");
    es.addEventListener("state_machine:transition", handleTransitionEvent);
    es.onmessage = (e: MessageEvent) => {
      try {
        const parsed = JSON.parse(e.data);
        if (parsed?.type === "state_machine:transition") {
          handleTransitionEvent();
        }
      } catch {
        // Ignore non-JSON message
      }
    };

    return () => {
      es.close();
      setSseState("disconnected");
    };
  }, [authToken, tenant?.companyId, loadMachinesAndRuns, loadRunDetail]);

  const handleResumeRun = async (decision: "APPROVE" | "REJECT") => {
    if (isReadOnlyRole || !inspectedRun || resumingDecision) return;

    setResumingDecision(decision);
    setResumeFeedback(null);

    const res = await resumeOrchestrationRun(inspectedRun.runId, {
      decision,
      adminInstruction: resumeReason.trim() || undefined,
      reason: resumeReason.trim() || undefined,
      adminSignature: resumeSignature.trim() || undefined,
    });
    setResumingDecision(null);

    if (res.success && res.data) {
      const updatedRun = res.data.run;
      setResumeFeedback({
        tone: decision === "APPROVE" ? "auto" : "info",
        title:
          decision === "APPROVE"
            ? "Workflow Approved & Resumed"
            : "Workflow Rejected & Halted",
        message: `Run ${updatedRun.runId} transitioned to ${updatedRun.currentState} (${updatedRun.status}).`,
      });
      setResumeReason("");
      setResumeSignature("");
      await Promise.all([loadMachinesAndRuns(), loadRunDetail(inspectedRun.runId)]);
    } else {
      setResumeFeedback({
        tone: "danger",
        title: "Could Not Resume Workflow",
        message: res.error || "Failed to resume orchestration run.",
      });
    }
  };

  const activeMachine =
    machines.find((m) => m.name === selectedMachineName) || machines[0] || null;

  const isInspectingActiveMachine =
    Boolean(inspectedRun && activeMachine && inspectedRun.machineName === activeMachine.name);

  const visitedStates = new Set<string>();
  const executedTransitionPairs = new Set<string>();
  if (isInspectingActiveMachine && inspectedRun) {
    for (const tr of inspectedTransitions) {
      if (tr.fromState) visitedStates.add(tr.fromState);
      if (tr.toState) visitedStates.add(tr.toState);
      executedTransitionPairs.add(`${tr.fromState}::${tr.toState}`);
    }
  }

  const filteredRuns =
    machineFilter === "ALL"
      ? runs
      : runs.filter((r) => r.machineName === machineFilter);

  const runColumns: Column<OrchestrationRunDto>[] = [
    {
      key: "runId",
      header: "Run ID",
      render: (r) => (
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <CopyChip value={r.runId} label="run id" />
        </div>
      ),
    },
    {
      key: "machineName",
      header: "State Machine",
      render: (r) => (
        <div>
          <strong style={{ color: "var(--ink)" }}>{r.machineName}</strong>
          <div className="bz-hash bz-faint" style={{ fontSize: "0.75rem" }}>
            {r.instanceId}
          </div>
        </div>
      ),
    },
    {
      key: "currentState",
      header: "Current State",
      render: (r) => (
        <Badge tone={statusTone(r.currentState)} hollow>
          {r.currentState}
        </Badge>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (r) => <Badge tone={statusTone(r.status)}>{r.status}</Badge>,
    },
    {
      key: "actor",
      header: "Actor / SPRS",
      render: (r) => (
        <div style={{ display: "grid", gap: 2 }}>
          <span style={{ fontSize: "0.84rem", color: "var(--ink-2)" }}>
            {r.actorAgent || "Orchestrator"}
          </span>
          {r.sprsRequestId && (
            <span className="bz-hash bz-faint" style={{ fontSize: "0.74rem" }}>
              SPRS: {r.sprsRequestId}
            </span>
          )}
        </div>
      ),
    },
    {
      key: "updatedAt",
      header: "Updated",
      render: (r) => (
        <span className="bz-muted" style={{ fontSize: "0.82rem" }}>
          {formatDateTime(r.updatedAt)}
        </span>
      ),
    },
    {
      key: "action",
      header: "Inspect",
      align: "r",
      render: (r) => (
        <Button
          variant={r.runId === selectedRunId ? "primary" : "secondary"}
          style={{ padding: "4px 12px", fontSize: "0.8rem" }}
          onClick={() => {
            setSelectedRunId(r.runId);
            setResumeFeedback(null);
          }}
        >
          {r.runId === selectedRunId ? "Inspecting" : "Inspect"}
        </Button>
      ),
    },
  ];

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
            Reactive State Machines & Orchestration
          </h2>
          <p className="bz-muted" style={{ margin: "4px 0 0", maxWidth: "75ch" }}>
            Visualize the 5 deterministic treasury state machine pipelines, monitor live transition events via SSE, and approve or reject runs paused at human permission gates (`WAITING_APPROVAL`).
          </p>
        </div>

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
            variant="secondary"
            onClick={() => void loadMachinesAndRuns()}
            loading={machinesLoading || runsLoading}
          >
            Refresh
          </Button>
        </div>
      </header>

      {isReadOnlyRole && (
        <Banner tone="gate" title={`Read-Only Role (${resolvedRole || "VIEWER"})`}>
          You can inspect all 5 state machines, run histories, and transition timelines. Resuming paused (`WAITING_APPROVAL`) workflows is disabled for read-only roles.
        </Banner>
      )}

      {resumeFeedback && (
        <Banner tone={resumeFeedback.tone} title={resumeFeedback.title}>
          {resumeFeedback.message}
        </Banner>
      )}

      {/* 5 State Machine Diagram / Pipeline Visualizer */}
      <Panel
        title="State Machine Pipeline Visualizer"
        actions={
          machines.length > 0 && (
            <div style={{ minWidth: 260 }}>
              <Select<string>
                value={activeMachine?.name || ""}
                onChange={(val) => {
                  setSelectedMachineName(val);
                  setFocusedStateNode(null);
                }}
                options={machines.map((m) => ({
                  value: m.name,
                  label: m.label || m.name,
                }))}
              />
            </div>
          )
        }
      >
        {machinesError && (
          <div style={{ marginBottom: 12 }}>
            <Banner tone="danger" title="Failed to Load State Machines">
              {machinesError}
            </Banner>
          </div>
        )}

        {machinesLoading ? (
          <div style={{ display: "grid", gap: 12 }}>
            <Skeleton h={32} />
            <Skeleton h={80} />
          </div>
        ) : !activeMachine ? (
          <EmptyState title="No State Machines Available">
            The orchestration service returned zero state machine definitions.
          </EmptyState>
        ) : (
          <div style={{ display: "grid", gap: 16 }}>
            {/* Machine switcher pills */}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {machines.map((m) => {
                const isSelected = m.name === activeMachine.name;
                return (
                  <Button
                    key={m.name}
                    variant={isSelected ? "primary" : "secondary"}
                    style={{ padding: "6px 12px", fontSize: "0.82rem" }}
                    onClick={() => {
                      setSelectedMachineName(m.name);
                      setFocusedStateNode(null);
                    }}
                  >
                    {m.label || m.name}
                  </Button>
                );
              })}
            </div>

            <div>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <strong style={{ fontSize: "1.02rem", color: "var(--ink)" }}>
                  {activeMachine.label || activeMachine.name}
                </strong>
                <span className="bz-hash bz-faint" style={{ fontSize: "0.8rem" }}>
                  {activeMachine.name}
                </span>
                {isInspectingActiveMachine && inspectedRun && (
                  <Badge tone={statusTone(inspectedRun.currentState)}>
                    Active Run State: {inspectedRun.currentState}
                  </Badge>
                )}
              </div>
              <p className="bz-muted" style={{ margin: "4px 0 0", fontSize: "0.88rem" }}>
                {activeMachine.description}
              </p>
            </div>

            {/* Pipeline Nodes */}
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 8,
                alignItems: "center",
                padding: 14,
                backgroundColor: "var(--sunken)",
                border: "1px solid var(--rule)",
                borderRadius: "var(--r-ctl)",
              }}
            >
              {activeMachine.states.map((st, idx) => {
                const isCurrent =
                  isInspectingActiveMachine && inspectedRun?.currentState === st;
                const isCompleted =
                  isInspectingActiveMachine && !isCurrent && visitedStates.has(st);
                const isFocused = focusedStateNode === st;

                const borderColor = isCurrent
                  ? statusTone(st) === "gate"
                    ? "var(--gate)"
                    : statusTone(st) === "danger"
                    ? "var(--danger)"
                    : "var(--info)"
                  : isCompleted
                  ? "var(--auto)"
                  : isFocused
                  ? "var(--ink)"
                  : "var(--rule-strong)";

                const bgColor = isCurrent
                  ? statusTone(st) === "gate"
                    ? "var(--gate-bg)"
                    : statusTone(st) === "danger"
                    ? "var(--danger-bg)"
                    : "var(--info-bg)"
                  : isCompleted
                  ? "var(--auto-bg)"
                  : "var(--surface)";

                return (
                  <React.Fragment key={st}>
                    <button
                      type="button"
                      onClick={() => setFocusedStateNode((prev) => (prev === st ? null : st))}
                      style={{
                        padding: "8px 12px",
                        borderRadius: "var(--r-ctl)",
                        border: `2px solid ${borderColor}`,
                        backgroundColor: bgColor,
                        color: "var(--ink)",
                        cursor: "pointer",
                        display: "grid",
                        gap: 2,
                        textAlign: "left",
                      }}
                    >
                      <span className="bz-hash" style={{ fontWeight: 600, fontSize: "0.8rem" }}>
                        {st}
                      </span>
                      {(isCurrent || isCompleted) && (
                        <span
                          style={{
                            fontSize: "0.7rem",
                            fontWeight: 600,
                            color: isCurrent ? "var(--ink)" : "var(--auto)",
                          }}
                        >
                          {isCurrent ? "● CURRENT" : "✓ VISITED"}
                        </span>
                      )}
                    </button>
                    {idx < activeMachine.states.length - 1 && (
                      <span
                        aria-hidden="true"
                        className="bz-faint"
                        style={{ fontWeight: 600, fontSize: "1rem" }}
                      >
                        →
                      </span>
                    )}
                  </React.Fragment>
                );
              })}
            </div>

            {/* Transitions Map */}
            <div>
              <div
                className="bz-faint"
                style={{ fontSize: "0.78rem", fontWeight: 600, marginBottom: 8 }}
              >
                Defined State Transitions ({activeMachine.transitions.length})
                {focusedStateNode ? ` · Filtering by "${focusedStateNode}"` : ""}
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {activeMachine.transitions
                  .filter(
                    (tr) =>
                      !focusedStateNode ||
                      tr.from === focusedStateNode ||
                      tr.to === focusedStateNode
                  )
                  .map((tr, i) => {
                    const hitInRun = executedTransitionPairs.has(`${tr.from}::${tr.to}`);
                    return (
                      <div
                        key={`${tr.from}-${tr.trigger}-${tr.to}-${i}`}
                        style={{
                          padding: "6px 10px",
                          borderRadius: 4,
                          border: `1px solid ${hitInRun ? "var(--auto)" : "var(--rule)"}`,
                          backgroundColor: hitInRun ? "var(--auto-bg)" : "var(--surface)",
                          fontSize: "0.78rem",
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                        }}
                      >
                        <span className="bz-hash">{tr.from}</span>
                        <span className="bz-faint">─[{tr.trigger}]→</span>
                        <span className="bz-hash">{tr.to}</span>
                      </div>
                    );
                  })}
              </div>
            </div>
          </div>
        )}
      </Panel>

      {/* Run History & Run Inspector */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(380px, 1fr))",
          gap: 16,
          alignItems: "start",
        }}
      >
        <Panel
          title={`Workflow Run History (${filteredRuns.length})`}
          actions={
            <div style={{ minWidth: 210 }}>
              <Select<string>
                value={machineFilter}
                onChange={setMachineFilter}
                options={[
                  { value: "ALL", label: "All State Machines" },
                  ...machines.map((m) => ({
                    value: m.name,
                    label: m.label || m.name,
                  })),
                ]}
              />
            </div>
          }
        >
          {runsError && (
            <div style={{ marginBottom: 12 }}>
              <Banner tone="danger" title="Failed to Load Runs">
                {runsError}
              </Banner>
            </div>
          )}

          {runsLoading ? (
            <div style={{ display: "grid", gap: 10 }}>
              <Skeleton h={36} />
              <Skeleton h={36} />
              <Skeleton h={36} />
            </div>
          ) : (
            <DataTable
              columns={runColumns}
              rows={filteredRuns}
              rowKey={(r) => r.runId}
              empty={
                <EmptyState title="No Orchestration Runs Recorded">
                  Triggered treasury workflows (invoice settlement, yield sweeps, SPRS gates) will appear here.
                </EmptyState>
              }
            />
          )}
        </Panel>

        <Panel
          title="Run Inspector & Gate Resume"
          actions={
            inspectedRun && (
              <Badge tone={statusTone(inspectedRun.status)}>{inspectedRun.status}</Badge>
            )
          }
        >
          {detailError && (
            <div style={{ marginBottom: 12 }}>
              <Banner tone="danger" title="Failed to Load Run Details">
                {detailError}
              </Banner>
            </div>
          )}

          {!selectedRunId ? (
            <EmptyState title="Select a Run to Inspect">
              Click "Inspect" on any row in Workflow Run History to view its transition timeline and resume controls.
            </EmptyState>
          ) : detailLoading ? (
            <div style={{ display: "grid", gap: 12 }}>
              <Skeleton h={48} />
              <Skeleton h={90} />
            </div>
          ) : !inspectedRun ? (
            <EmptyState title="Run Not Found">
              Unable to load details for run {selectedRunId}.
            </EmptyState>
          ) : (
            <div style={{ display: "grid", gap: 16 }}>
              <dl className="bz-kv" style={{ fontSize: "0.86rem" }}>
                <dt>Run ID</dt>
                <dd>
                  <CopyChip value={inspectedRun.runId} label="run id" />
                </dd>
                <dt>Machine</dt>
                <dd className="bz-hash">{inspectedRun.machineName}</dd>
                <dt>Instance ID</dt>
                <dd className="bz-hash">{inspectedRun.instanceId}</dd>
                <dt>Current State</dt>
                <dd>
                  <Badge tone={statusTone(inspectedRun.currentState)} hollow>
                    {inspectedRun.currentState}
                  </Badge>
                </dd>
                <dt>Actor Agent</dt>
                <dd>{inspectedRun.actorAgent || "Orchestrator"}</dd>
                {inspectedRun.trigger && (
                  <>
                    <dt>Last Trigger</dt>
                    <dd className="bz-hash">{inspectedRun.trigger}</dd>
                  </>
                )}
                {inspectedRun.sprsRequestId && (
                  <>
                    <dt>SPRS Request</dt>
                    <dd>
                      <CopyChip value={inspectedRun.sprsRequestId} label="sprs request id" />
                    </dd>
                  </>
                )}
                <dt>Created</dt>
                <dd>{formatDateTime(inspectedRun.createdAt)}</dd>
                <dt>Updated</dt>
                <dd>{formatDateTime(inspectedRun.updatedAt)}</dd>
              </dl>

              {/* Human Gate Resume Controls when WAITING_APPROVAL */}
              {isWaitingApproval(inspectedRun) && (
                <div
                  style={{
                    padding: 14,
                    borderRadius: "var(--r-ctl)",
                    backgroundColor: "var(--gate-bg)",
                    border: "1px solid var(--gate)",
                    display: "grid",
                    gap: 12,
                  }}
                >
                  <div>
                    <strong style={{ color: "var(--ink)", display: "block" }}>
                      Human Approval Gate Active (WAITING_APPROVAL)
                    </strong>
                    <span className="bz-muted" style={{ fontSize: "0.84rem" }}>
                      Approve to advance this state machine run or reject to halt execution with an audit instruction.
                    </span>
                  </div>

                  <Field label="Admin Instruction / Reason">
                    {(id) => (
                      <TextInput
                        id={id}
                        value={resumeReason}
                        disabled={isReadOnlyRole || Boolean(resumingDecision)}
                        placeholder="e.g. Verified vendor invoice out-of-band; cleared to settle."
                        onChange={(e) => setResumeReason(e.target.value)}
                      />
                    )}
                  </Field>

                  <Field label="Admin EIP-712 Signature (Optional)">
                    {(id) => (
                      <TextInput
                        id={id}
                        className="bz-hash"
                        value={resumeSignature}
                        disabled={isReadOnlyRole || Boolean(resumingDecision)}
                        placeholder="0x..."
                        onChange={(e) => setResumeSignature(e.target.value)}
                      />
                    )}
                  </Field>

                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <Button
                      loading={resumingDecision === "APPROVE"}
                      disabled={isReadOnlyRole || resumingDecision === "REJECT"}
                      onClick={() => void handleResumeRun("APPROVE")}
                    >
                      Approve & Resume
                    </Button>
                    <Button
                      variant="danger"
                      loading={resumingDecision === "REJECT"}
                      disabled={isReadOnlyRole || resumingDecision === "APPROVE"}
                      onClick={() => void handleResumeRun("REJECT")}
                    >
                      Reject & Halt
                    </Button>
                  </div>
                </div>
              )}

              {inspectedRun.payload && Object.keys(inspectedRun.payload).length > 0 && (
                <details style={{ fontSize: "0.82rem", color: "var(--ink-2)" }}>
                  <summary style={{ cursor: "pointer", fontWeight: 600 }}>
                    Run Context Payload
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
                    {JSON.stringify(inspectedRun.payload, null, 2)}
                  </pre>
                </details>
              )}

              {/* Transition Timeline */}
              <div>
                <h4
                  style={{
                    margin: "0 0 8px",
                    fontSize: "var(--fs-0)",
                    color: "var(--ink-2)",
                    textTransform: "uppercase",
                  }}
                >
                  State Transition Timeline ({inspectedTransitions.length})
                </h4>

                {inspectedTransitions.length === 0 ? (
                  <EmptyState title="No Transitions Recorded Yet">
                    State transitions will appear chronologically as this run advances.
                  </EmptyState>
                ) : (
                  <ol className="bz-chain">
                    {inspectedTransitions.map((tr: TransitionRecord, idx) => {
                      const actor = tr.actorAgentName ?? tr.actorAgent ?? "System";
                      const detailText = formatTransitionDetails(
                        tr.details ?? tr.reason,
                        tr.reason
                      );
                      return (
                        <li key={tr.id || `${tr.fromState}-${tr.toState}-${idx}`}>
                          <span className="bz-seq">#{idx + 1}</span>
                          <div style={{ display: "grid", gap: 4 }}>
                            <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                              <span className="bz-hash" style={{ fontSize: "0.82rem" }}>
                                {tr.fromState}
                              </span>
                              <span className="bz-faint">→</span>
                              <Badge tone={statusTone(tr.toState)} hollow>
                                {tr.toState}
                              </Badge>
                            </div>
                            <div style={{ fontSize: "0.82rem", color: "var(--ink-2)" }}>
                              Trigger: <strong className="bz-hash">{tr.trigger}</strong>
                              {` · By ${actor}`}
                            </div>
                            {detailText && (
                              <div style={{ fontSize: "0.82rem", color: "var(--ink)" }}>
                                {detailText}
                              </div>
                            )}
                            <div className="bz-faint" style={{ fontSize: "0.75rem" }}>
                              {formatDateTime(tr.createdAt)}
                            </div>
                          </div>
                          <span />
                        </li>
                      );
                    })}
                  </ol>
                )}
              </div>
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}
