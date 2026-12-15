import React, { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useTreasury } from "../context/TreasuryContext";
import { useAuth } from "../context/AuthContext";
import {
  getBillDetail,
  triggerDueLiability,
} from "../api/payablesPhase2Api";
import {
  ActorTag,
  AgentChip,
  LiabilityStatusBadge,
  RailBadge,
  RAIL_LABEL,
} from "../domain";
import {
  Badge,
  Banner,
  Button,
  CopyChip,
  EmptyState,
  Field,
  Panel,
  Skeleton,
} from "../primitives";
import { formatUsdc, toMicro } from "../money";
import type * as T from "../types";

interface ExtendedBillDetail {
  liabilityId: string;
  accountId: string;
  vendorId: string;
  vendorName?: string;
  title: string;
  category: string;
  amountUsdc: string;
  dueDate: string;
  status: T.LiabilityStatus;
  payoutAddress?: string;
  isOverdue?: boolean;
  rail?: T.PaymentRail;
  preferredRail?: T.PaymentRail;
  preferredPaymentRail?: T.PaymentRail;
  subMethod?: T.FiatSubMethod;
  frequencyCron?: string;
  invoiceRef?: string;
  invoiceHash?: string;
  poReference?: string;
  poHash?: string;
  goodsReceiptRef?: string;
  sprsRequestId?: string;
  txHash?: string;
  createdAt?: string;
  updatedAt?: string;
  threeWayMatch?: {
    invoiceVerified?: boolean;
    poMatched?: boolean;
    receiptConfirmed?: boolean;
    status?: string;
  };
  auditTrail?: T.AuditEvent[];
}

