import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useAccount, useConnect, useDisconnect, useSignTypedData } from "wagmi";
import { injected } from "wagmi/connectors";
import {
  ShieldCheck,
  Wallet,
  RefreshCw,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  FileCode2,
  X,
} from "lucide-react";
import {
  listSprs,
  getSprSigningPayload,
  decideSpr,
  type SprRequestRecord,
  type SprSigningPayloadResponse,
} from "../api/governancePhase3Api";
import {
  Panel,
  Button,
  Badge,
  Tabs,
  Banner,
  EmptyState,
  DataTable,
  CopyChip,
  Skeleton,
  Field,
  type Column,
  type Tone,
} from "../primitives";
import { formatUsdc } from "../money";
import { useAuth } from "../context/AuthContext";

const ARC_TESTNET_CHAIN_ID = 5042002;

function getSprId(r: SprRequestRecord): string {
  return String(r.requestId || r.request_id || "");
}

function getSprActionType(r: SprRequestRecord): string {
  return String(r.actionType || r.action_type || r.payload?.actionType || "DISBURSAL");
}

function getSprAmount(r: SprRequestRecord): string {
  const raw = r.amountUsdc ?? r.amount_usdc ?? r.payload?.amountUsdc ?? "0";
  return String(raw ?? "0");
}

function getSprAccount(r: SprRequestRecord): string {
  return String(
    r.accountId ||
      r.account_id ||
      r.payload?.accountId ||
      r.payload?.intent?.primaryAccountId ||
      "—"
  );
}

function getSprReason(r: SprRequestRecord): string {
  return String(
    r.reason ||
      r.rationale ||
      r.payload?.reason ||
      r.payload?.rationale ||
      "Policy gate escalation"
  );
}

function getSprCreatedAt(r: SprRequestRecord): string {
  const ts = r.createdAt || r.created_at;
  if (!ts) return "—";
  try {
    return new Date(ts).toLocaleString();
  } catch {
    return String(ts);
  }
}

function statusTone(status: string): Tone {
  const s = (status || "").toUpperCase();
  if (s === "APPROVED" || s === "EXECUTED") return "auto";
  if (s === "PENDING" || s === "PENDING_HUMAN_APPROVAL" || s === "ESCALATED") return "gate";
  if (s === "REJECTED" || s === "CANCELLED" || s === "CANCEL_WITH_INSTRUCTIONS" || s === "DENIED") {
    return "danger";
  }
  return "neutral";
}

function isPendingStatus(status: string): boolean {
  const s = (status || "").toUpperCase();
  return s === "PENDING" || s === "PENDING_HUMAN_APPROVAL" || s === "ESCALATED";
}

