import { Fragment, useCallback, useEffect, useState } from "react";
import {
  getAuditTrail,
  type AuditTrailEvent,
} from "../api/auditPhase3Api";
import { formatUsdc } from "../money";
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
  TextInput,
} from "../primitives";

const PAGE_SIZE = 25;
type ExecutionModeFilter = "" | "true" | "false";

function formatTimestamp(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

function formatJsonValue(value: unknown): string {
  if (value === undefined) return "undefined";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function SnapshotDiffViewer({
  before,
  after,
}: {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}) {
  const beforeObj = before && typeof before === "object" ? before : {};
  const afterObj = after && typeof after === "object" ? after : {};

  const allKeys = Array.from(
    new Set([...Object.keys(beforeObj), ...Object.keys(afterObj)])
  ).sort();

  const changedKeys = new Set<string>();
  for (const key of allKeys) {
    const bStr = key in beforeObj ? JSON.stringify(beforeObj[key]) : "__MISSING__";
    const aStr = key in afterObj ? JSON.stringify(afterObj[key]) : "__MISSING__";
    if (bStr !== aStr) {
      changedKeys.add(key);
    }
  }

  return (
    <div
      style={{
        display: "grid",
        gap: 12,
        padding: "14px 16px",
        background: "var(--sunken)",
        borderRadius: "var(--r-panel)",
        border: "1px solid var(--rule)",
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 8,
        }}
      >
        <strong style={{ fontSize: "var(--fs-0)", color: "var(--ink)" }}>
          State Snapshot Diff (Before → After)
        </strong>
        <Badge tone={changedKeys.size > 0 ? "gate" : "neutral"}>
          {changedKeys.size === 0
            ? "No field delta"
            : `${changedKeys.size} field${changedKeys.size === 1 ? "" : "s"} changed`}
        </Badge>
      </div>

      {allKeys.length === 0 ? (
        <div style={{ fontSize: "var(--fs-0)", color: "var(--ink-3)", fontStyle: "italic" }}>
          Both pre-state and post-state snapshots are empty for this audit event.
        </div>
      ) : (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))",
            gap: 12,
          }}
        >
          {/* Before Panel */}
          <div
            style={{
              background: "var(--surface)",
              border: "1px solid var(--rule)",
              borderRadius: "var(--r-ctl)",
              overflow: "hidden",
            }}
          >
            <div
              style={{
                padding: "8px 12px",
                borderBottom: "1px solid var(--rule)",
                fontSize: "0.78rem",
                fontWeight: 600,
                color: "var(--ink-2)",
                background: "var(--paper)",
                textTransform: "uppercase",
                letterSpacing: "0.04em",
              }}
            >
              Before (pre_state_snapshot)
            </div>
            <div
              style={{
                padding: 10,
                fontFamily: "var(--font-hash)",
                fontSize: "0.78rem",
                lineHeight: 1.5,
                maxHeight: 320,
                overflowY: "auto",
                display: "grid",
                gap: 4,
              }}
            >
              {allKeys.map(key => {
                const exists = key in beforeObj;
                const isChanged = changedKeys.has(key);
                return (
                  <div
                    key={`pre-${key}`}
                    style={{
                      padding: "4px 8px",
                      borderRadius: 4,
                      background: isChanged ? "var(--danger-bg)" : "transparent",
                      borderLeft: isChanged
                        ? "3px solid var(--danger)"
                        : "3px solid transparent",
                      color: isChanged ? "var(--ink)" : "var(--ink-2)",
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-word",
                    }}
                  >
                    <span style={{ fontWeight: 600, color: "var(--ink)" }}>
                      &quot;{key}&quot;
                    </span>
                    {": "}
                    {exists ? (
                      <span>{formatJsonValue(beforeObj[key])}</span>
                    ) : (
                      <span style={{ color: "var(--ink-3)", fontStyle: "italic" }}>
                        (not present)
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* After Panel */}
          <div
            style={{
              background: "var(--surface)",
              border: "1px solid var(--rule)",
              borderRadius: "var(--r-ctl)",
              overflow: "hidden",
            }}
          >
            <div
              style={{
                padding: "8px 12px",
                borderBottom: "1px solid var(--rule)",
                fontSize: "0.78rem",
                fontWeight: 600,
                color: "var(--ink-2)",
                background: "var(--paper)",
                textTransform: "uppercase",
                letterSpacing: "0.04em",
              }}
            >
              After (post_state_snapshot)
            </div>
            <div
              style={{
                padding: 10,
                fontFamily: "var(--font-hash)",
                fontSize: "0.78rem",
                lineHeight: 1.5,
                maxHeight: 320,
                overflowY: "auto",
                display: "grid",
                gap: 4,
              }}
            >
              {allKeys.map(key => {
                const exists = key in afterObj;
                const isChanged = changedKeys.has(key);
                return (
                  <div
                    key={`post-${key}`}
                    style={{
                      padding: "4px 8px",
                      borderRadius: 4,
                      background: isChanged ? "var(--auto-bg)" : "transparent",
                      borderLeft: isChanged
                        ? "3px solid var(--auto)"
                        : "3px solid transparent",
                      color: isChanged ? "var(--ink)" : "var(--ink-2)",
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-word",
                    }}
                  >
                    <span style={{ fontWeight: 600, color: "var(--ink)" }}>
                      &quot;{key}&quot;
                    </span>
                    {": "}
                    {exists ? (
                      <span>{formatJsonValue(afterObj[key])}</span>
                    ) : (
                      <span style={{ color: "var(--ink-3)", fontStyle: "italic" }}>
                        (removed)
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function AuditTrailView() {
  const [events, setEvents] = useState<AuditTrailEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  // Filter inputs
  const [accountInput, setAccountInput] = useState("");
  const [actionTypeInput, setActionTypeInput] = useState("");
  const [actorInput, setActorInput] = useState("");
  const [modeInput, setModeInput] = useState<ExecutionModeFilter>("");

  // Applied filters
  const [appliedFilters, setAppliedFilters] = useState<{
    accountId: string;
    actionType: string;
    actor: string;
    autonomous: ExecutionModeFilter;
  }>({
    accountId: "",
    actionType: "",
    actor: "",
    autonomous: "",
  });

  const loadTrail = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await getAuditTrail({
      limit: PAGE_SIZE,
      offset,
      accountId: appliedFilters.accountId || undefined,
      actionType: appliedFilters.actionType || undefined,
      actor: appliedFilters.actor || undefined,
      autonomous: appliedFilters.autonomous,
    });

    if (!res.success || !res.data) {
      setError(res.error || "Failed to load Immutable Audit Trail.");
      setEvents([]);
      setTotal(0);
    } else {
      setEvents(res.data.events);
      setTotal(res.data.total);
    }
    setLoading(false);
  }, [offset, appliedFilters]);

  useEffect(() => {
    void loadTrail();
  }, [loadTrail]);

  const handleApplyFilters = (e: React.FormEvent) => {
    e.preventDefault();
    setOffset(0);
    setAppliedFilters({
      accountId: accountInput.trim(),
      actionType: actionTypeInput.trim(),
      actor: actorInput.trim(),
      autonomous: modeInput,
    });
  };

  const handleClearFilters = () => {
    setAccountInput("");
    setActionTypeInput("");
    setActorInput("");
    setModeInput("");
    setOffset(0);
    setAppliedFilters({
      accountId: "",
      actionType: "",
      actor: "",
      autonomous: "",
    });
  };

  const toggleExpand = (rowId: string) => {
    setExpandedIds(prev => ({ ...prev, [rowId]: !prev[rowId] }));
  };

  const hasFilters = Boolean(
    appliedFilters.accountId ||
      appliedFilters.actionType ||
      appliedFilters.actor ||
      appliedFilters.autonomous
  );
  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + events.length, total);
  const canPrev = offset > 0;
  const canNext = offset + PAGE_SIZE < total;

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {/* Header */}
      <header
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          gap: 16,
          flexWrap: "wrap",
        }}
      >
        <div>
          <h2 style={{ font: "600 var(--fs-4)/1.1 var(--font-figure)", margin: 0, color: "var(--ink)" }}>
            Immutable Audit Trail
          </h2>
          <p style={{ margin: "6px 0 0", maxWidth: "72ch", color: "var(--ink-2)", fontSize: "var(--fs-1)" }}>
            Forensic log of every autonomous agent execution and human officer authorization,
            complete with pre-state and post-state JSON snapshots and Arc Testnet transaction references.
          </p>
        </div>

        <Button variant="secondary" onClick={() => void loadTrail()} disabled={loading}>
          Refresh
        </Button>
      </header>

      {/* Filter Bar */}
      <Panel title="Filter Audit Events">
        <form
          onSubmit={handleApplyFilters}
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))",
            gap: 12,
            alignItems: "end",
          }}
        >
          <Field label="Account ID">
            {(id, describedBy) => (
              <TextInput
                id={id}
                aria-describedby={describedBy}
                placeholder="e.g. acc_operating"
                value={accountInput}
                onChange={e => setAccountInput(e.target.value)}
              />
            )}
          </Field>

          <Field label="Action Type">
            {(id, describedBy) => (
              <TextInput
                id={id}
                aria-describedby={describedBy}
                placeholder="e.g. YIELD_RECALL"
                value={actionTypeInput}
                onChange={e => setActionTypeInput(e.target.value)}
              />
            )}
          </Field>

          <Field label="Actor">
            {(id, describedBy) => (
              <TextInput
                id={id}
                aria-describedby={describedBy}
                placeholder="e.g. TreasuryAgent or email"
                value={actorInput}
                onChange={e => setActorInput(e.target.value)}
              />
            )}
          </Field>

          <Field label="Execution Mode">
            {id => (
              <Select<ExecutionModeFilter>
                id={id}
                value={modeInput}
                onChange={setModeInput}
                options={[
                  { value: "", label: "All" },
                  { value: "true", label: "Autonomous Agent" },
                  { value: "false", label: "Human Officer" },
                ]}
              />
            )}
          </Field>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", paddingBottom: 2 }}>
            <Button type="submit" variant="primary" disabled={loading}>
              Apply
            </Button>
            {hasFilters && (
              <Button type="button" variant="quiet" onClick={handleClearFilters} disabled={loading}>
                Clear
              </Button>
            )}
          </div>
        </form>
      </Panel>

      {/* Audit Events Table */}
      <Panel
        title="Audit Event Stream"
        actions={
          <span style={{ fontSize: "var(--fs-0)", color: "var(--ink-2)" }}>
            {loading ? "Loading…" : `${total.toLocaleString()} event${total === 1 ? "" : "s"}`}
          </span>
        }
      >
        {error ? (
          <Banner tone="danger" title="Failed to Load Audit Trail">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
              <span>{error}</span>
              <Button variant="secondary" onClick={() => void loadTrail()}>
                Retry
              </Button>
            </div>
          </Banner>
        ) : loading ? (
          <div style={{ display: "grid", gap: 12 }}>
            <Skeleton h={34} />
            <Skeleton h={48} />
            <Skeleton h={48} />
            <Skeleton h={48} />
            <Skeleton h={48} />
          </div>
        ) : events.length === 0 ? (
          <EmptyState
            title={hasFilters ? "No matching audit events" : "No audit events recorded yet"}
            action={
              hasFilters ? (
                <Button variant="secondary" onClick={handleClearFilters}>
                  Clear Filters
                </Button>
              ) : undefined
            }
          >
            <p style={{ margin: "6px 0 0", color: "var(--ink-2)", fontSize: "var(--fs-0)" }}>
              {hasFilters
                ? "Try broadening your filters or switching execution mode to All."
                : "Autonomous agent actions and human officer decisions will be streamed here."}
            </p>
          </EmptyState>
        ) : (
          <>
            <div className="bz-tablewrap">
              <table className="bz-table">
                <thead>
                  <tr>
                    <th>Timestamp</th>
                    <th>Action Type</th>
                    <th>Actor &amp; Mode</th>
                    <th>Account ID</th>
                    <th className="r">Amount (USDC)</th>
                    <th>Reason &amp; Tx</th>
                    <th className="r">State Diff</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((ev, idx) => {
                    const rowId = ev.log_id || `${ev.timestamp}-${ev.action_type}-${idx}`;
                    const isExpanded = Boolean(expandedIds[rowId]);
                    const txUrl = ev.tx_hash
                      ? `https://testnet.arcscan.app/tx/${encodeURIComponent(ev.tx_hash)}`
                      : null;

                    return (
                      <Fragment key={rowId}>
                        <tr>
                          <td style={{ whiteSpace: "nowrap", fontSize: "var(--fs-0)", color: "var(--ink-2)" }}>
                            {formatTimestamp(ev.timestamp)}
                          </td>
                          <td>
                            <Badge tone={ev.is_autonomous ? "info" : "gate"}>
                              {ev.action_type ? ev.action_type.replace(/_/g, " ") : "UNKNOWN"}
                            </Badge>
                          </td>
                          <td>
                            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                              <span style={{ fontWeight: 600, color: "var(--ink)", fontSize: "var(--fs-0)" }}>
                                {ev.actor_agent || "—"}
                              </span>
                              <div>
                                <Badge tone={ev.is_autonomous ? "auto" : "gate"} hollow>
                                  {ev.is_autonomous ? "Autonomous Agent" : "Human Officer"}
                                </Badge>
                              </div>
                            </div>
                          </td>
                          <td style={{ fontFamily: "var(--font-hash)", fontSize: "var(--fs-0)", color: "var(--ink)" }}>
                            {ev.account_id || "—"}
                          </td>
                          <td className="r" style={{ whiteSpace: "nowrap" }}>
                            <span
                              className="bz-fig"
                              style={{ fontWeight: 600, fontFamily: "var(--font-figure)" }}
                            >
                              {formatUsdc(String(ev.amount_usdc ?? "0"))}
                            </span>
                          </td>
                          <td style={{ maxWidth: 320 }}>
                            <div style={{ display: "grid", gap: 6 }}>
                              <span style={{ fontSize: "var(--fs-0)", color: "var(--ink)" }}>
                                {ev.reason || "—"}
                              </span>
                              {ev.tx_hash && txUrl && (
                                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                                  <CopyChip value={ev.tx_hash} label="transaction hash" />
                                  <a
                                    href={txUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    style={{
                                      fontSize: "0.78rem",
                                      color: "var(--liquid)",
                                      textDecoration: "underline",
                                      whiteSpace: "nowrap",
                                    }}
                                  >
                                    ArcScan ↗
                                  </a>
                                </div>
                              )}
                            </div>
                          </td>
                          <td className="r" style={{ whiteSpace: "nowrap" }}>
                            <Button
                              variant={isExpanded ? "secondary" : "quiet"}
                              onClick={() => toggleExpand(rowId)}
                              aria-expanded={isExpanded}
                            >
                              {isExpanded ? "Hide Diff" : "Inspect Diff"}
                            </Button>
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr>
                            <td colSpan={7} style={{ padding: "12px 16px", background: "var(--paper)" }}>
                              <SnapshotDiffViewer
                                before={ev.pre_state_snapshot}
                                after={ev.post_state_snapshot}
                              />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination Footer */}
            {total > 0 && (
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginTop: 16,
                  paddingTop: 12,
                  borderTop: "1px solid var(--rule)",
                  flexWrap: "wrap",
                  gap: 12,
                  fontSize: "var(--fs-0)",
                  color: "var(--ink-2)",
                }}
              >
                <span>
                  Showing <strong>{pageStart}</strong>–<strong>{pageEnd}</strong> of{" "}
                  <strong>{total.toLocaleString()}</strong>
                </span>
                <div style={{ display: "flex", gap: 8 }}>
                  <Button
                    variant="secondary"
                    disabled={!canPrev || loading}
                    onClick={() => setOffset(prev => Math.max(0, prev - PAGE_SIZE))}
                  >
                    Previous
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={!canNext || loading}
                    onClick={() => setOffset(prev => prev + PAGE_SIZE)}
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </Panel>
    </div>
  );
}

export default AuditTrailView;
