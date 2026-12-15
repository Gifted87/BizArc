import { useState } from "react";
import {
  verifyTransactionWitness,
  type TxWitnessResult,
  type WitnessStatus,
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
  Skeleton,
  TextInput,
  type Tone,
} from "../primitives";

const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/;

function formatTimestamp(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

function witnessBannerMeta(status: WitnessStatus): {
  tone: Tone;
  title: string;
  description: string;
} {
  switch (status) {
    case "VERIFIED":
      return {
        tone: "auto",
        title: "VERIFIED — On-Chain & Database Witness Confirmed",
        description:
          "Transaction receipt is confirmed on Arc Testnet and matches internal BizArc ledger records.",
      };
    case "ONCHAIN_ONLY":
      return {
        tone: "info",
        title: "ONCHAIN_ONLY — Found on Arc Testnet (No Internal DB Witness)",
        description:
          "Transaction exists on-chain, but no matching Master Journal or Audit Log entry was found for this tenant.",
      };
    case "DB_ONLY":
      return {
        tone: "gate",
        title: "DB_ONLY — Internal Witness Found (Not Confirmed On-Chain)",
        description:
          "Matching internal ledger records exist, but Arc Testnet RPC did not return a confirmed receipt.",
      };
    case "RPC_UNAVAILABLE":
      return {
        tone: "danger",
        title: "RPC_UNAVAILABLE — Arc Testnet RPC Unreachable",
        description:
          "Could not reach the Arc Testnet RPC endpoint to verify on-chain state. Internal DB witness results are still shown below.",
      };
    case "NOT_FOUND":
    default:
      return {
        tone: "danger",
        title: "NOT_FOUND — No On-Chain or Database Record",
        description:
          "This transaction hash was not found on Arc Testnet or in BizArc internal ledger tables.",
      };
  }
}

function receiptStatusTone(status: string): Tone {
  const upper = status.toUpperCase();
  if (upper === "SUCCESS" || upper === "CONFIRMED") return "auto";
  if (upper === "PENDING") return "gate";
  if (upper === "REVERTED" || upper === "FAILED" || upper === "RPC_ERROR") return "danger";
  return "neutral";
}

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div
      style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        gap: 12,
        padding: "8px 0",
        borderBottom: "1px solid var(--rule)",
        flexWrap: "wrap",
      }}
    >
      <span style={{ fontSize: "var(--fs-0)", color: "var(--ink-2)" }}>{label}</span>
      <div style={{ fontSize: "var(--fs-0)", color: "var(--ink)", textAlign: "right" }}>
        {children}
      </div>
    </div>
  );
}

