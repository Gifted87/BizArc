import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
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
import { FIAT_LABEL, LiabilityStatusBadge, RailBadge } from "../domain";
import { formatUsdc } from "../money";
import {
  addVendorBank,
  addVendorCard,
  deleteVendorBank,
  getVendorDetail,
  setVendorAllowlist,
  unlockVendorRule3,
  type VendorBankItem,
  type VendorDetailResponse,
} from "../api/payablesPhase2Api";
import type * as T from "../types";

function statusTone(status?: string): Tone {
  const s = (status || "").toUpperCase();
  if (s === "SETTLED" || s === "EXECUTED" || s === "COMPLETED" || s === "UNLOCKED") return "auto";
  if (s === "PROCESSING" || s === "INITIATED") return "info";
  if (s.includes("PENDING") || s.includes("ESCALATED") || s.includes("SPRS")) return "gate";
  if (s === "FAILED" || s === "REJECTED") return "danger";
  return "neutral";
}

function isCardItem(b: any): boolean {
  const method = String(
    b?.subMethod ?? b?.fiatSubMethod ?? b?.paymentSubMethod ?? b?.method ?? ""
  ).toUpperCase();
  return method === "PUSH_TO_CARD" || Boolean(b?.cardLast4 || b?.card_last4 || b?.cardNetwork);
}

