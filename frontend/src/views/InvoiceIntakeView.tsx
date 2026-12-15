import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useTreasury } from "../context/TreasuryContext";
import { useAuth } from "../context/AuthContext";
import {
  approveProposal,
  getPriceCreepAlerts,
  getRecurringProposals,
  rejectProposal,
  submitInboundInvoice,
  triggerLiabilityDiscovery,
  type PriceCreepAlert,
  type RecurringProposalItem,
} from "../api/payablesPhase2Api";
import { RAIL_LABEL } from "../domain";
import {
  Badge,
  Banner,
  Button,
  EmptyState,
  Field,
  Panel,
  Select,
  Skeleton,
  TextInput,
  UsdcInput,
} from "../primitives";
import { formatUsdc, isUsdc } from "../money";
import type * as T from "../types";

function normalizeProposal(p: any, idx = 0): RecurringProposalItem {
  let rawDetails = p?.details ?? p?.proposed_details ?? {};
  if (typeof rawDetails === "string") {
    try {
      rawDetails = JSON.parse(rawDetails);
    } catch {
      rawDetails = {};
    }
  }
  const d = rawDetails && typeof rawDetails === "object" ? rawDetails : {};

  return {
    proposalId: String(
      p?.proposalId ?? p?.proposal_id ?? p?.id ?? `proposal-${idx}`
    ),
    actionType: (p?.actionType ?? p?.action_type ?? "ADD") as
      | "ADD"
      | "EDIT"
      | "REMOVE",
    liabilityId: p?.liabilityId ?? p?.liability_id ?? undefined,
    accountId: String(p?.accountId ?? p?.account_id ?? ""),
    vendorId: String(p?.vendorId ?? p?.vendor_id ?? ""),
    proposedBy: String(p?.proposedBy ?? p?.proposed_by ?? "AI_AGENT"),
    status: (p?.status ?? "PENDING_HUMAN_APPROVAL") as
      | "PENDING_HUMAN_APPROVAL"
      | "APPROVED"
      | "REJECTED",
    sprsRequestId: p?.sprsRequestId ?? p?.sprs_request_id ?? undefined,
    createdAt: p?.createdAt ?? p?.created_at ?? undefined,
    details: {
      title: String(d.title ?? p?.title ?? "Recurring Liability"),
      category: d.category ?? p?.category ?? undefined,
      amountUsdc: String(
        d.amountUsdc ?? d.amount_usdc ?? p?.amountUsdc ?? p?.amount_usdc ?? "0"
      ),
      payoutAddress: d.payoutAddress ?? d.payout_address ?? undefined,
      frequencyCron: d.frequencyCron ?? d.frequency_cron ?? undefined,
      dueDateIso: d.dueDateIso ?? d.due_date_iso ?? undefined,
      rationale: d.rationale ?? undefined,
      confidence:
        typeof d.confidence === "number" ? d.confidence : undefined,
    },
  };
}