export function TxWitnessView() {
  const [txHashInput, setTxHashInput] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [result, setResult] = useState<TxWitnessResult | null>(null);

  const runVerification = async (hashToVerify: string) => {
    const trimmed = hashToVerify.trim();
    if (!TX_HASH_RE.test(trimmed)) {
      setValidationError(
        "Transaction hash must start with 0x followed by exactly 64 hexadecimal characters (66 chars total)."
      );
      return;
    }

    setValidationError(null);
    setApiError(null);
    setLoading(true);

    const res = await verifyTransactionWitness(trimmed);
    if (!res.success || !res.data) {
      setApiError(res.error || "Failed to verify transaction witness.");
      setResult(null);
    } else {
      setResult(res.data);
    }
    setLoading(false);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runVerification(txHashInput);
  };

  const handleClear = () => {
    setTxHashInput("");
    setValidationError(null);
    setApiError(null);
    setResult(null);
  };

  const bannerInfo = result ? witnessBannerMeta(result.witnessStatus) : null;

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {/* Header */}
      <header>
        <h2 style={{ font: "600 var(--fs-4)/1.1 var(--font-figure)", margin: 0, color: "var(--ink)" }}>
          Transaction Witness &amp; Arc Testnet Checker
        </h2>
        <p style={{ margin: "6px 0 0", maxWidth: "74ch", color: "var(--ink-2)", fontSize: "var(--fs-1)" }}>
          Cross-verify any Arc Testnet transaction hash against live on-chain RPC receipts and
          BizArc&apos;s internal Master Hash-Chained Journal and Audit Trail.
        </p>
      </header>

      {/* Search Form */}
      <Panel title="Verify Transaction Hash">
        <form onSubmit={handleSubmit} style={{ display: "grid", gap: 14 }}>
          <Field
            label="Arc Testnet Transaction Hash"
            hint="Enter a 66-character 0x-prefixed transaction hash (e.g. 0x9f3a...)."
            error={validationError ?? undefined}
          >
            {(id, describedBy) => (
              <TextInput
                id={id}
                aria-describedby={describedBy}
                placeholder="0x0000000000000000000000000000000000000000000000000000000000000000"
                value={txHashInput}
                onChange={e => {
                  setTxHashInput(e.target.value);
                  if (validationError) setValidationError(null);
                }}
                style={{ fontFamily: "var(--font-hash)" }}
                autoComplete="off"
                spellCheck={false}
              />
            )}
          </Field>

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Button type="submit" variant="primary" loading={loading}>
              Verify Transaction
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={handleClear}
              disabled={loading && !result && !txHashInput}
            >
              Clear
            </Button>
          </div>
        </form>
      </Panel>

      {/* API Error Banner */}
      {apiError && (
        <Banner tone="danger" title="Witness Verification Failed">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
            <span>{apiError}</span>
            <Button
              variant="secondary"
              onClick={() => void runVerification(txHashInput)}
              loading={loading}
            >
              Retry
            </Button>
          </div>
        </Banner>
      )}

      {/* Loading Skeleton */}
      {loading && (
        <Panel title="Querying Arc Testnet RPC & Internal Ledger…">
          <div style={{ display: "grid", gap: 12 }}>
            <Skeleton h={48} />
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 16 }}>
              <Skeleton h={220} />
              <Skeleton h={220} />
            </div>
          </div>
        </Panel>
      )}

      {/* Empty Initial State */}
      {!loading && !result && !apiError && (
        <Panel>
          <EmptyState title="Ready to Verify">
            <p style={{ margin: "6px 0 0", color: "var(--ink-2)", fontSize: "var(--fs-0)", maxWidth: "56ch" }}>
              Paste an Arc Testnet transaction hash above to inspect live RPC receipt telemetry
              and confirm matching Master Journal &amp; Audit Trail records.
            </p>
          </EmptyState>
        </Panel>
      )}

      {/* Witness Verification Result Card */}
      {!loading && result && bannerInfo && (
        <div style={{ display: "grid", gap: 16 }}>
          {/* Overall Witness Status Banner */}
          <Banner tone={bannerInfo.tone} title={bannerInfo.title}>
            <div style={{ display: "grid", gap: 6, marginTop: 4, fontSize: "var(--fs-0)" }}>
              <div>{bannerInfo.description}</div>
              <div style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap" }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <span>Tx Hash:</span>
                  <CopyChip value={result.txHash} label="transaction hash" />
                </span>
                <span style={{ color: "var(--ink-2)" }}>
                  Checked: {formatTimestamp(result.checkedAt)}
                </span>
              </div>
            </div>
          </Banner>

          {/* Two-Column Witness Panels */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))",
              gap: 16,
              alignItems: "start",
            }}
          >
            {/* On-Chain Arc Testnet RPC Panel */}
            <Panel
              title="On-Chain Arc Testnet RPC"
              actions={
                <Badge tone={receiptStatusTone(result.rpc.status)}>
                  {result.rpc.status || "UNKNOWN"}
                </Badge>
              }
            >
              <div style={{ display: "grid", gap: 4 }}>
                <DetailRow label="Network">
                  <strong>
                    {result.network || "Arc Testnet"} · Chain {result.chainId || 5042002}
                  </strong>
                </DetailRow>

                <DetailRow label="RPC Reachable">
                  <Badge tone={result.rpc.reachable ? "auto" : "danger"} hollow>
                    {result.rpc.reachable ? "Reachable" : "Unavailable"}
                  </Badge>
                </DetailRow>

                <DetailRow label="Receipt Status">
                  <Badge tone={receiptStatusTone(result.rpc.status)}>
                    {result.rpc.status || "UNKNOWN"}
                  </Badge>
                </DetailRow>

                <DetailRow label="Block Number">
                  <span style={{ fontFamily: "var(--font-hash)" }}>
                    {result.rpc.blockNumber !== null && result.rpc.blockNumber !== undefined
                      ? `#${String(result.rpc.blockNumber)}`
                      : "—"}
                  </span>
                </DetailRow>

                <DetailRow label="Block Hash">
                  {result.rpc.blockHash ? (
                    <CopyChip value={result.rpc.blockHash} label="block hash" />
                  ) : (
                    <span style={{ color: "var(--ink-3)" }}>—</span>
                  )}
                </DetailRow>

                <DetailRow label="From Address">
                  {result.rpc.from ? (
                    <CopyChip value={result.rpc.from} label="sender address" />
                  ) : (
                    <span style={{ color: "var(--ink-3)" }}>—</span>
                  )}
                </DetailRow>

                <DetailRow label="To Address">
                  {result.rpc.to ? (
                    <CopyChip value={result.rpc.to} label="recipient address" />
                  ) : (
                    <span style={{ color: "var(--ink-3)" }}>—</span>
                  )}
                </DetailRow>

                <DetailRow label="Gas Used">
                  <span style={{ fontFamily: "var(--font-hash)" }}>
                    {result.rpc.gasUsed ?? "—"}
                  </span>
                </DetailRow>

                <DetailRow label="Logs Count">
                  <span style={{ fontFamily: "var(--font-hash)" }}>
                    {result.rpc.logsCount !== null && result.rpc.logsCount !== undefined
                      ? String(result.rpc.logsCount)
                      : "—"}
                  </span>
                </DetailRow>

                {result.rpc.error && (
                  <div
                    style={{
                      marginTop: 10,
                      padding: "8px 10px",
                      borderRadius: "var(--r-ctl)",
                      background: "var(--danger-bg)",
                      color: "var(--danger)",
                      fontSize: "var(--fs-0)",
                    }}
                  >
                    RPC Error: {result.rpc.error}
                  </div>
                )}

                <div style={{ marginTop: 12 }}>
                  <a
                    href={result.explorerUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      fontSize: "var(--fs-0)",
                      fontWeight: 600,
                      color: "var(--liquid)",
                      textDecoration: "underline",
                    }}
                  >
                    View on ArcScan Explorer ↗
                  </a>
                </div>
              </div>
            </Panel>

            {/* Internal Database Witness Panel */}
            <Panel
              title="Internal Database Witness"
              actions={
                <Badge tone={result.dbWitness.matched ? "auto" : "neutral"}>
                  {result.dbWitness.matched ? "DB MATCHED" : "NO DB MATCH"}
                </Badge>
              }
            >
              <div style={{ display: "grid", gap: 18 }}>
                {/* Matching Master Journal Entries */}
                <div style={{ display: "grid", gap: 8 }}>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                    }}
                  >
                    <strong style={{ fontSize: "var(--fs-0)", color: "var(--ink)" }}>
                      Master Journal Matches
                    </strong>
                    <Badge tone={result.dbWitness.journalMatches.length > 0 ? "auto" : "neutral"} hollow>
                      {result.dbWitness.journalMatches.length}
                    </Badge>
                  </div>

                  {result.dbWitness.journalMatches.length === 0 ? (
                    <div
                      style={{
                        padding: "10px 12px",
                        borderRadius: "var(--r-ctl)",
                        background: "var(--sunken)",
                        color: "var(--ink-3)",
                        fontSize: "var(--fs-0)",
                      }}
                    >
                      No matching Master Journal entries found.
                    </div>
                  ) : (
                    <div style={{ display: "grid", gap: 8 }}>
                      {result.dbWitness.journalMatches.map((entry, idx) => (
                        <div
                          key={entry.sequence_id || `jm-${idx}`}
                          style={{
                            padding: "10px 12px",
                            borderRadius: "var(--r-ctl)",
                            background: "var(--sunken)",
                            border: "1px solid var(--rule)",
                            display: "grid",
                            gap: 6,
                            fontSize: "var(--fs-0)",
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "center",
                              gap: 8,
                              flexWrap: "wrap",
                            }}
                          >
                            <span style={{ fontFamily: "var(--font-hash)", fontWeight: 600 }}>
                              Seq #{entry.sequence_id || "—"}
                            </span>
                            <Badge tone="info">
                              {entry.action_type ? entry.action_type.replace(/_/g, " ") : "UNKNOWN"}
                            </Badge>
                            <span
                              className="bz-fig"
                              style={{ fontWeight: 600, fontFamily: "var(--font-figure)" }}
                            >
                              {formatUsdc(String(entry.amount_usdc ?? "0"))} USDC
                            </span>
                          </div>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <span style={{ color: "var(--ink-2)" }}>Doc Ref:</span>
                            <CopyChip value={entry.document_ref} label="document reference" />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Matching Audit Log Events */}
                <div style={{ display: "grid", gap: 8 }}>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                    }}
                  >
                    <strong style={{ fontSize: "var(--fs-0)", color: "var(--ink)" }}>
                      Audit Log Matches
                    </strong>
                    <Badge tone={result.dbWitness.auditLogMatches.length > 0 ? "auto" : "neutral"} hollow>
                      {result.dbWitness.auditLogMatches.length}
                    </Badge>
                  </div>

                  {result.dbWitness.auditLogMatches.length === 0 ? (
                    <div
                      style={{
                        padding: "10px 12px",
                        borderRadius: "var(--r-ctl)",
                        background: "var(--sunken)",
                        color: "var(--ink-3)",
                        fontSize: "var(--fs-0)",
                      }}
                    >
                      No matching Audit Log events found.
                    </div>
                  ) : (
                    <div style={{ display: "grid", gap: 8 }}>
                      {result.dbWitness.auditLogMatches.map((ev, idx) => (
                        <div
                          key={ev.log_id || `am-${idx}`}
                          style={{
                            padding: "10px 12px",
                            borderRadius: "var(--r-ctl)",
                            background: "var(--sunken)",
                            border: "1px solid var(--rule)",
                            display: "grid",
                            gap: 6,
                            fontSize: "var(--fs-0)",
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "center",
                              gap: 8,
                              flexWrap: "wrap",
                            }}
                          >
                            <Badge tone={ev.is_autonomous ? "auto" : "gate"}>
                              {ev.action_type ? ev.action_type.replace(/_/g, " ") : "UNKNOWN"}
                            </Badge>
                            <span style={{ fontWeight: 600, color: "var(--ink)" }}>
                              {ev.actor_agent || "—"}
                            </span>
                            <span style={{ color: "var(--ink-2)", fontSize: "0.78rem" }}>
                              {formatTimestamp(ev.timestamp)}
                            </span>
                          </div>
                          <div style={{ color: "var(--ink-2)" }}>
                            {ev.reason || "No reason recorded."}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </Panel>
          </div>
        </div>
      )}
    </div>
  );
}

export default TxWitnessView;
