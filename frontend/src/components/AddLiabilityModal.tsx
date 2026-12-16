import React, { useEffect, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { useTreasury } from "../context/TreasuryContext";
import { apiRequest } from "../api/httpClient";
import { createOnboardingLiability } from "../api/treasuryPhase1Api";
import { RailPicker } from "../domain";
import { Button, Field, TextInput, UsdcInput, Select, Banner, Switch } from "../primitives";
import { isUsdc } from "../money";
import type * as T from "../types";

export function AddLiabilityModal({
  onClose,
  defaultAccountId,
  onSaved,
}: {
  onClose: () => void;
  defaultAccountId?: string;
  onSaved?: () => void;
}) {
  const { demoMode } = useAuth();
  const { accounts, addLiability, refreshData } = useTreasury();

  const [vendors, setVendors] = useState<Array<{ vendorId: string; name: string; address?: string }>>([]);
  const [title, setTitle] = useState("");
  const [accountId, setAccountId] = useState(
    defaultAccountId || accounts[0]?.accountId || ""
  );
  const [vendorId, setVendorId] = useState("__new__");
  const [customVendorName, setCustomVendorName] = useState("");
  const [category, setCategory] = useState<T.LiabilityCategory>("INFRASTRUCTURE");
  const [amountUsdc, setAmountUsdc] = useState("1000.000000");
  const [amountValid, setAmountValid] = useState(true);
  const [dueDate, setDueDate] = useState(
    new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10)
  );
  const [frequencyCron, setFrequencyCron] = useState("0 0 1 * *");

  const [rail, setRail] = useState<T.PaymentRail>("CIRCLE_DEVELOPER_CONTROLLED");
  const [subMethod, setSubMethod] = useState<T.FiatSubMethod>("FEDWIRE");
  const [payoutAddress, setPayoutAddress] = useState("");
  const [serviceUrl, setServiceUrl] = useState("");
  const [fiatHolderName, setFiatHolderName] = useState("");
  const [fiatAccountNumber, setFiatAccountNumber] = useState("");
  const [fiatRoutingSwift, setFiatRoutingSwift] = useState("");
  const [fiatBankName, setFiatBankName] = useState("");
  const [fiatBankCountry, setFiatBankCountry] = useState("US");

  // Liability & Invoice Automation Math (configured per liability)
  const [expectedBaselineUsdc, setExpectedBaselineUsdc] = useState("1000.000000");
  const [priceCreepTolerancePct, setPriceCreepTolerancePct] = useState("5");
  const [autoPayCeilingUsdc, setAutoPayCeilingUsdc] = useState("1100.000000");
  const [preFlightLeadHours, setPreFlightLeadHours] = useState("48");
  const [earlyPayDiscountPct, setEarlyPayDiscountPct] = useState("0");
  const [requireThreeWayMatch, setRequireThreeWayMatch] = useState(true);
  const [autoFreezeOnPayeeChange, setAutoFreezeOnPayeeChange] = useState(true);

  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string>();

  useEffect(() => {
    if (!accountId && accounts[0]?.accountId) {
      setAccountId(accounts[0].accountId);
    }
  }, [accountId, accounts]);

  useEffect(() => {
    if (demoMode) return;
    let cancelled = false;
    apiRequest<any>("/api/vendors", { method: "GET" })
      .then((res) => {
        if (cancelled || !res.success) return;
        const rows = Array.isArray((res as any).data)
          ? (res as any).data
          : Array.isArray(res.data?.vendors)
          ? res.data.vendors
          : [];
        const mapped = rows.map((v: any) => ({
          vendorId: String(v.vendor_id || v.vendorId),
          name: String(v.name || v.vendor_id || v.vendorId),
          address: v.verified_payout_address || v.verifiedPayoutAddress || undefined,
        }));
        setVendors(mapped);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [demoMode]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(undefined);

    if (!accountId) {
      setErr("Create or select an operating account first.");
      return;
    }
    if (!title.trim()) {
      setErr("Bill title is required.");
      return;
    }
    if (!isUsdc(amountUsdc) || parseFloat(amountUsdc) <= 0) {
      setErr("Enter a valid positive USDC amount with at most 6 decimal places.");
      return;
    }
    if (vendorId === "__new__" && !customVendorName.trim()) {
      setErr("Select an existing vendor or enter a new vendor name.");
      return;
    }

    const isFiat = rail === "FIAT_PAYOUT";
    const trimmedPayout = payoutAddress.trim();

    if (!isFiat && rail !== "GATEWAY_X402") {
      const selectedVendor = vendors.find((v) => v.vendorId === vendorId);
      const effectiveAddr = trimmedPayout || selectedVendor?.address || "";
      if (!/^0x[a-fA-F0-9]{40}$/.test(effectiveAddr)) {
        setErr("Crypto settlement rails require a valid 42-character 0x vendor wallet address.");
        return;
      }
    }

    if (isFiat && (!fiatHolderName.trim() || !fiatAccountNumber.trim() || !fiatRoutingSwift.trim())) {
      setErr("Fiat payout requires beneficiary name, account/IBAN, and routing/SWIFT code.");
      return;
    }

    if (demoMode) {
      const demoVendor =
        vendorId === "__new__"
          ? `vendor_${customVendorName.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`
          : vendorId;
      addLiability({
        title: title.trim(),
        accountId,
        vendorId: demoVendor,
        category,
        amountUsdc,
        dueDate: new Date(dueDate).toISOString(),
        status: "SCHEDULED",
        payoutAddress: trimmedPayout || "",
        rail,
      });
      onSaved?.();
      onClose();
      return;
    }

    setSaving(true);
    try {
      const selectedVendor = vendors.find((v) => v.vendorId === vendorId);
      const res = await createOnboardingLiability({
        accountId,
        title: title.trim(),
        vendorId: vendorId === "__new__" ? "__new__" : vendorId,
        vendorName: vendorId === "__new__" ? customVendorName.trim() : selectedVendor?.name,
        category,
        amountUsdc: parseFloat(amountUsdc),
        dueDate: new Date(dueDate).toISOString(),
        frequencyCron: frequencyCron || null,
        preferredPaymentRail: rail,
        preferredSubMethod: isFiat ? subMethod : undefined,
        payoutAddress: !isFiat ? trimmedPayout || selectedVendor?.address : undefined,
        serviceUrl: rail === "GATEWAY_X402" ? serviceUrl.trim() : undefined,
        fiatDetails: isFiat
          ? {
              accountHolderName: fiatHolderName.trim(),
              ibanOrAccountNumber: fiatAccountNumber.trim(),
              routingOrSwift: fiatRoutingSwift.trim(),
              bankName: fiatBankName.trim() || undefined,
              bankCountry: fiatBankCountry.trim().toUpperCase() || "US",
              paymentSubMethod: subMethod,
            }
          : undefined,
        disbursalRules: {
          historicalAverageInvoiceUsdc: parseFloat(expectedBaselineUsdc) || parseFloat(amountUsdc),
          stealthPriceCreepTolerancePct: parseFloat(priceCreepTolerancePct) || 0,
          autoPayThresholdUsdc: parseFloat(autoPayCeilingUsdc) || parseFloat(amountUsdc),
          preFlightLeadTimeHours: parseInt(preFlightLeadHours, 10) || 48,
          earlyPayDiscountPct: parseFloat(earlyPayDiscountPct) || 0,
          requireThreeWayMatch,
          autoFreezeOnPayeeChange,
        },
      });

      if (!res.success) {
        setErr(res.message || res.error || "Failed to persist liability.");
        return;
      }

      await refreshData();
      onSaved?.();
      onClose();
    } catch (e: any) {
      setErr(e?.message || "Failed to save liability.");
    } finally {
      setSaving(false);
    }
  };

  const vendorOptions = [
    ...vendors.map((v) => ({ value: v.vendorId, label: v.name })),
    { value: "__new__", label: "+ Register New Vendor" },
  ];

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        backgroundColor: "rgba(0, 0, 0, 0.5)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 100,
        padding: 16,
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 680,
          backgroundColor: "var(--surface)",
          border: "1px solid var(--rule-strong)",
          borderRadius: "var(--r-panel)",
          boxShadow: "0 20px 40px rgba(0, 0, 0, 0.2)",
          maxHeight: "90vh",
          overflowY: "auto",
        }}
      >
        <header
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            padding: "16px 20px",
            borderBottom: "1px solid var(--rule)",
          }}
        >
          <div>
            <h3 style={{ margin: 0, font: "600 var(--fs-2) var(--font-figure)" }}>
              Attach Liability &amp; Automation Rules
            </h3>
            <span className="bz-faint" style={{ fontSize: "0.82rem" }}>
              Configure payment schedule, settlement rail, and invoice guardrails for this obligation
            </span>
          </div>
          <button
            type="button"
            className="bz-btn"
            data-v="quiet"
            onClick={onClose}
            style={{ padding: "4px 8px" }}
          >
            ✕
          </button>
        </header>

        <form onSubmit={handleSubmit} style={{ padding: 20, display: "grid", gap: 16 }}>
          {err && <Banner tone="danger" title="Validation Error">{err}</Banner>}

          <Field label="Bill Description / Title">
            {(id) => (
              <TextInput
                id={id}
                placeholder="e.g. Monthly Cloud Hosting, Contractor Retainer, Quarterly Tax"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            )}
          </Field>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <Field label="Paying Operating Account">
              {(id) => (
                <Select
                  id={id}
                  value={accountId}
                  onChange={setAccountId}
                  options={accounts.map((a) => ({
                    value: a.accountId,
                    label: `${a.name} (${a.role})`,
                  }))}
                />
              )}
            </Field>

            <Field label="Category">
              {(id) => (
                <Select
                  id={id}
                  value={category}
                  onChange={(v) => setCategory(v as T.LiabilityCategory)}
                  options={[
                    { value: "INFRASTRUCTURE", label: "Infrastructure & Hosting" },
                    { value: "SAAS", label: "Software & Subscriptions" },
                    { value: "CONTRACTOR", label: "Contractors & Professional Services" },
                    { value: "SUPPLIER", label: "Inventory / Suppliers" },
                    { value: "TAX", label: "Taxes & Regulatory" },
                    { value: "PAYROLL", label: "Payroll / Compensation" },
                    { value: "GENERAL_OPERATIONS", label: "General Operations" },
                  ]}
                />
              )}
            </Field>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12 }}>
            <Field
              label="Amount (USDC)"
              error={!amountValid ? "Invalid USDC amount" : undefined}
            >
              {(id, d) => (
                <UsdcInput
                  id={id}
                  describedBy={d}
                  value={amountUsdc}
                  onChange={(v, valid) => {
                    setAmountUsdc(v);
                    setAmountValid(valid ?? true);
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

            <Field label="Recurrence">
              {(id) => (
                <Select
                  id={id}
                  value={frequencyCron}
                  onChange={setFrequencyCron}
                  options={[
                    { value: "0 0 1 * *", label: "Monthly (1st)" },
                    { value: "0 0 15 * *", label: "Monthly (15th)" },
                    { value: "0 0 * * 1", label: "Weekly (Mon)" },
                    { value: "0 0 1 */3 *", label: "Quarterly" },
                    { value: "", label: "One-time Obligation" },
                  ]}
                />
              )}
            </Field>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <Field label="Vendor">
              {(id) => (
                <Select
                  id={id}
                  value={vendorId}
                  onChange={(v) => {
                    setVendorId(v);
                    const found = vendors.find((item) => item.vendorId === v);
                    if (found?.address) setPayoutAddress(found.address);
                  }}
                  options={vendorOptions}
                />
              )}
            </Field>

            {vendorId === "__new__" && (
              <Field label="New Vendor Name">
                {(id) => (
                  <TextInput
                    id={id}
                    placeholder="e.g. Acme Cloud Services"
                    value={customVendorName}
                    onChange={(e) => setCustomVendorName(e.target.value)}
                  />
                )}
              </Field>
            )}
          </div>

          <RailPicker
            rail={rail}
            sub={subMethod}
            onChange={(r, s) => {
              setRail(r);
              if (s) setSubMethod(s);
            }}
          />

          {rail === "FIAT_PAYOUT" ? (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Field label="Beneficiary Name">
                {(id) => (
                  <TextInput
                    id={id}
                    value={fiatHolderName}
                    onChange={(e) => setFiatHolderName(e.target.value)}
                    placeholder="Vendor Legal Name"
                  />
                )}
              </Field>
              <Field label="Bank Account / IBAN">
                {(id) => (
                  <TextInput
                    id={id}
                    value={fiatAccountNumber}
                    onChange={(e) => setFiatAccountNumber(e.target.value)}
                    placeholder="Account number or IBAN"
                  />
                )}
              </Field>
              <Field label="Routing (ABA) / SWIFT BIC">
                {(id) => (
                  <TextInput
                    id={id}
                    value={fiatRoutingSwift}
                    onChange={(e) => setFiatRoutingSwift(e.target.value)}
                    placeholder="e.g. 021000021"
                  />
                )}
              </Field>
              <Field label="Bank Name & Country">
                {(id) => (
                  <div style={{ display: "flex", gap: 8 }}>
                    <TextInput
                      id={id}
                      value={fiatBankName}
                      onChange={(e) => setFiatBankName(e.target.value)}
                      placeholder="Bank Name"
                    />
                    <TextInput
                      value={fiatBankCountry}
                      onChange={(e) => setFiatBankCountry(e.target.value)}
                      placeholder="US"
                      style={{ width: 64 }}
                    />
                  </div>
                )}
              </Field>
            </div>
          ) : rail === "GATEWAY_X402" ? (
            <Field label="x402 Payment Endpoint URL">
              {(id) => (
                <TextInput
                  id={id}
                  value={serviceUrl}
                  onChange={(e) => setServiceUrl(e.target.value)}
                  placeholder="https://vendor.example.com/x402/pay"
                />
              )}
            </Field>
          ) : (
            <Field label="Vendor Payout Wallet Address (0x...)">
              {(id) => (
                <TextInput
                  id={id}
                  value={payoutAddress}
                  onChange={(e) => setPayoutAddress(e.target.value)}
                  placeholder="0x..."
                  className="bz-hash"
                />
              )}
            </Field>
          )}

          {/* Per-Liability Automation Math */}
          <div
            style={{
              padding: 14,
              borderRadius: 6,
              border: "1px solid var(--rule)",
              backgroundColor: "var(--sunken)",
              display: "grid",
              gap: 12,
            }}
          >
            <strong style={{ fontSize: "0.88rem" }}>Liability &amp; Invoice Automation Math</strong>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Field label="Expected Baseline Invoice (USDC)">
                {(id, d) => (
                  <UsdcInput
                    id={id}
                    describedBy={d}
                    value={expectedBaselineUsdc}
                    onChange={setExpectedBaselineUsdc}
                  />
                )}
              </Field>
              <Field label="Max Price Creep Tolerance (%)">
                {(id) => (
                  <TextInput
                    id={id}
                    type="number"
                    min="0"
                    max="100"
                    step="0.5"
                    value={priceCreepTolerancePct}
                    onChange={(e) => setPriceCreepTolerancePct(e.target.value)}
                  />
                )}
              </Field>
              <Field label="Auto-Pay Approval Ceiling (USDC)">
                {(id, d) => (
                  <UsdcInput
                    id={id}
                    describedBy={d}
                    value={autoPayCeilingUsdc}
                    onChange={setAutoPayCeilingUsdc}
                  />
                )}
              </Field>
              <Field label="Pre-Flight Lead Window (hours)">
                {(id) => (
                  <TextInput
                    id={id}
                    type="number"
                    min="1"
                    max="336"
                    value={preFlightLeadHours}
                    onChange={(e) => setPreFlightLeadHours(e.target.value)}
                  />
                )}
              </Field>
              <Field label="Early-Pay Discount Target (%)">
                {(id) => (
                  <TextInput
                    id={id}
                    type="number"
                    min="0"
                    max="50"
                    step="0.25"
                    value={earlyPayDiscountPct}
                    onChange={(e) => setEarlyPayDiscountPct(e.target.value)}
                  />
                )}
              </Field>
            </div>
            <Switch
              checked={requireThreeWayMatch}
              onChange={setRequireThreeWayMatch}
              label="Require 3-way match (PO + Receipt + Invoice) before settlement"
            />
            <Switch
              checked={autoFreezeOnPayeeChange}
              onChange={setAutoFreezeOnPayeeChange}
              label="Auto-freeze payment if invoice bank/wallet details differ from verified vendor"
            />
          </div>

          <div
            style={{
              display: "flex",
              justifyContent: "flex-end",
              gap: 8,
              paddingTop: 12,
              borderTop: "1px solid var(--rule)",
            }}
          >
            <Button variant="quiet" type="button" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" loading={saving}>
              Save Liability
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
