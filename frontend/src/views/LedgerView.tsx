import { useCallback, useEffect, useState } from "react";
import {
  getAuditJournal,
  verifyAuditJournal,
  exportAuditJournalCsv,
  type JournalEntryItem,
  type JournalVerifyResponse,
} from "../api/auditPhase3Api";
import { formatUsdc } from "../money";
import {
  Badge,
  Banner,
  Button,
  CopyChip,
  DataTable,
  EmptyState,
  Field,
  Panel,
  Skeleton,
  TextInput,
  type Column,
  type Tone,
} from "../primitives";

const PAGE_SIZE = 25;

function actionTone(actionType: string): Tone {
  const upper = actionType.toUpperCase();
  if (upper.includes("SHUTDOWN") || upper.includes("FREEZE") || upper.includes("REVERT")) {
    return "danger";
  }
  if (upper.includes("YIELD") || upper.includes("SWEEP") || upper.includes("INVEST")) {
    return "invested";
  }
  if (upper.includes("DEPOSIT") || upper.includes("LIQUID") || upper.includes("RECALL")) {
    return "liquid";
  }
  if (upper.includes("PAYOUT") || upper.includes("DISBURSE") || upper.includes("APPROV")) {
    return "auto";
  }
  return "info";
}

function formatTimestamp(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

export function LedgerView() {
  const [entries, setEntries] = useState<JournalEntryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [searchInput, setSearchInput] = useState("");
  const [accountInput, setAccountInput] = useState("");
  const [actionTypeInput, setActionTypeInput] = useState("");

  // Applied filters
  const [appliedFilters, setAppliedFilters] = useState({
    search: "",
    accountId: "",
    actionType: "",
  });

  // SHA-256 verification state
  const [verifying, setVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState<JournalVerifyResponse | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  // CSV export state
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const loadJournal = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await getAuditJournal({
      limit: PAGE_SIZE,
      offset,
      search: appliedFilters.search || undefined,
      accountId: appliedFilters.accountId || undefined,
      actionType: appliedFilters.actionType || undefined,
    });

    if (!res.success || !res.data) {
      setError(res.error || "Failed to load Master Hash-Chained Journal.");
      setEntries([]);
      setTotal(0);
    } else {
      setEntries(res.data.entries);
      setTotal(res.data.total);
    }
    setLoading(false);
  }, [offset, appliedFilters]);

  useEffect(() => {
    void loadJournal();
  }, [loadJournal]);

  const handleApplyFilters = (e: React.FormEvent) => {
    e.preventDefault();
    setOffset(0);
    setAppliedFilters({
      search: searchInput.trim(),
      accountId: accountInput.trim(),
      actionType: actionTypeInput.trim(),
    });
  };

  const handleClearFilters = () => {
    setSearchInput("");
    setAccountInput("");
    setActionTypeInput("");
    setOffset(0);
    setAppliedFilters({ search: "", accountId: "", actionType: "" });
  };

  const handleVerifyChain = async () => {
    setVerifying(true);
    setVerifyError(null);
    const res = await verifyAuditJournal();
    if (!res.success || !res.data) {
      setVerifyError(res.error || "SHA-256 chain verification failed.");
      setVerifyResult(null);
    } else {
      setVerifyResult(res.data);
    }
    setVerifying(false);
  };

  const handleExportCsv = async () => {
    setExporting(true);
    setExportError(null);
    const res = await exportAuditJournalCsv({
      search: appliedFilters.search || undefined,
      accountId: appliedFilters.accountId || undefined,
      actionType: appliedFilters.actionType || undefined,
    });
    if (!res.success) {
      setExportError(res.error || "Failed to export journal CSV.");
    }
    setExporting(false);
  };

  const columns: Column<JournalEntryItem>[] = [
    {
      key: "seq",
      header: "Seq #",
      render: row => (
        <span
          style={{
            fontFamily: "var(--font-hash)",
            fontWeight: 600,
            color: "var(--ink)",
            whiteSpace: "nowrap",
          }}
        >
          #{row.sequence_id || "—"}
        </span>
      ),
    },
    {
      key: "ts",
      header: "Timestamp",
      render: row => (
        <span style={{ fontSize: "var(--fs-0)", color: "var(--ink-2)", whiteSpace: "nowrap" }}>
          {formatTimestamp(row.timestamp)}
        </span>
      ),
    },
    {
      key: "acc",
      header: "Account",
      render: row => (
        <span style={{ fontFamily: "var(--font-hash)", fontSize: "var(--fs-0)", color: "var(--ink)" }}>
          {row.account_id || "—"}
        </span>
      ),
    },
    {
      key: "action",
      header: "Action Type",
      render: row => (
        <Badge tone={actionTone(row.action_type)}>
          {row.action_type ? row.action_type.replace(/_/g, " ") : "UNKNOWN"}
        </Badge>
      ),
    },
    {
      key: "legs",
      header: "Debit → Credit",
      render: row => (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            fontSize: "var(--fs-0)",
            fontFamily: "var(--font-hash)",
            whiteSpace: "nowrap",
          }}
        >
          <span style={{ color: "var(--ink-2)" }}>{row.debit_account || "—"}</span>
          <span style={{ color: "var(--ink-3)" }}>→</span>
          <span style={{ color: "var(--ink)" }}>{row.credit_account || "—"}</span>
        </div>
      ),
    },
    {
      key: "amount",
      header: "Amount (USDC)",
      align: "r",
      render: row => (
        <span
          className="bz-fig"
          style={{
            fontWeight: 600,
            fontFamily: "var(--font-figure)",
            whiteSpace: "nowrap",
          }}
        >
          {formatUsdc(String(row.amount_usdc ?? "0"))}
        </span>
      ),
    },
    {
      key: "doc",
      header: "Document Ref",
      render: row =>
        row.document_ref ? (
          <CopyChip value={row.document_ref} label="document reference" />
        ) : (
          <span style={{ color: "var(--ink-3)" }}>—</span>
        ),
    },
    {
      key: "chain",
      header: "Hash Chain (Prev → Curr)",
      render: row => (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ fontSize: "0.72rem", color: "var(--ink-3)", minWidth: 32 }}>Prev</span>
            <CopyChip value={row.previous_hash} label="previous SHA-256 hash" />
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ fontSize: "0.72rem", color: "var(--ink-3)", minWidth: 32 }}>Curr</span>
            <CopyChip value={row.current_hash} label="current SHA-256 hash" />
          </div>
        </div>
      ),
    },
  ];

  const hasFilters = Boolean(
    appliedFilters.search || appliedFilters.accountId || appliedFilters.actionType
  );
  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + entries.length, total);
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
            Master Hash-Chained Journal
          </h2>
          <p style={{ margin: "6px 0 0", maxWidth: "72ch", color: "var(--ink-2)", fontSize: "var(--fs-1)" }}>
            Immutable double-entry ledger entries linked by deterministic SHA-256 cryptographic hashes.
            Verify full chain integrity or export filtered records for external audit.
          </p>
        </div>

        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          <Button
            variant="primary"
            onClick={handleVerifyChain}
            loading={verifying}
          >
            Verify SHA-256 Chain
          </Button>
          <Button
            variant="secondary"
            onClick={handleExportCsv}
            loading={exporting}
          >
            Export CSV
          </Button>
        </div>
      </header>

      {/* Export Error Banner */}
      {exportError && (
        <Banner tone="danger" title="CSV Export Failed">
          {exportError}
        </Banner>
      )}

      {/* Verification Error Banner */}
      {verifyError && (
        <Banner tone="danger" title="SHA-256 Verification Error">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
            <span>{verifyError}</span>
            <Button variant="secondary" onClick={handleVerifyChain} loading={verifying}>
              Retry Verification
            </Button>
          </div>
        </Banner>
      )}

      {/* Live SHA-256 Verification Result Banner */}
      {verifyResult && verifyResult.isValid && (
        <Banner tone="auto" title="Cryptographic Chain Integrity Verified">
          <div style={{ display: "flex", flexWrap: "wrap", gap: 16, alignItems: "center", marginTop: 4, fontSize: "var(--fs-0)" }}>
            <span>
              Verified <strong>{verifyResult.verifiedCount}</strong> of{" "}
              <strong>{verifyResult.totalCount}</strong> journal entries with zero hash mismatches.
            </span>
            {verifyResult.headHash && (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <span>Head Hash:</span>
                <CopyChip value={verifyResult.headHash} label="head SHA-256 hash" />
              </span>
            )}
            <span style={{ color: "var(--ink-2)" }}>
              Checked: {formatTimestamp(verifyResult.verifiedAt)}
            </span>
          </div>
        </Banner>
      )}

      {verifyResult && !verifyResult.isValid && (
        <Banner
          tone="danger"
          title={`SHA-256 Chain Tampering Detected (${verifyResult.brokenLinks.length} broken link${verifyResult.brokenLinks.length === 1 ? "" : "s"})`}
        >
          <div style={{ display: "grid", gap: 10, marginTop: 6, fontSize: "var(--fs-0)" }}>
            <div>
              Verified <strong>{verifyResult.verifiedCount}</strong> /{" "}
              <strong>{verifyResult.totalCount}</strong> entries before failure at{" "}
              {formatTimestamp(verifyResult.verifiedAt)}.
            </div>
            <div style={{ display: "grid", gap: 8 }}>
              {verifyResult.brokenLinks.map((link, idx) => (
                <div
                  key={`${link.sequenceId}-${idx}`}
                  style={{
                    padding: "10px 12px",
                    background: "var(--surface)",
                    border: "1px solid var(--danger)",
                    borderRadius: "var(--r-ctl)",
                    display: "grid",
                    gap: 4,
                  }}
                >
                  <div style={{ fontWeight: 600 }}>
                    Sequence #{String(link.sequenceId)} — {link.reason}
                  </div>
                  <div style={{ fontFamily: "var(--font-hash)", fontSize: "0.78rem", wordBreak: "break-all" }}>
                    Expected: {link.expectedHash || "—"}
                  </div>
                  <div style={{ fontFamily: "var(--font-hash)", fontSize: "0.78rem", wordBreak: "break-all" }}>
                    Actual:&nbsp;&nbsp;&nbsp;{link.actualHash || "—"}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </Banner>
      )}

      {/* Filter Bar */}
      <Panel title="Filter Journal Entries">
        <form
          onSubmit={handleApplyFilters}
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
            gap: 12,
            alignItems: "end",
          }}
        >
          <Field label="Search (Doc Ref / Hash / Account)">
            {(id, describedBy) => (
              <TextInput
                id={id}
                aria-describedby={describedBy}
                placeholder="e.g. INV-2026 or 0x..."
                value={searchInput}
                onChange={e => setSearchInput(e.target.value)}
              />
            )}
          </Field>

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
                placeholder="e.g. YIELD_SWEEP"
                value={actionTypeInput}
                onChange={e => setActionTypeInput(e.target.value)}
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
            <Button type="button" variant="secondary" onClick={() => void loadJournal()} disabled={loading}>
              Refresh
            </Button>
          </div>
        </form>
      </Panel>

      {/* Main Journal Table */}
      <Panel
        title="Journal Entries"
        actions={
          <span style={{ fontSize: "var(--fs-0)", color: "var(--ink-2)" }}>
            {loading ? "Loading…" : `${total.toLocaleString()} total record${total === 1 ? "" : "s"}`}
          </span>
        }
      >
        {error ? (
          <Banner tone="danger" title="Failed to Load Journal">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
              <span>{error}</span>
              <Button variant="secondary" onClick={() => void loadJournal()}>
                Retry
              </Button>
            </div>
          </Banner>
        ) : loading ? (
          <div style={{ display: "grid", gap: 12 }}>
            <Skeleton h={34} />
            <Skeleton h={44} />
            <Skeleton h={44} />
            <Skeleton h={44} />
            <Skeleton h={44} />
          </div>
        ) : (
          <>
            <DataTable
              columns={columns}
              rows={entries}
              rowKey={r => r.sequence_id || r.current_hash || `${r.timestamp}-${r.document_ref}`}
              empty={
                <EmptyState
                  title={hasFilters ? "No matching journal entries" : "No journal entries recorded yet"}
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
                      ? "Try adjusting your search query, account ID, or action type filter."
                      : "Confirmed treasury movements and onboarding milestones will appear here automatically."}
                  </p>
                </EmptyState>
              }
            />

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

export default LedgerView;