export function VendorDetailView() {
  const { id } = useParams<{ id: string }>();
  const vendorId = id || "";
  const navigate = useNavigate();

  const [detail, setDetail] = useState<VendorDetailResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Allowlist state
  const [allowlistBusy, setAllowlistBusy] = useState<boolean>(false);
  const [allowlistFeedback, setAllowlistFeedback] = useState<{
    tone: Tone;
    message: string;
    txHash?: string;
  } | null>(null);

  // Rule-3 Unlock form state
  const [unlockReason, setUnlockReason] = useState<string>("");
  const [newPayoutAddress, setNewPayoutAddress] = useState<string>("");
  const [unlockSprsId, setUnlockSprsId] = useState<string>("");
  const [unlockSig, setUnlockSig] = useState<string>("");
  const [unlockBusy, setUnlockBusy] = useState<boolean>(false);
  const [unlockFeedback, setUnlockFeedback] = useState<{
    tone: Tone;
    message: string;
    sprsRequestId?: string;
  } | null>(null);

  // Add Bank form state
  const [showBankForm, setShowBankForm] = useState<boolean>(false);
  const [bankHolderName, setBankHolderName] = useState<string>("");
  const [bankIban, setBankIban] = useState<string>("");
  const [bankRouting, setBankRouting] = useState<string>("");
  const [bankName, setBankName] = useState<string>("");
  const [bankCountry, setBankCountry] = useState<string>("US");
  const [bankSubMethod, setBankSubMethod] = useState<"FEDWIRE" | "ACH" | "SEPA" | "SWIFT">("FEDWIRE");
  const [bankBusy, setBankBusy] = useState<boolean>(false);
  const [bankError, setBankError] = useState<string | null>(null);
  const [deletingBankId, setDeletingBankId] = useState<string | null>(null);

  // Add Card form state
  const [showCardForm, setShowCardForm] = useState<boolean>(false);
  const [cardHolderName, setCardHolderName] = useState<string>("");
  const [cardLast4, setCardLast4] = useState<string>("");
  const [cardNetwork, setCardNetwork] = useState<string>("VISA");
  const [cardToken, setCardToken] = useState<string>("");
  const [cardBusy, setCardBusy] = useState<boolean>(false);
  const [cardError, setCardError] = useState<string | null>(null);

  const loadDetail = useCallback(async () => {
    if (!vendorId) return;
    setLoading(true);
    setError(null);

    try {
      const res = await getVendorDetail(vendorId);
      if (res.success) {
        setDetail((res.data ?? res) as VendorDetailResponse);
      } else {
        setDetail(null);
        setError(res.error || "Failed to load vendor details.");
      }
    } catch (err: any) {
      setDetail(null);
      setError(err?.message || "Network error loading vendor details.");
    } finally {
      setLoading(false);
    }
  }, [vendorId]);

  useEffect(() => {
    loadDetail();
  }, [loadDetail]);

  const rawDetail: any = detail || {};
  const vendor: any = rawDetail.vendor || rawDetail;

  const allBankRecords: VendorBankItem[] = useMemo(() => {
    const fromTop = Array.isArray(rawDetail.banks) ? rawDetail.banks : [];
    const fromVendor = Array.isArray(vendor?.banks) ? vendor.banks : [];
    return fromTop.length > 0 ? fromTop : fromVendor;
  }, [rawDetail, vendor]);

  const bankAccounts = useMemo(
    () => allBankRecords.filter((b) => !isCardItem(b)),
    [allBankRecords]
  );

  const savedCards = useMemo(() => {
    const explicitCards = Array.isArray(rawDetail.cards) ? rawDetail.cards : [];
    const cardsInBanks = allBankRecords.filter((b) => isCardItem(b));
    if (explicitCards.length > 0) return explicitCards;
    return cardsInBanks;
  }, [rawDetail, allBankRecords]);

  const recentPayments: any[] = useMemo(
    () => (Array.isArray(rawDetail.recentPayments) ? rawDetail.recentPayments : []),
    [rawDetail]
  );

  const recentLiabilities: any[] = useMemo(
    () => (Array.isArray(rawDetail.recentLiabilities) ? rawDetail.recentLiabilities : []),
    [rawDetail]
  );

  const isAllowlisted = Boolean(
    vendor?.allowlistedOnVault ?? vendor?.allowlisted ?? vendor?.isAllowlisted ?? rawDetail?.allowlisted ?? false
  );
  const isChangeLocked =
    vendor?.changeLock !== undefined
      ? Boolean(vendor.changeLock)
      : Boolean(vendor?.change_lock ?? true);

  const preferredRail = String(
    vendor?.preferredRail || vendor?.payoutRail || "DISBURSAL_VAULT"
  ).toUpperCase() as T.PaymentRail;

  // Toggle DisbursalVault allowlist
  const handleToggleAllowlist = async () => {
    if (!vendorId) return;
    setAllowlistBusy(true);
    setAllowlistFeedback(null);
    const nextState = !isAllowlisted;

    try {
      const res = await setVendorAllowlist(vendorId, nextState);
      if (res.success) {
        const d: any = res.data ?? res;
        setAllowlistFeedback({
          tone: "auto",
          message: nextState
            ? "Vendor allowlisted on DisbursalVault."
            : "Vendor removed from DisbursalVault allowlist.",
          txHash: d?.txHash,
        });
        await loadDetail();
      } else {
        setAllowlistFeedback({
          tone: "danger",
          message: res.error || "Failed to update DisbursalVault allowlist.",
        });
      }
    } catch (err: any) {
      setAllowlistFeedback({
        tone: "danger",
        message: err?.message || "Network error updating allowlist.",
      });
    } finally {
      setAllowlistBusy(false);
    }
  };

  // Rule-3 SPRS Unlock submit
  const handleUnlockRule3 = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vendorId || !unlockReason.trim()) return;
    setUnlockBusy(true);
    setUnlockFeedback(null);

    const payload = {
      reason: unlockReason.trim(),
      newPayoutAddress: newPayoutAddress.trim() || undefined,
      sprsRequestId: unlockSprsId.trim() || undefined,
      adminSignature: unlockSig.trim() || undefined,
    };

    try {
      const res = await unlockVendorRule3(vendorId, payload);
      if (res.success) {
        const d: any = res.data ?? res;
        setUnlockFeedback({
          tone: d?.sprsRequestId ? "gate" : "auto",
          message: d?.message || `Rule-3 status updated (${d?.status || "OK"}).`,
          sprsRequestId: d?.sprsRequestId,
        });
        setUnlockReason("");
        setNewPayoutAddress("");
        setUnlockSprsId("");
        setUnlockSig("");
        await loadDetail();
      } else {
        setUnlockFeedback({
          tone: "danger",
          message: res.error || "Rule-3 unlock request failed.",
        });
      }
    } catch (err: any) {
      setUnlockFeedback({
        tone: "danger",
        message: err?.message || "Network error submitting Rule-3 unlock.",
      });
    } finally {
      setUnlockBusy(false);
    }
  };

  // Add Bank Account
  const handleAddBank = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vendorId || !bankHolderName.trim() || !bankIban.trim() || !bankRouting.trim()) return;
    setBankBusy(true);
    setBankError(null);

    const payload = {
      accountHolderName: bankHolderName.trim(),
      ibanAccountNumber: bankIban.trim(),
      routingSwift: bankRouting.trim(),
      bankName: bankName.trim() || undefined,
      bankCountry: bankCountry.trim() || "US",
      paymentSubMethod: bankSubMethod,
    };

    try {
      const res = await addVendorBank(vendorId, payload);
      if (!res.success) {
        setBankError(res.error || "Failed to add bank account.");
        return;
      }
      setBankHolderName("");
      setBankIban("");
      setBankRouting("");
      setBankName("");
      setShowBankForm(false);
      await loadDetail();
    } catch (err: any) {
      setBankError(err?.message || "Network error adding bank account.");
    } finally {
      setBankBusy(false);
    }
  };

  // Delete Bank / Card
  const handleDeleteBank = async (bankId: string) => {
    if (!vendorId || !bankId) return;
    setDeletingBankId(bankId);

    try {
      const res = await deleteVendorBank(vendorId, bankId);
      if (res.success) {
        await loadDetail();
      } else {
        setBankError(res.error || "Failed to remove beneficiary account.");
      }
    } catch (err: any) {
      setBankError(err?.message || "Network error removing beneficiary account.");
    } finally {
      setDeletingBankId(null);
    }
  };

  // Add Push-to-Card
  const handleAddCard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vendorId || !cardHolderName.trim() || !/^\d{4}$/.test(cardLast4.trim())) {
      setCardError("Enter the cardholder name and exact last 4 digits.");
      return;
    }
    setCardBusy(true);
    setCardError(null);

    const payload = {
      accountHolderName: cardHolderName.trim(),
      cardLast4: cardLast4.trim(),
      cardNetwork,
      cardToken: cardToken.trim() || undefined,
    };

    try {
      const res = await addVendorCard(vendorId, payload);
      if (!res.success) {
        setCardError(res.error || "Failed to add card.");
        return;
      }
      setCardHolderName("");
      setCardLast4("");
      setCardToken("");
      setShowCardForm(false);
      await loadDetail();
    } catch (err: any) {
      setCardError(err?.message || "Network error adding card.");
    } finally {
      setCardBusy(false);
    }
  };

  const paymentCols: Column<any>[] = [
    {
      key: "ref",
      header: "Reference",
      render: (p) => (
        <span className="bz-hash" style={{ fontSize: "0.82rem" }}>
          {(p.reference ?? p.invoiceRef) || p.paymentId || p.payoutId || "Direct"}
        </span>
      ),
    },
    {
      key: "rail",
      header: "Rail",
      render: (p) => (
        <RailBadge
          rail={(p.rail || "DISBURSAL_VAULT") as T.PaymentRail}
          sub={p.subMethod ?? p.fiatSubMethod ?? p.paymentSubMethod}
        />
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (p) => <Badge tone={statusTone(p.status)}>{p.status || "RECORDED"}</Badge>,
    },
    {
      key: "tx",
      header: "Tx Hash",
      render: (p) =>
        p.txHash ? (
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <CopyChip value={p.txHash} label="transaction hash" />
            <a
              href={`https://testnet.arcscan.app/tx/${p.txHash}`}
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: "var(--info)", fontSize: "0.8rem", fontWeight: 600 }}
            >
              ArcScan ↗
            </a>
          </div>
        ) : (
          <span className="bz-faint">—</span>
        ),
    },
    {
      key: "amount",
      header: "Amount (USDC)",
      align: "r",
      render: (p) => (
        <span className="bz-fig" style={{ fontWeight: 600 }}>
          {formatUsdc(String(p.amountUsdc ?? "0"), { symbol: true })}
        </span>
      ),
    },
  ];

  const liabilityCols: Column<any>[] = [
    {
      key: "title",
      header: "Bill / Liability",
      render: (l) => (
        <Link
          to={`/bills/${encodeURIComponent(l.liabilityId || l.id)}`}
          style={{ fontWeight: 600, color: "var(--ink)", textDecoration: "none" }}
        >
          {l.title || l.liabilityId}
        </Link>
      ),
    },
    {
      key: "due",
      header: "Due Date",
      render: (l) => (
        <span className="bz-faint">
          {l.dueDate ? new Date(l.dueDate).toLocaleDateString() : "—"}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (l) =>
        l.status ? (
          <LiabilityStatusBadge status={l.status as T.LiabilityStatus} />
        ) : (
          <Badge tone="neutral">—</Badge>
        ),
    },
    {
      key: "amount",
      header: "Amount (USDC)",
      align: "r",
      render: (l) => (
        <span className="bz-fig" style={{ fontWeight: 600 }}>
          {formatUsdc(String(l.amountUsdc ?? "0"), { symbol: true })}
        </span>
      ),
    },
  ];

  if (loading) {
    return (
      <div style={{ display: "grid", gap: 20 }}>
        <Skeleton h={48} w="50%" />
        <Skeleton h={180} />
        <Skeleton h={220} />
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div style={{ display: "grid", gap: 16 }}>
        <Button variant="quiet" onClick={() => navigate("/vendors")} style={{ justifySelf: "start" }}>
          ← Back to Vendors
        </Button>
        <Banner tone="danger" title="Vendor Not Available">
          {error || "Could not load vendor profile."}
        </Banner>
      </div>
    );
  }

  return (
    <div style={{ display: "grid", gap: 24 }}>
      {/* Profile Header */}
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
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <Button
              variant="quiet"
              style={{ padding: "2px 8px" }}
              onClick={() => navigate("/vendors")}
            >
              ← Back to Vendors
            </Button>
            <span className="bz-faint bz-hash" style={{ fontSize: "0.8rem" }}>
              {vendor.vendorId || vendorId}
            </span>
          </div>
          <h1 style={{ fontSize: "var(--fs-3)", fontWeight: 700, margin: 0, color: "var(--ink)" }}>
            {vendor.name || vendorId}
          </h1>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <Badge tone="neutral">{vendor.authorizedCategory || "GENERAL_OPEX"}</Badge>
            <RailBadge rail={preferredRail} />
            <Badge tone={isChangeLocked ? "auto" : "danger"}>
              {isChangeLocked ? "Rule-3 Change-Locked" : "Unlocked"}
            </Badge>
            <Badge tone={isAllowlisted ? "liquid" : "gate"} hollow>
              {isAllowlisted ? "DisbursalVault Allowlisted" : "Not Allowlisted"}
            </Badge>
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Button
            variant="primary"
            onClick={() =>
              navigate(`/payables/pay?vendorId=${encodeURIComponent(vendor.vendorId || vendorId)}`)
            }
          >
            Pay This Vendor
          </Button>
        </div>
      </div>

      {/* Profile Details Summary */}
      <Panel title="Verified Vendor Profile">
        <dl className="bz-kv">
          <dt>Vendor ID</dt>
          <dd className="bz-hash">{vendor.vendorId || vendorId}</dd>
          <dt>Tax ID / EIN</dt>
          <dd>{vendor.taxId || vendor.tax_id || "—"}</dd>
          <dt>Verified Payout Address</dt>
          <dd>
            {vendor.verifiedPayoutAddress ? (
              <CopyChip value={vendor.verifiedPayoutAddress} label="payout address" />
            ) : (
              <span className="bz-faint">None (Fiat / Bank Only)</span>
            )}
          </dd>
          <dt>Verified By Admin</dt>
          <dd>{vendor.verifiedByAdmin || vendor.verified_by_admin || "System"}</dd>
          <dt>Last Verified</dt>
          <dd>
            {vendor.lastVerifiedAt || vendor.last_verified_at
              ? new Date(vendor.lastVerifiedAt || vendor.last_verified_at).toLocaleString()
              : "—"}
          </dd>
        </dl>
      </Panel>

      {/* Security Controls Grid: Allowlist + Rule-3 Unlock */}
      <div
        style={{
          display: "grid",
          gap: 20,
          gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))",
        }}
      >
        {/* On-Chain DisbursalVault Allowlist Card */}
        <Panel
          title="On-Chain DisbursalVault Allowlist"
          actions={
            <Badge tone={isAllowlisted ? "auto" : "gate"}>
              {isAllowlisted ? "Allowlisted" : "Not Allowlisted"}
            </Badge>
          }
        >
          <div style={{ display: "grid", gap: 14 }}>
            <p className="bz-muted" style={{ margin: 0, fontSize: "0.88rem" }}>
              DisbursalVault smart contracts on Arc L1 enforce an on-chain payee allowlist. Only allowlisted vendors can receive autonomous Rail 1 vault disbursements.
            </p>

            {allowlistFeedback && (
              <Banner tone={allowlistFeedback.tone}>
                <div>{allowlistFeedback.message}</div>
                {allowlistFeedback.txHash && (
                  <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 6, flexWrap: "wrap" }}>
                    <CopyChip value={allowlistFeedback.txHash} label="allowlist tx hash" />
                    <a
                      href={`https://testnet.arcscan.app/tx/${allowlistFeedback.txHash}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ color: "var(--info)", fontSize: "0.8rem", fontWeight: 600 }}
                    >
                      ArcScan ↗
                    </a>
                  </div>
                )}
              </Banner>
            )}

            <div>
              <Button
                variant={isAllowlisted ? "secondary" : "primary"}
                loading={allowlistBusy}
                onClick={handleToggleAllowlist}
              >
                {isAllowlisted ? "Remove from Allowlist" : "Add to DisbursalVault Allowlist"}
              </Button>
            </div>
          </div>
        </Panel>

        {/* Rule-3 Payee Substitution Defense (SPRS Unlock) Card */}
        <Panel
          title="Rule-3 Payee Substitution Defense"
          actions={
            <Badge tone={isChangeLocked ? "auto" : "danger"}>
              {isChangeLocked ? "Change-Locked" : "Unlocked"}
            </Badge>
          }
        >
          <form onSubmit={handleUnlockRule3} style={{ display: "grid", gap: 12 }}>
            <p className="bz-muted" style={{ margin: 0, fontSize: "0.88rem" }}>
              Modifying a verified vendor's payout destination requires a logged justification and SPRS executive authorization to prevent invoice substitution fraud.
            </p>

            <Field label="Reason for Rule-3 Unlock / Address Change">
              {(id) => (
                <TextInput
                  id={id}
                  value={unlockReason}
                  onChange={(e) => setUnlockReason(e.target.value)}
                  placeholder="e.g. Out-of-band CFO verification of updated treasury wallet"
                  required
                />
              )}
            </Field>

            <Field label="New Payout Address (Optional)">
              {(id) => (
                <TextInput
                  id={id}
                  className="bz-hash"
                  value={newPayoutAddress}
                  onChange={(e) => setNewPayoutAddress(e.target.value)}
                  placeholder="0x..."
                />
              )}
            </Field>

            <div style={{ display: "grid", gap: 10, gridTemplateColumns: "1fr 1fr" }}>
              <Field label="SPRS Request ID (Optional)">
                {(id) => (
                  <TextInput
                    id={id}
                    value={unlockSprsId}
                    onChange={(e) => setUnlockSprsId(e.target.value)}
                    placeholder="spr_..."
                  />
                )}
              </Field>
              <Field label="Admin EIP-712 Signature (Optional)">
                {(id) => (
                  <TextInput
                    id={id}
                    className="bz-hash"
                    value={unlockSig}
                    onChange={(e) => setUnlockSig(e.target.value)}
                    placeholder="0x..."
                  />
                )}
              </Field>
            </div>

            {unlockFeedback && (
              <Banner tone={unlockFeedback.tone}>
                <div>{unlockFeedback.message}</div>
                {unlockFeedback.sprsRequestId && (
                  <div style={{ marginTop: 6 }}>
                    SPRS ID: <CopyChip value={unlockFeedback.sprsRequestId} label="SPRS ID" />{" "}
                    <Link to="/approvals" style={{ color: "inherit", fontWeight: 600 }}>
                      View in Approvals →
                    </Link>
                  </div>
                )}
              </Banner>
            )}

            <div>
              <Button type="submit" variant="secondary" loading={unlockBusy}>
                Request Rule-3 Unlock
              </Button>
            </div>
          </form>
        </Panel>
      </div>

      {/* Multi-Bank Accounts Management (FEDWIRE / ACH / SEPA / SWIFT) */}
      <Panel
        title="Multi-Bank Beneficiary Accounts (Fedwire · ACH · SEPA · SWIFT)"
        actions={
          <Button
            variant={showBankForm ? "quiet" : "secondary"}
            onClick={() => setShowBankForm((v) => !v)}
          >
            {showBankForm ? "Close Form" : "+ Add Bank Account"}
          </Button>
        }
      >
        <div style={{ display: "grid", gap: 16 }}>
          {bankError && <Banner tone="danger">{bankError}</Banner>}

          {showBankForm && (
            <form
              onSubmit={handleAddBank}
              style={{
                padding: 16,
                borderRadius: "var(--r-panel)",
                background: "var(--sunken)",
                border: "1px solid var(--rule)",
                display: "grid",
                gap: 12,
              }}
            >
              <div
                style={{
                  display: "grid",
                  gap: 12,
                  gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
                }}
              >
                <Field label="Account Holder Name (Required)">
                  {(id) => (
                    <TextInput
                      id={id}
                      value={bankHolderName}
                      onChange={(e) => setBankHolderName(e.target.value)}
                      placeholder="e.g. Cooley LLP Operating Trust"
                      required
                    />
                  )}
                </Field>

                <Field label="Payment Sub-Method">
                  {(id) => (
                    <Select
                      id={id}
                      value={bankSubMethod}
                      onChange={(v) =>
                        setBankSubMethod(v as "FEDWIRE" | "ACH" | "SEPA" | "SWIFT")
                      }
                      options={[
                        { value: "FEDWIRE", label: "Fedwire (US Domestic Wire)" },
                        { value: "ACH", label: "ACH (US Bank Transfer)" },
                        { value: "SEPA", label: "SEPA (EU Euro Transfer)" },
                        { value: "SWIFT", label: "SWIFT (International Wire)" },
                      ]}
                    />
                  )}
                </Field>

                <Field label="Account Number / IBAN (Required)">
                  {(id) => (
                    <TextInput
                      id={id}
                      className="bz-hash"
                      value={bankIban}
                      onChange={(e) => setBankIban(e.target.value)}
                      placeholder="e.g. 000482910422 or DE89..."
                      required
                    />
                  )}
                </Field>

                <Field label="Routing / SWIFT BIC (Required)">
                  {(id) => (
                    <TextInput
                      id={id}
                      className="bz-hash"
                      value={bankRouting}
                      onChange={(e) => setBankRouting(e.target.value)}
                      placeholder="e.g. 021000021 or CHASUS33"
                      required
                    />
                  )}
                </Field>

                <Field label="Bank Name">
                  {(id) => (
                    <TextInput
                      id={id}
                      value={bankName}
                      onChange={(e) => setBankName(e.target.value)}
                      placeholder="e.g. JPMorgan Chase"
                    />
                  )}
                </Field>

                <Field label="Bank Country (ISO-2)">
                  {(id) => (
                    <TextInput
                      id={id}
                      value={bankCountry}
                      onChange={(e) => setBankCountry(e.target.value.toUpperCase())}
                      placeholder="US"
                      maxLength={2}
                    />
                  )}
                </Field>
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <Button type="button" variant="quiet" onClick={() => setShowBankForm(false)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" loading={bankBusy}>
                  Save Bank Account
                </Button>
              </div>
            </form>
          )}

          {bankAccounts.length === 0 ? (
            <EmptyState title="No bank accounts linked">
              Add a verified Fedwire, ACH, SEPA, or SWIFT beneficiary account to enable Rail 5 Circle Fiat Payouts.
            </EmptyState>
          ) : (
            <div style={{ display: "grid", gap: 10 }}>
              {bankAccounts.map((b: any, idx: number) => {
                const bId = b.bankAccountId || b.id || String(idx);
                const sub = String(
                  b.subMethod ?? b.fiatSubMethod ?? b.paymentSubMethod ?? "FEDWIRE"
                ).toUpperCase() as T.FiatSubMethod;
                const masked =
                  b.accountMasked ||
                  (b.ibanAccountNumber
                    ? `••••${String(b.ibanAccountNumber).slice(-4)}`
                    : "••••");
                return (
                  <div
                    key={bId}
                    style={{
                      padding: 14,
                      borderRadius: "var(--r-ctl)",
                      border: "1px solid var(--rule)",
                      background: "var(--surface-elevated)",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 12,
                    }}
                  >
                    <div style={{ display: "grid", gap: 4 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <strong style={{ color: "var(--ink)" }}>
                          {b.accountHolderName || "Beneficiary"}
                        </strong>
                        <Badge tone="info" hollow>
                          {FIAT_LABEL[sub] || sub}
                        </Badge>
                        <Badge tone={b.isVerified !== false ? "auto" : "gate"}>
                          {b.isVerified !== false ? "Verified" : "Pending"}
                        </Badge>
                      </div>
                      <div className="bz-muted" style={{ fontSize: "0.85rem" }}>
                        {b.bankName || "Bank"} ({b.bankCountry || "US"}) · Account{" "}
                        <span className="bz-hash">{masked}</span> · Routing/SWIFT{" "}
                        <span className="bz-hash">{b.routingOrSwift || b.routingSwift || "—"}</span>
                      </div>
                    </div>

                    <Button
                      variant="danger"
                      style={{ padding: "4px 10px", fontSize: "0.8rem" }}
                      loading={deletingBankId === bId}
                      onClick={() => handleDeleteBank(bId)}
                    >
                      Delete
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Panel>

      {/* Push-to-Card Management */}
      <Panel
        title="Push-to-Card Beneficiaries"
        actions={
          <Button
            variant={showCardForm ? "quiet" : "secondary"}
            onClick={() => setShowCardForm((v) => !v)}
          >
            {showCardForm ? "Close Form" : "+ Add Card"}
          </Button>
        }
      >
        <div style={{ display: "grid", gap: 16 }}>
          {cardError && <Banner tone="danger">{cardError}</Banner>}

          {showCardForm && (
            <form
              onSubmit={handleAddCard}
              style={{
                padding: 16,
                borderRadius: "var(--r-panel)",
                background: "var(--sunken)",
                border: "1px solid var(--rule)",
                display: "grid",
                gap: 12,
              }}
            >
              <div
                style={{
                  display: "grid",
                  gap: 12,
                  gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
                }}
              >
                <Field label="Cardholder Name (Required)">
                  {(id) => (
                    <TextInput
                      id={id}
                      value={cardHolderName}
                      onChange={(e) => setCardHolderName(e.target.value)}
                      placeholder="e.g. Jordan Lee"
                      required
                    />
                  )}
                </Field>

                <Field label="Card Network">
                  {(id) => (
                    <Select
                      id={id}
                      value={cardNetwork}
                      onChange={setCardNetwork}
                      options={[
                        { value: "VISA", label: "Visa Direct" },
                        { value: "MASTERCARD", label: "Mastercard Send" },
                      ]}
                    />
                  )}
                </Field>

                <Field label="Card Last 4 Digits (Required)">
                  {(id) => (
                    <TextInput
                      id={id}
                      className="bz-hash"
                      value={cardLast4}
                      onChange={(e) => setCardLast4(e.target.value.replace(/\D/g, "").slice(0, 4))}
                      placeholder="4242"
                      maxLength={4}
                      required
                    />
                  )}
                </Field>

                <Field label="Circle Card Token (Optional)">
                  {(id) => (
                    <TextInput
                      id={id}
                      className="bz-hash"
                      value={cardToken}
                      onChange={(e) => setCardToken(e.target.value)}
                      placeholder="card_tok_..."
                    />
                  )}
                </Field>
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <Button type="button" variant="quiet" onClick={() => setShowCardForm(false)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" loading={cardBusy}>
                  Save Card
                </Button>
              </div>
            </form>
          )}

          {savedCards.length === 0 ? (
            <EmptyState title="No Push-to-Card beneficiaries linked">
              Add a Visa Direct or Mastercard Send card for instant contractor & vendor card payouts.
            </EmptyState>
          ) : (
            <div style={{ display: "grid", gap: 10 }}>
              {savedCards.map((c: any, idx: number) => {
                const cId = c.bankAccountId || c.cardId || c.id || String(idx);
                const last4 = c.cardLast4 || c.card_last4 || String(c.accountMasked || "").slice(-4) || "••••";
                return (
                  <div
                    key={cId}
                    style={{
                      padding: 14,
                      borderRadius: "var(--r-ctl)",
                      border: "1px solid var(--rule)",
                      background: "var(--surface-elevated)",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 12,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                      <Badge tone="invested" hollow>
                        {c.cardNetwork || "CARD"}
                      </Badge>
                      <strong className="bz-hash" style={{ color: "var(--ink)" }}>
                        •••• {last4}
                      </strong>
                      <span className="bz-muted">{c.accountHolderName || "Cardholder"}</span>
                    </div>
                    <Button
                      variant="danger"
                      style={{ padding: "4px 10px", fontSize: "0.8rem" }}
                      loading={deletingBankId === cId}
                      onClick={() => handleDeleteBank(cId)}
                    >
                      Remove
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Panel>

      {/* Vendor Payment & Liability History */}
      <div
        style={{
          display: "grid",
          gap: 20,
          gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))",
        }}
      >
        <Panel
          title="Recent Payments"
          actions={<Badge tone="neutral">{recentPayments.length}</Badge>}
        >
          <DataTable
            columns={paymentCols}
            rows={recentPayments}
            rowKey={(p) =>
              String(p.paymentId || p.payoutId || p.id || p.txHash || `row-${recentPayments.indexOf(p)}`)
            }
            empty={<EmptyState title="No payments recorded for this vendor yet" />}
          />
        </Panel>

        <Panel
          title="Recent Bills & Liabilities"
          actions={<Badge tone="neutral">{recentLiabilities.length}</Badge>}
        >
          <DataTable
            columns={liabilityCols}
            rows={recentLiabilities}
            rowKey={(l) =>
              String(l.liabilityId || l.id || `row-${recentLiabilities.indexOf(l)}`)
            }
            empty={<EmptyState title="No liabilities linked to this vendor yet" />}
          />
        </Panel>
      </div>
    </div>
  );
}