export function ApprovalsView() {
  const { role, demoMode, can } = useAuth();
  const upperRole = (role || "").trim().toUpperCase();
  const isReadOnlyRole =
    !demoMode &&
    (!upperRole ||
      upperRole === "VIEWER" ||
      upperRole === "AUDITOR" ||
      upperRole === "AUDITOR_VIEWER");
  const isAdminRole =
    demoMode || ["OWNER", "ADMIN", "CFO", "MASTER_ADMIN"].includes(upperRole);
  const cannotDecide =
    isReadOnlyRole || !(demoMode || can("SPRS_DECIDE") || isAdminRole);

  const { address, isConnected, chainId } = useAccount();
  const { connect, connectors, isPending: isConnecting, error: connectError } = useConnect();
  const { disconnect } = useDisconnect();
  const { signTypedDataAsync, isPending: isSigning } = useSignTypedData();

  const [tab, setTab] = useState<"pending" | "all">("pending");
  const [requests, setRequests] = useState<SprRequestRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: Tone; title: string; detail: string } | null>(
    null
  );

  const [selected, setSelected] = useState<SprRequestRecord | null>(null);
  const [rationale, setRationale] = useState("");
  const [submittingAction, setSubmittingAction] = useState<
    null | "APPROVE" | "REJECT" | "ESCALATE"
  >(null);
  const [drawerError, setDrawerError] = useState<string | null>(null);

  const fetchSprs = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await listSprs();
    if (!res.success) {
      setError(res.error || "Failed to load permission requests.");
      setLoading(false);
      return;
    }
    const rows = Array.isArray(res.data) ? res.data : [];
    setRequests(rows);
    setLoading(false);
  }, []);

  useEffect(() => {
    fetchSprs();
  }, [fetchSprs]);

  const pendingRows = useMemo(
    () => requests.filter((r) => isPendingStatus(r.status)),
    [requests]
  );

  const visibleRows = tab === "pending" ? pendingRows : requests;

  const isWrongChain = isConnected && chainId !== undefined && chainId !== ARC_TESTNET_CHAIN_ID;

  const handleConnectWallet = () => {
    const connector = connectors[0] ?? injected();
    connect({ connector });
  };

  const handleApproveWithSignature = async (req: SprRequestRecord) => {
    if (cannotDecide) return;
    const requestId = getSprId(req);
    setDrawerError(null);
    setFeedback(null);

    if (!isConnected || !address) {
      setDrawerError(
        "An authorized CFO/Admin EVM wallet must be connected to produce an EIP-712 approval signature."
      );
      return;
    }

    setSubmittingAction("APPROVE");
    try {
      const payloadRes = await getSprSigningPayload(requestId);
      if (!payloadRes.success) {
        setDrawerError(payloadRes.error || "Failed to fetch EIP-712 signing payload from server.");
        setSubmittingAction(null);
        return;
      }

      const rawPayload: SprSigningPayloadResponse =
        (payloadRes.data as SprSigningPayloadResponse) || (payloadRes as any);
      const td = rawPayload.typedData || rawPayload;

      if (!td?.domain || !td?.types || !td?.primaryType || !td?.message) {
        setDrawerError("Server returned an incomplete EIP-712 typed-data payload.");
        setSubmittingAction(null);
        return;
      }

      // Remove EIP712Domain from types if present (viem/wagmi builds it from domain)
      const cleanTypes: Record<string, Array<{ name: string; type: string }>> = {};
      for (const [k, v] of Object.entries(td.types)) {
        if (k !== "EIP712Domain") {
          cleanTypes[k] = v;
        }
      }

      const signature = await signTypedDataAsync({
        domain: td.domain as any,
        types: cleanTypes as any,
        primaryType: td.primaryType,
        message: td.message as any,
      });

      const decisionRes = await decideSpr(requestId, {
        decision: "APPROVE",
        adminSignature: signature,
        signerAddress: address,
        reason: rationale.trim() || "Approved via EIP-712 wallet signature",
      });

      if (!decisionRes.success) {
        setDrawerError(
          decisionRes.error ||
            (decisionRes as any).message ||
            "Server rejected the signed approval decision."
        );
        setSubmittingAction(null);
        return;
      }

      setFeedback({
        tone: "auto",
        title: `Approved ${requestId}`,
        detail: `Signed by ${address.slice(0, 8)}…${address.slice(-6)} and recorded in the immutable audit ledger.`,
      });
      setSelected(null);
      setRationale("");
      await fetchSprs();
    } catch (err: any) {
      setDrawerError(err?.shortMessage || err?.message || "EIP-712 signature was cancelled or failed.");
    } finally {
      setSubmittingAction(null);
    }
  };

  const handleNonApproveDecision = async (
    req: SprRequestRecord,
    decision: "REJECT" | "ESCALATE"
  ) => {
    if (cannotDecide) return;
    const requestId = getSprId(req);
    setDrawerError(null);
    setFeedback(null);

    const trimmed = rationale.trim();
    if (!trimmed) {
      setDrawerError(
        `A non-empty rationale / instruction is mandatory when choosing ${decision}.`
      );
      return;
    }

    setSubmittingAction(decision);
    try {
      const res = await decideSpr(requestId, {
        decision,
        instructions: trimmed,
        reason: trimmed,
        signerAddress: address,
      });

      if (!res.success) {
        setDrawerError(
          res.error || (res as any).message || `Failed to submit ${decision} decision.`
        );
        setSubmittingAction(null);
        return;
      }

      setFeedback({
        tone: decision === "REJECT" ? "danger" : "gate",
        title: `${decision === "REJECT" ? "Rejected" : "Escalated"} ${requestId}`,
        detail: `Rationale logged: "${trimmed}"`,
      });
      setSelected(null);
      setRationale("");
      await fetchSprs();
    } catch (err: any) {
      setDrawerError(err?.message || `Failed to submit ${decision} decision.`);
    } finally {
      setSubmittingAction(null);
    }
  };

  const columns: Column<SprRequestRecord>[] = [
    {
      key: "id",
      header: "Request ID",
      render: (r) => <CopyChip value={getSprId(r)} label="Request ID" />,
    },
    {
      key: "action",
      header: "Action Type",
      render: (r) => <Badge tone="info">{getSprActionType(r)}</Badge>,
    },
    {
      key: "amount",
      header: "Amount (USDC)",
      align: "r",
      render: (r) => (
        <span style={{ fontFamily: "var(--font-figure)", fontWeight: 600 }}>
          {formatUsdc(getSprAmount(r), { symbol: true })}
        </span>
      ),
    },
    {
      key: "account",
      header: "Account",
      render: (r) => <span className="bz-hash">{getSprAccount(r)}</span>,
    },
    {
      key: "reason",
      header: "Reason",
      render: (r) => (
        <span
          style={{
            display: "inline-block",
            maxWidth: 280,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
          title={getSprReason(r)}
        >
          {getSprReason(r)}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (r) => <Badge tone={statusTone(r.status)}>{r.status}</Badge>,
    },
    {
      key: "created",
      header: "Created",
      render: (r) => <span className="bz-muted">{getSprCreatedAt(r)}</span>,
    },
    {
      key: "inspect",
      header: "",
      align: "r",
      render: (r) => (
        <Button
          variant={isPendingStatus(r.status) && !cannotDecide ? "primary" : "secondary"}
          onClick={() => {
            setSelected(r);
            setRationale("");
            setDrawerError(null);
          }}
        >
          {isPendingStatus(r.status) && !cannotDecide ? "Review & Sign" : "Inspect"}
        </Button>
      ),
    },
  ];

  return (
    <div style={{ display: "grid", gap: 20 }}>
      <header
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          alignItems: "flex-start",
          gap: 16,
        }}
      >
        <div>
          <h2 style={{ font: "600 var(--fs-4)/1.1 var(--font-figure)", margin: 0 }}>
            Standardized Permission Requests (SPRS)
          </h2>
          <p className="bz-muted" style={{ margin: "6px 0 0", maxWidth: "74ch" }}>
            Cryptographic human-in-the-loop approval gates. Approvals require an EIP-712 wallet
            signature from an authorized CFO/Owner key; rejections and escalations require an
            immutable rationale.
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          {isConnected && address ? (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "6px 12px",
                borderRadius: "var(--r-panel)",
                border: "1px solid var(--rule)",
                background: "var(--surface)",
              }}
            >
              <Wallet size={15} style={{ color: "var(--auto)" }} />
              <CopyChip value={address} label="Connected wallet" />
              <Badge tone={isWrongChain ? "gate" : "auto"}>
                {isWrongChain
                  ? `Chain ${chainId} (Expected ${ARC_TESTNET_CHAIN_ID})`
                  : `Arc Testnet (${ARC_TESTNET_CHAIN_ID})`}
              </Badge>
              <Button variant="quiet" onClick={() => disconnect()}>
                Disconnect
              </Button>
            </div>
          ) : (
            <Button variant="primary" loading={isConnecting} onClick={handleConnectWallet}>
              <Wallet size={15} style={{ marginRight: 6 }} />
              Connect Wallet
            </Button>
          )}

          <Button variant="secondary" loading={loading} onClick={fetchSprs}>
            <RefreshCw size={14} style={{ marginRight: 6 }} />
            Refresh
          </Button>
        </div>
      </header>

      {cannotDecide && (
        <Banner
          tone="gate"
          title={isReadOnlyRole ? "Read-Only Audit Access" : "Approval Permission Required"}
        >
          Your current role ({upperRole || "VIEWER"}) has read-only access to the SPRS queue.
          Approvals, rejections, and escalations require an authorized CFO/Owner or SPRS_DECIDE
          role. You may still inspect proposal details and raw payloads.
        </Banner>
      )}

      {!isConnected && !cannotDecide && (
        <Banner tone="info" title="Wallet Not Connected — Read-Only Approval Queue">
          Connect an injected EVM wallet (MetaMask, Rabby, Coinbase Wallet) configured for Arc
          Testnet (Chain ID {ARC_TESTNET_CHAIN_ID}) to cryptographically sign EIP-712 SPRS
          approvals. Server-side signing is disabled by policy.
          {connectError && (
            <div style={{ marginTop: 6, color: "var(--danger)" }}>
              Connection error: {connectError.message}
            </div>
          )}
        </Banner>
      )}

      {isWrongChain && (
        <Banner tone="gate" title="Network Mismatch Detected">
          Your connected wallet is on Chain ID {chainId}. BizArc EIP-712 approval domains are bound
          to Arc Testnet (Chain ID {ARC_TESTNET_CHAIN_ID}). Please switch networks in your wallet
          before signing.
        </Banner>
      )}

      {feedback && (
        <Banner tone={feedback.tone} title={feedback.title}>
          {feedback.detail}
        </Banner>
      )}

      {error && (
        <Banner tone="danger" title="Failed to load SPRS approval queue">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <span>{error}</span>
            <Button variant="secondary" onClick={fetchSprs}>
              Retry
            </Button>
          </div>
        </Banner>
      )}

      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "pending", label: "Pending Approvals", count: pendingRows.length },
          { id: "all", label: "History / All", count: requests.length },
        ]}
      />

      <Panel
        title={tab === "pending" ? "Pending Human Approval Queue" : "All Permission Requests"}
        actions={
          <Badge tone={pendingRows.length > 0 ? "gate" : "auto"}>
            {pendingRows.length} Pending
          </Badge>
        }
      >
        {loading ? (
          <div style={{ display: "grid", gap: 10 }}>
            <Skeleton h={34} />
            <Skeleton h={34} />
            <Skeleton h={34} />
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={visibleRows}
            rowKey={(r) => getSprId(r)}
            empty={
              <EmptyState title={tab === "pending" ? "All caught up" : "No permission requests yet"}>
                <p className="bz-muted" style={{ margin: "6px 0 0" }}>
                  {tab === "pending"
                    ? "No pending approvals. Autonomous treasury agents are operating within configured policy boundaries."
                    : "No SPRS records have been logged for the active tenant."}
                </p>
              </EmptyState>
            }
          />
        )}
      </Panel>

      {/* Proposal Detail Drawer */}
      {selected && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Proposal Detail Drawer"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 50,
            background: "var(--backdrop)",
            display: "flex",
            justifyContent: "flex-end",
          }}
          onClick={() => setSelected(null)}
        >
          <div
            style={{
              width: "min(560px, 95vw)",
              height: "100%",
              background: "var(--surface)",
              borderLeft: "1px solid var(--rule)",
              boxShadow: "var(--shadow-lg)",
              padding: 24,
              overflowY: "auto",
              display: "grid",
              gap: 18,
              alignContent: "start",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <ShieldCheck size={20} style={{ color: "var(--liquid)" }} />
                <h3 style={{ margin: 0, font: "600 var(--fs-2)/1.2 var(--font-figure)" }}>
                  Proposal Detail
                </h3>
              </div>
              <Button variant="quiet" onClick={() => setSelected(null)} aria-label="Close drawer">
                <X size={16} />
              </Button>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: 12,
                padding: 14,
                borderRadius: "var(--r-panel)",
                background: "var(--paper)",
                border: "1px solid var(--rule)",
              }}
            >
              <div>
                <div className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
                  Request ID
                </div>
                <div style={{ marginTop: 4 }}>
                  <CopyChip value={getSprId(selected)} label="Request ID" />
                </div>
              </div>
              <div>
                <div className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
                  Status
                </div>
                <div style={{ marginTop: 4 }}>
                  <Badge tone={statusTone(selected.status)}>{selected.status}</Badge>
                </div>
              </div>
              <div>
                <div className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
                  Action Type
                </div>
                <div style={{ marginTop: 4, fontWeight: 600 }}>{getSprActionType(selected)}</div>
              </div>
              <div>
                <div className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
                  Amount (USDC)
                </div>
                <div
                  style={{
                    marginTop: 4,
                    fontFamily: "var(--font-figure)",
                    fontSize: "var(--fs-2)",
                    fontWeight: 600,
                  }}
                >
                  {formatUsdc(getSprAmount(selected), { symbol: true })}
                </div>
              </div>
              <div>
                <div className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
                  Account ID
                </div>
                <div className="bz-hash" style={{ marginTop: 4 }}>
                  {getSprAccount(selected)}
                </div>
              </div>
              <div>
                <div className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
                  Created
                </div>
                <div style={{ marginTop: 4, fontSize: "var(--fs-0)" }}>
                  {getSprCreatedAt(selected)}
                </div>
              </div>
            </div>

            <div>
              <div className="bz-muted" style={{ fontSize: "var(--fs-0)", marginBottom: 4 }}>
                Escalation Reason
              </div>
              <div
                style={{
                  padding: 12,
                  borderRadius: "var(--r-ctl)",
                  background: "var(--paper)",
                  border: "1px solid var(--rule)",
                  fontSize: "var(--fs-1)",
                }}
              >
                {getSprReason(selected)}
              </div>
            </div>

            <div>
              <div
                className="bz-muted"
                style={{
                  fontSize: "var(--fs-0)",
                  marginBottom: 4,
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                }}
              >
                <FileCode2 size={14} />
                Raw Proposal Payload (JSON)
              </div>
              <pre
                style={{
                  margin: 0,
                  padding: 12,
                  borderRadius: "var(--r-ctl)",
                  background: "var(--sunken)",
                  border: "1px solid var(--rule)",
                  fontFamily: "var(--font-hash)",
                  fontSize: "0.78rem",
                  overflowX: "auto",
                  maxHeight: 220,
                  color: "var(--ink)",
                }}
              >
                {JSON.stringify(selected.payload ?? {}, null, 2)}
              </pre>
            </div>

            {drawerError && (
              <Banner tone="danger" title="Decision Error">
                {drawerError}
              </Banner>
            )}

            {isPendingStatus(selected.status) ? (
              <div
                style={{
                  display: "grid",
                  gap: 14,
                  paddingTop: 12,
                  borderTop: "1px solid var(--rule)",
                }}
              >
                {cannotDecide && (
                  <Banner tone="info" title="Decision Controls Disabled">
                    Your current role ({upperRole || "VIEWER"}) cannot approve, reject, or escalate
                    SPRS requests.
                  </Banner>
                )}

                {!isConnected && !cannotDecide && (
                  <Banner tone="gate" title="Connect Wallet to Approve">
                    <div style={{ display: "grid", gap: 8 }}>
                      <span>
                        EIP-712 approval requires a connected CFO/Admin wallet signature. No mock or
                        server-side signatures are permitted.
                      </span>
                      <div>
                        <Button
                          variant="primary"
                          loading={isConnecting}
                          onClick={handleConnectWallet}
                        >
                          <Wallet size={14} style={{ marginRight: 6 }} />
                          Connect Wallet Now
                        </Button>
                      </div>
                    </div>
                  </Banner>
                )}

                <Field
                  label="Administrative Rationale / Instructions"
                  hint="Required for Reject or Escalate decisions; optional memo for EIP-712 Approve."
                >
                  {(id, describedBy) => (
                    <textarea
                      id={id}
                      aria-describedby={describedBy}
                      className="bz-input"
                      rows={3}
                      disabled={cannotDecide || submittingAction !== null}
                      value={rationale}
                      onChange={(e) => setRationale(e.target.value)}
                      placeholder="Enter CFO instructions, audit rationale, or escalation notes..."
                      style={{ resize: "vertical", width: "100%" }}
                    />
                  )}
                </Field>

                <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                  <Button
                    variant="primary"
                    disabled={cannotDecide || !isConnected || submittingAction !== null}
                    loading={submittingAction === "APPROVE" || isSigning}
                    onClick={() => handleApproveWithSignature(selected)}
                  >
                    <CheckCircle2 size={15} style={{ marginRight: 6 }} />
                    Approve with EIP-712 Signature
                  </Button>

                  <Button
                    variant="danger"
                    disabled={cannotDecide || submittingAction !== null}
                    loading={submittingAction === "REJECT"}
                    onClick={() => handleNonApproveDecision(selected, "REJECT")}
                  >
                    <XCircle size={15} style={{ marginRight: 6 }} />
                    Reject
                  </Button>

                  <Button
                    variant="secondary"
                    disabled={cannotDecide || submittingAction !== null}
                    loading={submittingAction === "ESCALATE"}
                    onClick={() => handleNonApproveDecision(selected, "ESCALATE")}
                  >
                    <AlertTriangle size={15} style={{ marginRight: 6 }} />
                    Escalate
                  </Button>
                </div>
              </div>
            ) : (
              <Banner tone="info" title="Decision Finalized">
                This request is in terminal status <strong>{selected.status}</strong>.
                {(selected.adminInstruction || selected.admin_instruction) && (
                  <div style={{ marginTop: 6 }}>
                    Recorded instruction:{" "}
                    {selected.adminInstruction || selected.admin_instruction}
                  </div>
                )}
              </Banner>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default ApprovalsView;