function formatVendorLabel(vendorId: string): string {
  return vendorId
    .replace(/^vendor_/i, "")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function normalizeBillResponse(raw: any): ExtendedBillDetail | null {
  if (!raw || typeof raw !== "object") return null;
  const b =
    raw.liability ??
    raw.bill ??
    raw.data?.liability ??
    raw.data?.bill ??
    raw.data ??
    raw;
  if (!b || typeof b !== "object") return null;

  const liabilityId = b.liability_id ?? b.liabilityId ?? b.id;
  if (!liabilityId) return null;

  const preferredPaymentRail = (b.preferred_payment_rail ??
    b.preferredPaymentRail ??
    b.preferred_rail ??
    b.preferredRail ??
    b.rail) as T.PaymentRail | undefined;

  const rawThreeWay = b.three_way_match ?? b.threeWayMatch;
  const threeWayMatch =
    rawThreeWay && typeof rawThreeWay === "object"
      ? {
          invoiceVerified:
            rawThreeWay.invoice_verified ?? rawThreeWay.invoiceVerified,
          poMatched: rawThreeWay.po_matched ?? rawThreeWay.poMatched,
          receiptConfirmed:
            rawThreeWay.receipt_confirmed ?? rawThreeWay.receiptConfirmed,
          status: rawThreeWay.status,
        }
      : undefined;

  const rawAudit =
    b.audit_trail ?? b.auditTrail ?? raw.auditTrail ?? raw.data?.auditTrail;
  const auditTrail = Array.isArray(rawAudit)
    ? rawAudit.map((ev: any) => ({
        ...ev,
        logId: ev.logId ?? ev.log_id,
        accountId: ev.accountId ?? ev.account_id ?? "",
        actionType: ev.actionType ?? ev.action_type ?? "EVENT",
        amountUsdc: String(ev.amountUsdc ?? ev.amount_usdc ?? "0"),
        isAutonomous: Boolean(ev.isAutonomous ?? ev.is_autonomous ?? false),
        actorAgent: ev.actorAgent ?? ev.actor_agent,
        reason: ev.reason ?? "",
        txHash: ev.txHash ?? ev.tx_hash,
        createdAt: ev.createdAt ?? ev.created_at ?? new Date().toISOString(),
      }))
    : undefined;

  return {
    liabilityId: String(liabilityId),
    accountId: String(b.account_id ?? b.accountId ?? ""),
    vendorId: String(b.vendor_id ?? b.vendorId ?? ""),
    vendorName:
      (b.vendor_name ?? b.vendorName) != null
        ? String(b.vendor_name ?? b.vendorName)
        : undefined,
    title: String(b.title ?? "Untitled Bill"),
    category: String(b.category ?? "GENERAL_OPERATIONS"),
    amountUsdc: String(b.amount_usdc ?? b.amountUsdc ?? "0"),
    dueDate: String(b.due_date ?? b.dueDate ?? ""),
    status: (b.status as T.LiabilityStatus) || "SCHEDULED",
    payoutAddress:
      (b.payout_address ?? b.payoutAddress) != null
        ? String(b.payout_address ?? b.payoutAddress)
        : undefined,
    isOverdue: Boolean(b.is_overdue ?? b.isOverdue),
    rail: (b.rail ?? preferredPaymentRail) as T.PaymentRail | undefined,
    preferredRail: preferredPaymentRail,
    preferredPaymentRail,
    subMethod: (b.payment_sub_method ??
      b.paymentSubMethod ??
      b.sub_method ??
      b.subMethod ??
      b.preferred_sub_method ??
      b.preferredSubMethod) as T.FiatSubMethod | undefined,
    frequencyCron:
      (b.frequency_cron ?? b.frequencyCron) != null
        ? String(b.frequency_cron ?? b.frequencyCron)
        : undefined,
    invoiceRef:
      b.invoice_ref ??
      b.invoiceRef ??
      b.reference ??
      b.invoice_document_id ??
      b.invoiceDocumentId ??
      undefined,
    invoiceHash:
      b.source_invoice_hash ??
      b.sourceInvoiceHash ??
      b.invoice_hash ??
      b.invoiceHash ??
      undefined,
    poReference:
      b.po_reference ??
      b.poReference ??
      b.purchase_order_id ??
      b.purchaseOrderId ??
      undefined,
    poHash:
      b.source_po_hash ??
      b.sourcePoHash ??
      b.po_hash ??
      b.poHash ??
      undefined,
    goodsReceiptRef:
      b.goods_receipt_ref ??
      b.goodsReceiptRef ??
      b.goods_receipt_id ??
      b.goodsReceiptId ??
      undefined,
    sprsRequestId: b.sprs_request_id ?? b.sprsRequestId ?? undefined,
    txHash: b.tx_hash ?? b.txHash ?? undefined,
    createdAt: b.created_at ?? b.createdAt ?? undefined,
    updatedAt: b.updated_at ?? b.updatedAt ?? undefined,
    threeWayMatch,
    auditTrail,
  };
}

export function BillDetailView() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const auth = useAuth();
  const {
    liabilities,
    accounts,
    pendingSprs,
    auditEvents,
    payLiability,
    disputeLiability,
    refreshData,
  } = useTreasury();

  const [remoteBill, setRemoteBill] = useState<ExtendedBillDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [payBusy, setPayBusy] = useState(false);
  const [disputeOpen, setDisputeOpen] = useState(false);
  const [disputeReason, setDisputeReason] = useState("");
  const [disputeBusy, setDisputeBusy] = useState(false);
  const [actionBanner, setActionBanner] = useState<{
    tone: "auto" | "info" | "gate" | "danger";
    title: string;
    detail: string;
  } | null>(null);

  const localBill = useMemo(
    () => liabilities.find((l) => l.liabilityId === id) ?? null,
    [liabilities, id]
  );

  useEffect(() => {
    if (!id) return;
    if (auth.demoMode) {
      setRemoteBill(null);
      setLoadError(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setLoadError(null);

    getBillDetail(id)
      .then((res) => {
        if (cancelled) return;
        if (res.success) {
          const parsed = normalizeBillResponse(res);
          if (parsed) {
            setRemoteBill(parsed);
          }
        } else if (!localBill) {
          setLoadError(res.error || "Unable to load bill details.");
        }
      })
      .catch((err) => {
        if (!cancelled && !localBill) {
          setLoadError(err instanceof Error ? err.message : "Failed to load bill.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [id, auth.demoMode, localBill]);

  const bill: ExtendedBillDetail | null = useMemo(() => {
    if (remoteBill) {
      return {
        ...localBill,
        ...remoteBill,
        status: remoteBill.status || localBill?.status || "SCHEDULED",
      };
    }
    if (localBill) {
      return {
        ...localBill,
        preferredRail: localBill.rail,
      };
    }
    return null;
  }, [remoteBill, localBill]);

  const payingAccount = useMemo(
    () => accounts.find((a) => a.accountId === bill?.accountId) ?? null,
    [accounts, bill?.accountId]
  );

  const relatedSpr = useMemo(() => {
    if (!bill) return null;
    if (bill.sprsRequestId) {
      const byId = pendingSprs.find((s) => s.requestId === bill.sprsRequestId);
      if (byId) return byId;
    }
    return (
      pendingSprs.find(
        (s) =>
          s.targetRecipient?.vendorId === bill.vendorId &&
          s.amountUsdc === bill.amountUsdc
      ) ?? null
    );
  }, [bill, pendingSprs]);

  const relatedAudit = useMemo(() => {
    if (!bill) return [];
    if (bill.auditTrail && bill.auditTrail.length > 0) {
      return bill.auditTrail;
    }
    const lowerTitle = bill.title.toLowerCase();
    const lowerVendor = bill.vendorId.toLowerCase();
    return auditEvents.filter(
      (ev) =>
        ev.accountId === bill.accountId ||
        ev.reason.toLowerCase().includes(lowerTitle) ||
        ev.reason.toLowerCase().includes(lowerVendor)
    );
  }, [bill, auditEvents]);

  const cashReady = useMemo(() => {
    if (!bill || !payingAccount) return null;
    try {
      return toMicro(String(payingAccount.liquidUsdc ?? "0")) >= toMicro(String(bill.amountUsdc ?? "0"));
    } catch {
      return null;
    }
  }, [bill, payingAccount]);

  const threeWayStatus = useMemo(() => {
    const invOk = Boolean(
      bill?.threeWayMatch?.invoiceVerified ??
        bill?.invoiceRef ??
        bill?.invoiceHash ??
        relatedSpr?.associatedRecords?.invoiceDocumentId ??
        (bill && bill.status !== "UNMATCHED_DISPUTED")
    );
    const poOk = Boolean(
      bill?.threeWayMatch?.poMatched ??
        bill?.poReference ??
        bill?.poHash ??
        relatedSpr?.associatedRecords?.purchaseOrderId ??
        (bill && bill.status === "SETTLED")
    );
    const receiptOk = Boolean(
      bill?.threeWayMatch?.receiptConfirmed ??
        bill?.goodsReceiptRef ??
        relatedSpr?.associatedRecords?.goodsReceiptId ??
        (bill && bill.status === "SETTLED")
    );
    return { invOk, poOk, receiptOk };
  }, [bill, relatedSpr]);

  const handlePayNow = async () => {
    if (!bill) return;
    setPayBusy(true);
    setActionBanner(null);
    try {
      if (!auth.demoMode) {
        const res = await triggerDueLiability(bill.liabilityId);
        if (!res.success) {
          throw new Error(res.error || "Failed to trigger liability disbursal.");
        }
        await refreshData();
        setActionBanner({
          tone: "auto",
          title: "Disbursal Triggered",
          detail:
            res.message ||
            res.data?.message ||
            `Settlement pipeline initiated for "${bill.title}".`,
        });
      } else {
        await payLiability(bill.liabilityId);
        setActionBanner({
          tone: "auto",
          title: "Bill Settled",
          detail: `Disbursed ${formatUsdc(bill.amountUsdc, { symbol: true })} to ${bill.vendorName || formatVendorLabel(bill.vendorId)}.`,
        });
      }
    } catch (err) {
      setActionBanner({
        tone: "danger",
        title: "Settlement Blocked",
        detail: err instanceof Error ? err.message : "Could not trigger payment.",
      });
    } finally {
      setPayBusy(false);
    }
  };

  const handleDispute = async () => {
    if (!bill || disputeReason.trim().length < 4) return;
    setDisputeBusy(true);
    setActionBanner(null);
    try {
      await disputeLiability(bill.liabilityId, disputeReason.trim());
      setDisputeOpen(false);
      setDisputeReason("");
      setActionBanner({
        tone: "gate",
        title: "Bill Frozen & Disputed",
        detail: "Automated disbursal has been halted and the dispute memo is logged to the audit chain.",
      });
    } catch (err) {
      setActionBanner({
        tone: "danger",
        title: "Dispute Failed",
        detail: err instanceof Error ? err.message : "Could not freeze liability.",
      });
    } finally {
      setDisputeBusy(false);
    }
  };

  if (loading && !bill) {
    return (
      <div style={{ display: "grid", gap: 16 }}>
        <Skeleton h={32} w={260} />
        <Skeleton h={140} />
        <Skeleton h={220} />
      </div>
    );
  }

  if (!bill) {
    return (
      <Panel>
        <EmptyState
          title="Bill not found"
          action={
            <Button variant="secondary" onClick={() => navigate("/bills")}>
              ← Back to Bills
            </Button>
          }
        >
          <p className="bz-muted" style={{ margin: "4px 0 0" }}>
            {loadError || `No liability record matched ID "${id || ""}".`}
          </p>
        </EmptyState>
      </Panel>
    );
  }

  const isTerminal = bill.status === "SETTLED" || bill.status === "CANCELLED";
  const isFrozen = bill.status === "FROZEN" || bill.status === "UNMATCHED_DISPUTED";
  const effectiveRail = bill.rail || bill.preferredRail || bill.preferredPaymentRail;

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {/* Top Bar */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          flexWrap: "wrap",
          gap: 12,
        }}
      >
        <div style={{ display: "grid", gap: 6 }}>
          <div>
            <Button variant="quiet" onClick={() => navigate("/bills")} style={{ padding: "4px 8px" }}>
              ← Back to Bills
            </Button>
          </div>
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <h2 style={{ font: "600 var(--fs-4)/1.1 var(--font-figure)", margin: 0 }}>
              {bill.title}
            </h2>
            <LiabilityStatusBadge status={bill.status} />
            {bill.isOverdue && !isTerminal && <Badge tone="danger">Overdue</Badge>}
          </div>
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", fontSize: "var(--fs-0)" }}>
            <span className="bz-muted">Vendor:</span>
            <Link
              to={`/vendors/${encodeURIComponent(bill.vendorId)}`}
              style={{ color: "var(--info)", fontWeight: 600, textDecoration: "underline" }}
            >
              {bill.vendorName || formatVendorLabel(bill.vendorId)}
            </Link>
            <span className="bz-faint">·</span>
            <span className="bz-muted">ID:</span>
            <CopyChip value={bill.liabilityId} label="liability ID" />
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          {!isTerminal && !isFrozen && (
            <Button variant="primary" loading={payBusy} onClick={handlePayNow}>
              Trigger Due / Pay Now
            </Button>
          )}
          {!isTerminal && !isFrozen && (
            <Button variant="secondary" onClick={() => setDisputeOpen((v) => !v)}>
              Dispute Bill
            </Button>
          )}
          <Button
            variant="quiet"
            onClick={() => navigate("/payables/pay")}
          >
            Open Pay Vendor →
          </Button>
        </div>
      </div>

      {/* Action Feedback Banner */}
      {actionBanner && (
        <Banner tone={actionBanner.tone} title={actionBanner.title}>
          {actionBanner.detail}
        </Banner>
      )}

      {/* SPRS Approval Banner */}
      {(bill.status === "AWAITING_APPROVAL" || relatedSpr) && (
        <Banner tone="gate" title="Human Approval Gate (SPRS) Active">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
            <div>
              This liability requires an EIP-712 officer signature before autonomous settlement can proceed.
              {(bill.sprsRequestId || relatedSpr?.requestId) && (
                <span style={{ marginLeft: 8 }}>
                  SPRS ID: <span className="bz-hash">{bill.sprsRequestId || relatedSpr?.requestId}</span>
                </span>
              )}
            </div>
            <Button variant="primary" onClick={() => navigate("/approvals")}>
              Review in Approvals →
            </Button>
          </div>
        </Banner>
      )}

      {/* Inline Dispute Form */}
      {disputeOpen && (
        <Panel title="Freeze & Dispute Liability" tone="danger">
          <div style={{ display: "grid", gap: 12 }}>
            <Field
              label="Dispute Reason"
              hint="Permanently written to the Ledger Witness audit chain. Halts automated disbursal immediately."
            >
              {(fieldId, describedBy) => (
                <textarea
                  id={fieldId}
                  aria-describedby={describedBy}
                  className="bz-input"
                  rows={3}
                  placeholder="e.g. Invoice amount exceeds contracted seat tier by 18%; awaiting vendor credit memo."
                  value={disputeReason}
                  onChange={(e) => setDisputeReason(e.target.value)}
                />
              )}
            </Field>
            <div style={{ display: "flex", gap: 8 }}>
              <Button
                variant="danger"
                loading={disputeBusy}
                disabled={disputeReason.trim().length < 4}
                onClick={handleDispute}
              >
                Confirm Freeze & Dispute
              </Button>
              <Button variant="quiet" onClick={() => setDisputeOpen(false)}>
                Cancel
              </Button>
            </div>
          </div>
        </Panel>
      )}

      {/* Main 2-Column Metadata & Rail / 3-Way Match Grid */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))",
          gap: 16,
        }}
      >
        {/* Invoice Metadata */}
        <Panel title="Invoice Metadata">
          <div style={{ display: "grid", gap: 14 }}>
            <div
              style={{
                padding: 14,
                borderRadius: "var(--r-ctl)",
                background: "var(--sunken)",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "baseline",
                flexWrap: "wrap",
                gap: 8,
              }}
            >
              <span className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
                Scheduled Amount
              </span>
              <span className="bz-fig bz-total" style={{ fontSize: "var(--fs-3)", fontWeight: 600 }}>
                {formatUsdc(String(bill.amountUsdc ?? "0"), { symbol: true })}
              </span>
            </div>

            <dl className="bz-kv">
              <dt>Due Date</dt>
              <dd>
                {bill.dueDate
                  ? new Date(bill.dueDate).toLocaleDateString(undefined, {
                      weekday: "short",
                      month: "short",
                      day: "numeric",
                      year: "numeric",
                    })
                  : "—"}
              </dd>

              <dt>Category</dt>
              <dd>{bill.category}</dd>

              <dt>Paying Account</dt>
              <dd>{payingAccount ? payingAccount.name : bill.accountId || "—"}</dd>

              <dt>Schedule / Cron</dt>
              <dd>
                <span className="bz-hash">{bill.frequencyCron || "One-time"}</span>
              </dd>

              <dt>Vendor Master</dt>
              <dd>
                <Link
                  to={`/vendors/${encodeURIComponent(bill.vendorId)}`}
                  style={{ color: "var(--info)", textDecoration: "underline" }}
                >
                  {bill.vendorName || formatVendorLabel(bill.vendorId)}
                </Link>
              </dd>

              {bill.payoutAddress && (
                <>
                  <dt>Payout Address</dt>
                  <dd>
                    <CopyChip value={bill.payoutAddress} label="payout address" />
                  </dd>
                </>
              )}

              {(bill.invoiceRef || bill.invoiceHash) && (
                <>
                  <dt>Invoice Ref / Hash</dt>
                  <dd>
                    <CopyChip value={bill.invoiceHash || bill.invoiceRef || ""} label="invoice reference" />
                  </dd>
                </>
              )}

              {(bill.poReference || bill.poHash) && (
                <>
                  <dt>PO Ref / Hash</dt>
                  <dd>
                    <CopyChip value={bill.poHash || bill.poReference || ""} label="purchase order reference" />
                  </dd>
                </>
              )}

              {bill.txHash && (
                <>
                  <dt>Settlement Tx Hash</dt>
                  <dd>
                    <CopyChip value={bill.txHash} label="settlement transaction hash" />
                  </dd>
                </>
              )}
            </dl>
          </div>
        </Panel>

        {/* Payment Rail & Three-Way Match */}
        <div style={{ display: "grid", gap: 16, alignContent: "start" }}>
          <Panel
            title="Recommended Payment Rail"
            actions={
              effectiveRail ? (
                <RailBadge rail={effectiveRail} sub={bill.subMethod} />
              ) : (
                <Badge tone="neutral">Unassigned</Badge>
              )
            }
          >
            <div style={{ display: "grid", gap: 12 }}>
              <dl className="bz-kv">
                <dt>Selected Rail</dt>
                <dd>{effectiveRail ? RAIL_LABEL[effectiveRail] : "Default Disbursal Vault"}</dd>
                {bill.subMethod && (
                  <>
                    <dt>Fiat Sub-Method</dt>
                    <dd>{bill.subMethod}</dd>
                  </>
                )}
                <dt>Account Liquid Cash</dt>
                <dd style={{ color: "var(--liquid)", fontWeight: 600 }}>
                  {payingAccount ? formatUsdc(payingAccount.liquidUsdc, { symbol: true }) : "—"}
                </dd>
                <dt>Cash Readiness</dt>
                <dd>
                  {cashReady === true ? (
                    <Badge tone="auto">Liquid Cash Ready</Badge>
                  ) : cashReady === false ? (
                    <Badge tone="gate">USYC Recall Needed</Badge>
                  ) : (
                    <Badge tone="neutral">Unknown</Badge>
                  )}
                </dd>
              </dl>

              {cashReady === false && (
                <Banner tone="gate" title="Liquid Shortfall Detected">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span>Recall USYC liquidity before settlement via the 48h Pre-Flight Radar.</span>
                    <Button variant="secondary" onClick={() => navigate("/payables/radar")}>
                      Open 48h Radar
                    </Button>
                  </div>
                </Banner>
              )}
            </div>
          </Panel>

          <Panel title="Three-Way Match Verification">
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(3, 1fr)",
                gap: 10,
              }}
            >
              <div
                style={{
                  padding: 12,
                  borderRadius: "var(--r-ctl)",
                  border: "1px solid var(--rule)",
                  background: "var(--sunken)",
                  display: "grid",
                  gap: 6,
                }}
              >
                <span className="bz-faint" style={{ fontSize: "var(--fs-0)", fontWeight: 600 }}>
                  1. Invoice
                </span>
                <Badge tone={threeWayStatus.invOk ? "auto" : "danger"}>
                  {threeWayStatus.invOk ? "Verified" : "Missing"}
                </Badge>
              </div>

              <div
                style={{
                  padding: 12,
                  borderRadius: "var(--r-ctl)",
                  border: "1px solid var(--rule)",
                  background: "var(--sunken)",
                  display: "grid",
                  gap: 6,
                }}
              >
                <span className="bz-faint" style={{ fontSize: "var(--fs-0)", fontWeight: 600 }}>
                  2. Purchase Order
                </span>
                <Badge tone={threeWayStatus.poOk ? "auto" : "gate"}>
                  {threeWayStatus.poOk ? "Matched" : "Pending"}
                </Badge>
              </div>

              <div
                style={{
                  padding: 12,
                  borderRadius: "var(--r-ctl)",
                  border: "1px solid var(--rule)",
                  background: "var(--sunken)",
                  display: "grid",
                  gap: 6,
                }}
              >
                <span className="bz-faint" style={{ fontSize: "var(--fs-0)", fontWeight: 600 }}>
                  3. Goods Receipt
                </span>
                <Badge tone={threeWayStatus.receiptOk ? "auto" : "gate"}>
                  {threeWayStatus.receiptOk ? "Confirmed" : "Pending"}
                </Badge>
              </div>
            </div>
          </Panel>
        </div>
      </div>

      {/* Audit Timeline */}
      <Panel
        title="Audit Timeline"
        actions={
          <Badge tone="neutral" hollow>
            {relatedAudit.length} event{relatedAudit.length === 1 ? "" : "s"}
          </Badge>
        }
      >
        {relatedAudit.length === 0 ? (
          <EmptyState title="No audit events recorded yet">
            <p className="bz-muted" style={{ margin: "4px 0 0" }}>
              Disbursals, SPRS approvals, and disputes for this liability will appear here in chronological order.
            </p>
          </EmptyState>
        ) : (
          <div style={{ display: "grid", gap: 10 }}>
            {relatedAudit.map((ev, idx) => (
              <div
                key={ev.logId || `${ev.createdAt}-${idx}`}
                style={{
                  padding: 12,
                  borderRadius: "var(--r-ctl)",
                  border: "1px solid var(--rule)",
                  background: "var(--surface)",
                  display: "grid",
                  gap: 6,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <strong>{ev.actionType.replace(/_/g, " ")}</strong>
                    <ActorTag autonomous={ev.isAutonomous} />
                    {ev.actorAgent && <AgentChip persona={ev.actorAgent} />}
                  </div>
                  <span className="bz-fig" style={{ fontWeight: 600 }}>
                    {formatUsdc(String(ev.amountUsdc ?? "0"), { symbol: true })}
                  </span>
                </div>
                <p className="bz-muted" style={{ margin: 0, fontSize: "var(--fs-0)" }}>
                  {ev.reason}
                </p>
                <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", fontSize: "var(--fs-0)" }}>
                  <span className="bz-faint">
                    {new Date(ev.createdAt).toLocaleString()}
                  </span>
                  {ev.txHash && <CopyChip value={ev.txHash} label="transaction hash" />}
                </div>
              </div>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}