export function InvoiceIntakeView() {
  const navigate = useNavigate();
  const auth = useAuth();
  const { accounts, addLiability, refreshData } = useTreasury();

  // Manual Intake Form state
  const [vendorName, setVendorName] = useState("");
  const [vendorId, setVendorId] = useState("");
  const [accountId, setAccountId] = useState<string>(() => accounts[0]?.accountId ?? "");
  const [title, setTitle] = useState("");
  const [amountUsdc, setAmountUsdc] = useState("");
  const [amountValid, setAmountValid] = useState(false);
  const [dueDate, setDueDate] = useState(() => {
    const d = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    return d.toISOString().slice(0, 10);
  });
  const [invoiceRef, setInvoiceRef] = useState("");
  const [poReference, setPoReference] = useState("");
  const [preferredRail, setPreferredRail] = useState<T.PaymentRail>("DISBURSAL_VAULT");
  const [rawText, setRawText] = useState("");

  const [submitBusy, setSubmitBusy] = useState(false);
  const [submitFeedback, setSubmitFeedback] = useState<{
    tone: "auto" | "danger" | "info";
    title: string;
    detail: string;
  } | null>(null);

  // AI Discovery state
  const [discoverBusy, setDiscoverBusy] = useState(false);
  const [discoverFeedback, setDiscoverFeedback] = useState<{
    tone: "auto" | "danger" | "info";
    title: string;
    detail: string;
  } | null>(null);

  // Recurring Proposals Queue
  const [proposals, setProposals] = useState<RecurringProposalItem[]>([]);
  const [proposalsLoading, setProposalsLoading] = useState(false);
  const [proposalError, setProposalError] = useState<string | null>(null);
  const [instructionByProposal, setInstructionByProposal] = useState<Record<string, string>>({});
  const [decidingProposalId, setDecidingProposalId] = useState<string | null>(null);

  // Price Creep Alerts
  const [creepAlerts, setCreepAlerts] = useState<PriceCreepAlert[]>([]);
  const [creepLoading, setCreepLoading] = useState(false);
  const [creepError, setCreepError] = useState<string | null>(null);

  useEffect(() => {
    if (!accountId && accounts.length > 0) {
      setAccountId(accounts[0].accountId);
    }
  }, [accountId, accounts]);

  const loadQueues = useCallback(async () => {
    if (auth.demoMode) {
      setProposals([]);
      setCreepAlerts([]);
      setProposalError(null);
      setCreepError(null);
      return;
    }

    setProposalsLoading(true);
    setCreepLoading(true);
    setProposalError(null);
    setCreepError(null);

    try {
      const [propRes, creepRes] = await Promise.all([
        getRecurringProposals(),
        getPriceCreepAlerts(),
      ]);

      if (propRes.success) {
        const rawProposals = Array.isArray(propRes.data)
          ? propRes.data
          : (propRes.data as any)?.proposals ??
            (propRes as any).proposals ??
            [];
        setProposals(
          Array.isArray(rawProposals)
            ? rawProposals.map((p, idx) => normalizeProposal(p, idx))
            : []
        );
      } else {
        setProposalError(propRes.error || "Failed to load recurring proposals.");
      }

      if (creepRes.success) {
        const alerts = Array.isArray(creepRes.data)
          ? creepRes.data
          : creepRes.data?.alerts ??
            (creepRes as any).alerts ??
            [];
        setCreepAlerts(Array.isArray(alerts) ? alerts : []);
      } else {
        setCreepError(creepRes.error || "Failed to load price creep alerts.");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to load intake queues.";
      setProposalError(msg);
      setCreepError(msg);
    } finally {
      setProposalsLoading(false);
      setCreepLoading(false);
    }
  }, [auth.demoMode]);

  useEffect(() => {
    loadQueues();
  }, [loadQueues]);

  const accountOptions = useMemo(() => {
    if (accounts.length === 0) {
      return [{ value: "", label: "No treasury accounts available" }];
    }
    return accounts.map((a) => ({
      value: a.accountId,
      label: `${a.name} (${formatUsdc(a.liquidUsdc, { symbol: true })} liquid)`,
    }));
  }, [accounts]);

  const railOptions = useMemo(
    () =>
      (Object.keys(RAIL_LABEL) as T.PaymentRail[]).map((r) => ({
        value: r,
        label: RAIL_LABEL[r],
      })),
    []
  );

  const canSubmit =
    title.trim().length >= 2 &&
    (vendorName.trim().length >= 2 || vendorId.trim().length >= 2) &&
    accountId.trim().length > 0 &&
    amountValid &&
    isUsdc(amountUsdc) &&
    dueDate.trim().length > 0;

  const handleSubmitInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;

    setSubmitBusy(true);
    setSubmitFeedback(null);

    const normalizedVendorId =
      vendorId.trim() ||
      `vendor_${vendorName
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_|_$/g, "")}`;

    try {
      if (auth.demoMode) {
        addLiability({
          accountId,
          vendorId: normalizedVendorId,
          title: title.trim(),
          category: "GENERAL_OPERATIONS",
          amountUsdc,
          dueDate: new Date(dueDate).toISOString(),
          status: "SCHEDULED",
          payoutAddress: "",
          rail: preferredRail,
        });
        setSubmitFeedback({
          tone: "auto",
          title: "Invoice Scheduled (Demo)",
          detail: `"${title.trim()}" for ${formatUsdc(amountUsdc, { symbol: true })} added to Bills Matrix.`,
        });
      } else {
        const res = await submitInboundInvoice({
          vendorId: normalizedVendorId,
          vendorName: vendorName.trim() || undefined,
          accountId,
          title: title.trim(),
          amountUsdc,
          dueDate: new Date(dueDate).toISOString(),
          invoiceRef: invoiceRef.trim() || undefined,
          poReference: poReference.trim() || undefined,
          rawText: rawText.trim() || undefined,
          preferredRail,
          preferredPaymentRail: preferredRail,
        });

        if (!res.success) {
          throw new Error(res.error || "Failed to submit inbound invoice.");
        }

        await refreshData();
        setSubmitFeedback({
          tone: "auto",
          title: "Invoice Ingested",
          detail:
            res.message ||
            res.data?.message ||
            `"${title.trim()}" (${formatUsdc(amountUsdc, { symbol: true })}) has been ingested and queued for verification.`,
        });
      }

      setTitle("");
      setAmountUsdc("");
      setAmountValid(false);
      setInvoiceRef("");
      setPoReference("");
      setRawText("");
    } catch (err) {
      setSubmitFeedback({
        tone: "danger",
        title: "Invoice Submission Failed",
        detail: err instanceof Error ? err.message : "Could not ingest invoice.",
      });
    } finally {
      setSubmitBusy(false);
    }
  };

  const handleTriggerDiscovery = async () => {
    setDiscoverBusy(true);
    setDiscoverFeedback(null);

    try {
      if (auth.demoMode) {
        setDiscoverFeedback({
          tone: "info",
          title: "AI Discovery (Demo Mode)",
          detail: "Connect to a live backend workspace to scan connected inbox/ERP sources for recurring bills.",
        });
        return;
      }

      const res = await triggerLiabilityDiscovery({
        accountId: accountId || undefined,
      });

      if (!res.success) {
        throw new Error(res.error || "AI discovery failed.");
      }

      const discoveredCount =
        res.data?.discoveredCount ?? (res as any).discoveredCount ?? 0;
      const discoveredProposals =
        res.data?.proposals ?? (res as any).proposals ?? [];
      if (Array.isArray(discoveredProposals) && discoveredProposals.length > 0) {
        const normalizedDiscovered = discoveredProposals.map((p: any, idx: number) =>
          normalizeProposal(p, idx)
        );
        setProposals((prev) => {
          const existingIds = new Set(prev.map((p) => p.proposalId));
          const merged = [
            ...normalizedDiscovered.filter(
              (p: RecurringProposalItem) => !existingIds.has(p.proposalId)
            ),
            ...prev,
          ];
          return merged;
        });
      } else {
        await loadQueues();
      }

      setDiscoverFeedback({
        tone: "auto",
        title: `AI Discovery Complete (${discoveredCount} Found)`,
        detail:
          res.data?.message ||
          (res as any).message ||
          `Liability Radar (#102) scanned connected sources and queued ${discoveredCount} proposal${discoveredCount === 1 ? "" : "s"} for review.`,
      });
    } catch (err) {
      setDiscoverFeedback({
        tone: "danger",
        title: "AI Discovery Failed",
        detail: err instanceof Error ? err.message : "Could not run liability discovery.",
      });
    } finally {
      setDiscoverBusy(false);
    }
  };

  const handleProposalDecision = async (
    proposalId: string,
    decision: "APPROVE" | "REJECT"
  ) => {
    setDecidingProposalId(proposalId);
    setProposalError(null);
    const memo = instructionByProposal[proposalId]?.trim() || undefined;

    try {
      const res =
        decision === "APPROVE"
          ? await approveProposal(proposalId, memo)
          : await rejectProposal(proposalId, memo);

      if (!res.success) {
        throw new Error(res.error || `Failed to ${decision.toLowerCase()} proposal.`);
      }

      const updated = res.data?.proposal ?? (res as any).proposal;
      setProposals((prev) =>
        prev.map((p) =>
          p.proposalId === proposalId
            ? updated
              ? normalizeProposal(updated)
              : {
                  ...p,
                  status: decision === "APPROVE" ? "APPROVED" : "REJECTED",
                }
            : p
        )
      );
      if (decision === "APPROVE") {
        await refreshData();
      }
    } catch (err) {
      setProposalError(
        err instanceof Error ? err.message : "Could not record proposal decision."
      );
    } finally {
      setDecidingProposalId(null);
    }
  };

  const pendingProposalsCount = useMemo(
    () => proposals.filter((p) => p.status === "PENDING_HUMAN_APPROVAL").length,
    [proposals]
  );

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {/* Header */}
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
          <h2 style={{ font: "600 var(--fs-4)/1.1 var(--font-figure)", margin: 0 }}>
            Invoice Intake, AI Discovery & Price Creep Detector
          </h2>
          <p className="bz-muted" style={{ margin: "4px 0 0", maxWidth: "74ch" }}>
            Ingest commercial invoices manually, run automated Liability Radar (#102) discovery, approve recurring bill proposals, and inspect stealth price-creep alerts.
          </p>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <Button
            variant="primary"
            loading={discoverBusy}
            onClick={handleTriggerDiscovery}
          >
            Trigger AI Discovery
          </Button>
          <Button variant="secondary" onClick={() => navigate("/bills")}>
            Bills Matrix
          </Button>
          <Button variant="secondary" onClick={() => navigate("/payables/radar")}>
            48h Radar
          </Button>
        </div>
      </div>

      {discoverFeedback && (
        <Banner tone={discoverFeedback.tone} title={discoverFeedback.title}>
          {discoverFeedback.detail}
        </Banner>
      )}

      {/* Main Layout: Manual Intake Form + Price Creep Detector */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))",
          gap: 16,
          alignItems: "start",
        }}
      >
        {/* Manual Invoice Intake Form */}
        <Panel title="Manual Invoice Intake">
          <form onSubmit={handleSubmitInvoice} style={{ display: "grid", gap: 14 }}>
            {submitFeedback && (
              <Banner tone={submitFeedback.tone} title={submitFeedback.title}>
                {submitFeedback.detail}
              </Banner>
            )}

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
                gap: 12,
              }}
            >
              <Field label="Vendor Name" hint="Legal or commercial payee name">
                {(id, d) => (
                  <TextInput
                    id={id}
                    aria-describedby={d}
                    placeholder="e.g. Amazon Web Services"
                    value={vendorName}
                    onChange={(e) => setVendorName(e.target.value)}
                  />
                )}
              </Field>

              <Field label="Vendor ID (Optional)" hint="Matches existing Vendor Master ID">
                {(id, d) => (
                  <TextInput
                    id={id}
                    aria-describedby={d}
                    placeholder="e.g. vendor_aws"
                    value={vendorId}
                    onChange={(e) => setVendorId(e.target.value)}
                  />
                )}
              </Field>
            </div>

            <Field label="Paying Treasury Account">
              {(id) => (
                <Select
                  id={id}
                  value={accountId}
                  onChange={setAccountId}
                  options={accountOptions}
                />
              )}
            </Field>

            <Field label="Invoice Title">
              {(id) => (
                <TextInput
                  id={id}
                  placeholder="e.g. AWS Production Cloud — Q4 Compute"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              )}
            </Field>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
                gap: 12,
              }}
            >
              <Field
                label="Amount (USDC)"
                hint="Exact 6-decimal USDC string"
                error={amountUsdc !== "" && !amountValid ? "Enter a valid USDC amount (max 6 decimals)" : undefined}
              >
                {(id, d) => (
                  <UsdcInput
                    id={id}
                    describedBy={d}
                    value={amountUsdc}
                    onChange={(v, valid) => {
                      setAmountUsdc(v);
                      setAmountValid(Boolean(valid));
                    }}
                  />
                )}
              </Field>

              <Field label="Due Date">
                {(id) => (
                  <TextInput
                    id={id}
                    type="date"
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                  />
                )}
              </Field>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
                gap: 12,
              }}
            >
              <Field label="Invoice Reference">
                {(id) => (
                  <TextInput
                    id={id}
                    placeholder="INV-2026-00412"
                    value={invoiceRef}
                    onChange={(e) => setInvoiceRef(e.target.value)}
                  />
                )}
              </Field>

              <Field label="PO Reference">
                {(id) => (
                  <TextInput
                    id={id}
                    placeholder="PO-8841"
                    value={poReference}
                    onChange={(e) => setPoReference(e.target.value)}
                  />
                )}
              </Field>

              <Field label="Preferred Payment Rail">
                {(id) => (
                  <Select
                    id={id}
                    value={preferredRail}
                    onChange={setPreferredRail}
                    options={railOptions}
                  />
                )}
              </Field>
            </div>

            <Field
              label="Raw Invoice Text / Notes (Optional)"
              hint="Paste invoice body or email text for 3-way match and clause extraction."
            >
              {(id, d) => (
                <textarea
                  id={id}
                  aria-describedby={d}
                  className="bz-input"
                  rows={4}
                  placeholder="Paste raw invoice line items, payment instructions, or billing email text…"
                  value={rawText}
                  onChange={(e) => setRawText(e.target.value)}
                />
              )}
            </Field>

            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button type="submit" variant="primary" loading={submitBusy} disabled={!canSubmit}>
                Ingest Invoice
              </Button>
            </div>
          </form>
        </Panel>

        {/* Price Creep Anomaly Detector */}
        <Panel
          title="Price Creep Anomaly Detector"
          actions={
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              {creepAlerts.length > 0 && (
                <Badge tone="danger">{creepAlerts.length} Alert{creepAlerts.length === 1 ? "" : "s"}</Badge>
              )}
              <Button variant="quiet" onClick={loadQueues} style={{ padding: "4px 8px" }}>
                Refresh
              </Button>
            </div>
          }
        >
          <div style={{ display: "grid", gap: 12 }}>
            {creepError && (
              <Banner tone="danger" title="Could not load price creep alerts">
                {creepError}
              </Banner>
            )}

            {creepLoading ? (
              <div style={{ display: "grid", gap: 10 }}>
                <Skeleton h={80} />
                <Skeleton h={80} />
              </div>
            ) : creepAlerts.length === 0 ? (
              <EmptyState title="No price creep anomalies detected">
                <p className="bz-muted" style={{ margin: "4px 0 0" }}>
                  Recurring invoices are within your declared variance tolerances.
                </p>
              </EmptyState>
            ) : (
              creepAlerts.map((alert) => (
                <div
                  key={alert.alertId}
                  style={{
                    padding: 14,
                    borderRadius: "var(--r-ctl)",
                    border: "1px solid var(--rule)",
                    background: "var(--sunken)",
                    display: "grid",
                    gap: 10,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                    <div>
                      <strong>{alert.title}</strong>
                      <div className="bz-faint" style={{ fontSize: "0.8rem" }}>
                        <Link
                          to={`/vendors/${encodeURIComponent(alert.vendorId)}`}
                          style={{ color: "var(--info)", textDecoration: "underline" }}
                        >
                          {alert.vendorName}
                        </Link>
                        {" · "}
                        Detected {new Date(alert.detectedAt).toLocaleDateString()}
                      </div>
                    </div>
                    <Badge tone={alert.severity === "CRITICAL" ? "danger" : "gate"}>
                      {alert.severity} · +{Number(alert.deltaPct ?? 0).toFixed(1)}%
                    </Badge>
                  </div>

                  <dl className="bz-kv" style={{ fontSize: "var(--fs-0)" }}>
                    <dt>Baseline Amount</dt>
                    <dd>{formatUsdc(String(alert.baselineAmountUsdc ?? "0"), { symbol: true })}</dd>
                    <dt>Current Billed</dt>
                    <dd style={{ fontWeight: 600 }}>
                      {formatUsdc(String(alert.currentAmountUsdc ?? "0"), { symbol: true })}
                    </dd>
                    <dt>Delta Spike</dt>
                    <dd style={{ color: "var(--danger)", fontWeight: 600 }}>
                      +{formatUsdc(String(alert.deltaUsdc ?? "0"), { symbol: true })}
                    </dd>
                  </dl>

                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {alert.liabilityId && (
                      <Link
                        to={`/bills/${encodeURIComponent(alert.liabilityId)}`}
                        className="bz-btn"
                        data-v="secondary"
                        style={{ textDecoration: "none", padding: "4px 10px", fontSize: "var(--fs-0)" }}
                      >
                        Inspect Bill →
                      </Link>
                    )}
                    <Link
                      to={`/vendors/${encodeURIComponent(alert.vendorId)}`}
                      className="bz-btn"
                      data-v="quiet"
                      style={{ textDecoration: "none", padding: "4px 10px", fontSize: "var(--fs-0)" }}
                    >
                      Vendor Profile
                    </Link>
                  </div>
                </div>
              ))
            )}
          </div>
        </Panel>
      </div>

      {/* Recurring Proposals Review Queue */}
      <Panel
        title="Recurring Proposals Review Queue"
        actions={
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            {pendingProposalsCount > 0 && (
              <Badge tone="gate">{pendingProposalsCount} Pending Review</Badge>
            )}
            <Badge tone="neutral" hollow>
              {proposals.length} total
            </Badge>
          </div>
        }
      >
        <div style={{ display: "grid", gap: 12 }}>
          {proposalError && (
            <Banner tone="danger" title="Proposals Queue Error">
              {proposalError}
            </Banner>
          )}

          {proposalsLoading ? (
            <div style={{ display: "grid", gap: 10 }}>
              <Skeleton h={96} />
              <Skeleton h={96} />
            </div>
          ) : proposals.length === 0 ? (
            <EmptyState
              title="No recurring bill proposals in queue"
              action={
                <Button variant="secondary" loading={discoverBusy} onClick={handleTriggerDiscovery}>
                  Run AI Discovery Scan
                </Button>
              }
            >
              <p className="bz-muted" style={{ margin: "4px 0 0" }}>
                When Liability Radar (#102) detects a new recurring subscription or schedule edit, it will appear here for human approval.
              </p>
            </EmptyState>
          ) : (
            proposals.map((p) => {
              const isPending = p.status === "PENDING_HUMAN_APPROVAL";
              const statusTone =
                p.status === "APPROVED"
                  ? "auto"
                  : p.status === "REJECTED"
                  ? "danger"
                  : "gate";

              return (
                <div
                  key={p.proposalId}
                  style={{
                    padding: 16,
                    borderRadius: "var(--r-ctl)",
                    border: "1px solid var(--rule)",
                    background: "var(--surface)",
                    display: "grid",
                    gap: 12,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "flex-start",
                      flexWrap: "wrap",
                      gap: 10,
                    }}
                  >
                    <div style={{ display: "grid", gap: 4 }}>
                      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                        <Badge tone="info" hollow>
                          {p.actionType}
                        </Badge>
                        <strong>{p.details.title}</strong>
                        <Badge tone={statusTone}>{p.status.replace(/_/g, " ")}</Badge>
                      </div>
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", fontSize: "var(--fs-0)" }}>
                        <span className="bz-muted">Proposed by:</span>
                        <Badge tone="neutral" hollow>
                          {p.proposedBy}
                        </Badge>
                        {typeof p.details.confidence === "number" && (
                          <Badge tone="invested">
                            {Math.round(
                              p.details.confidence <= 1
                                ? p.details.confidence * 100
                                : p.details.confidence
                            )}
                            % confidence
                          </Badge>
                        )}
                        <span className="bz-faint">· Account: {p.accountId}</span>
                        <span className="bz-faint">· Vendor: {p.vendorId}</span>
                      </div>
                    </div>

                    <div style={{ textAlign: "right" }}>
                      <div className="bz-fig" style={{ fontSize: "var(--fs-2)", fontWeight: 600 }}>
                        {formatUsdc(String(p.details?.amountUsdc ?? "0"), { symbol: true })}
                      </div>
                      {p.details.frequencyCron && (
                        <div className="bz-hash bz-faint">{p.details.frequencyCron}</div>
                      )}
                    </div>
                  </div>

                  {p.details.rationale && (
                    <p className="bz-muted" style={{ margin: 0, fontSize: "var(--fs-0)" }}>
                      {p.details.rationale}
                    </p>
                  )}

                  {isPending && (
                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "1fr auto",
                        gap: 10,
                        alignItems: "center",
                        paddingTop: 4,
                      }}
                    >
                      <TextInput
                        placeholder="Optional approval/rejection memo for audit trail…"
                        value={instructionByProposal[p.proposalId] || ""}
                        onChange={(e) =>
                          setInstructionByProposal((prev) => ({
                            ...prev,
                            [p.proposalId]: e.target.value,
                          }))
                        }
                      />
                      <div style={{ display: "flex", gap: 8 }}>
                        <Button
                          variant="primary"
                          loading={decidingProposalId === p.proposalId}
                          onClick={() => handleProposalDecision(p.proposalId, "APPROVE")}
                        >
                          Approve
                        </Button>
                        <Button
                          variant="danger"
                          loading={decidingProposalId === p.proposalId}
                          onClick={() => handleProposalDecision(p.proposalId, "REJECT")}
                        >
                          Reject
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </Panel>
    </div>
  );
}
