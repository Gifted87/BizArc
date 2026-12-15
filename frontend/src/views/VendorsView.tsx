import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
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
import { RailBadge } from "../domain";
import { createVendor, getVendors } from "../api/payablesPhase2Api";
import type * as T from "../types";

interface NormalizedVendor {
  vendorId: string;
  name: string;
  verifiedPayoutAddress?: string;
  changeLock: boolean;
  verifiedByAdmin?: string;
  lastVerifiedAt?: string;
  taxId?: string;
  authorizedCategory: string;
  preferredRail: T.PaymentRail;
  paymentEndpointUrl?: string;
}

const VALID_RAILS: T.PaymentRail[] = [
  "DISBURSAL_VAULT",
  "MODULAR_SESSION_KEY",
  "ERC3009_AUTHORIZATION",
  "GATEWAY_X402",
  "FIAT_PAYOUT",
];

function normalizeVendor(raw: any): NormalizedVendor {
  const rawRail = String(raw?.preferredRail || raw?.payoutRail || "DISBURSAL_VAULT").toUpperCase();
  const preferredRail: T.PaymentRail = VALID_RAILS.includes(rawRail as T.PaymentRail)
    ? (rawRail as T.PaymentRail)
    : "DISBURSAL_VAULT";

  return {
    vendorId: String(raw?.vendorId || raw?.vendor_id || raw?.id || ""),
    name: String(raw?.name || raw?.vendorName || raw?.vendor_name || "Unnamed Vendor"),
    verifiedPayoutAddress:
      raw?.verifiedPayoutAddress || raw?.verified_payout_address || raw?.payoutAddress || undefined,
    changeLock: raw?.changeLock !== undefined ? Boolean(raw.changeLock) : Boolean(raw?.change_lock ?? true),
    verifiedByAdmin: raw?.verifiedByAdmin || raw?.verified_by_admin || undefined,
    lastVerifiedAt: raw?.lastVerifiedAt || raw?.last_verified_at || undefined,
    taxId: raw?.taxId || raw?.tax_id || undefined,
    authorizedCategory: String(raw?.authorizedCategory || raw?.authorized_category || "GENERAL_OPEX"),
    preferredRail,
    paymentEndpointUrl: raw?.paymentEndpointUrl || raw?.payment_endpoint_url || undefined,
  };
}

export function VendorsView() {
  const navigate = useNavigate();

  const [vendors, setVendors] = useState<NormalizedVendor[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState<string>("");
  const [categoryFilter, setCategoryFilter] = useState<string>("ALL");
  const [lockFilter, setLockFilter] = useState<"ALL" | "LOCKED" | "UNLOCKED">("ALL");

  // Add Vendor Modal state
  const [showAddVendor, setShowAddVendor] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [newVendorId, setNewVendorId] = useState<string>("");
  const [newVendorName, setNewVendorName] = useState<string>("");
  const [newVendorCategory, setNewVendorCategory] = useState<string>("INFRASTRUCTURE");
  const [newVendorAddress, setNewVendorAddress] = useState<string>("");
  const [newVendorRail, setNewVendorRail] = useState<T.PaymentRail>("DISBURSAL_VAULT");
  const [newVendorEndpoint, setNewVendorEndpoint] = useState<string>("");
  const [newVendorTaxId, setNewVendorTaxId] = useState<string>("");

  const loadVendors = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const res = await getVendors();
      if (res.success) {
        const rawList = res.data?.vendors ?? res.vendors ?? (Array.isArray(res.data) ? res.data : []);
        setVendors(Array.isArray(rawList) ? rawList.map(normalizeVendor) : []);
      } else {
        setVendors([]);
        setError(res.error || "Failed to load vendors.");
      }
    } catch (err: any) {
      setVendors([]);
      setError(err?.message || "Network error loading vendor registry.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadVendors();
  }, [loadVendors]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    vendors.forEach((v) => {
      if (v.authorizedCategory) set.add(v.authorizedCategory);
    });
    return Array.from(set).sort();
  }, [vendors]);

  const filteredVendors = useMemo(() => {
    const q = search.trim().toLowerCase();
    return vendors.filter((v) => {
      if (categoryFilter !== "ALL" && v.authorizedCategory !== categoryFilter) return false;
      if (lockFilter === "LOCKED" && !v.changeLock) return false;
      if (lockFilter === "UNLOCKED" && v.changeLock) return false;
      if (q) {
        const hay = `${v.name} ${v.vendorId} ${v.authorizedCategory} ${v.verifiedPayoutAddress || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [vendors, search, categoryFilter, lockFilter]);

  const handleAddVendor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newVendorName.trim()) return;

    setSubmitting(true);
    setModalError(null);

    const trimmedVendorId = newVendorId.trim();
    const trimmedAddress = newVendorAddress.trim();
    const trimmedEndpoint = newVendorEndpoint.trim();
    const trimmedTaxId = newVendorTaxId.trim();

    const payload: {
      vendorId?: string;
      name: string;
      verifiedPayoutAddress?: string;
      payoutRail: T.PaymentRail;
      authorizedCategory: string;
      paymentEndpointUrl?: string;
      taxId?: string;
    } = {
      name: newVendorName.trim(),
      payoutRail: newVendorRail,
      authorizedCategory: newVendorCategory,
      ...(trimmedVendorId ? { vendorId: trimmedVendorId } : {}),
      ...(trimmedAddress ? { verifiedPayoutAddress: trimmedAddress } : {}),
      ...(trimmedEndpoint ? { paymentEndpointUrl: trimmedEndpoint } : {}),
      ...(trimmedTaxId ? { taxId: trimmedTaxId } : {}),
    };

    try {
      const res = await createVendor(payload);
      if (!res.success) {
        setModalError(res.error || "Failed to register vendor.");
        return;
      }
      const createdVendorId: string | undefined =
        res.data?.vendor?.vendorId ??
        res.data?.vendorId ??
        res.data?.vendor_id ??
        (res as any).vendor?.vendorId ??
        (res as any).vendorId ??
        (res as any).vendor_id ??
        (trimmedVendorId || undefined);
      const rawCreated = res.data?.vendor ?? res.data ?? (res as any).vendor;
      if (rawCreated && typeof rawCreated === "object" && createdVendorId) {
        const normalized = normalizeVendor({ ...rawCreated, vendorId: createdVendorId });
        setVendors((prev) => [
          normalized,
          ...prev.filter((v) => v.vendorId !== normalized.vendorId),
        ]);
      }
      setBannerMsg(
        createdVendorId
          ? `Vendor '${payload.name}' (${createdVendorId}) registered in the Verified Vendor Master.`
          : `Vendor '${payload.name}' registered in the Verified Vendor Master.`
      );
      setNewVendorId("");
      setNewVendorName("");
      setNewVendorAddress("");
      setNewVendorEndpoint("");
      setNewVendorTaxId("");
      setShowAddVendor(false);
      await loadVendors();
    } catch (err: any) {
      setModalError(err?.message || "Network error creating vendor.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ display: "grid", gap: 24 }}>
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
          <h1 style={{ fontSize: "var(--fs-3)", fontWeight: 700, margin: 0, color: "var(--ink)" }}>
            Vendor Master Registry & Verified Beneficiary Banking
          </h1>
          <p className="bz-muted" style={{ margin: "4px 0 0", fontSize: "0.9rem" }}>
            Maintain verified payout addresses, banking credentials, and Rule-3 payee substitution locks.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Button variant="secondary" loading={loading} onClick={loadVendors}>
            Refresh
          </Button>
          <Button variant="primary" onClick={() => setShowAddVendor(true)}>
            + Add Verified Vendor
          </Button>
        </div>
      </div>

      {bannerMsg && (
        <Banner tone="auto">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", gap: 12 }}>
            <span>{bannerMsg}</span>
            <Button variant="quiet" onClick={() => setBannerMsg(null)} style={{ padding: "2px 8px" }}>
              Dismiss
            </Button>
          </div>
        </Banner>
      )}

      {error && (
        <Banner tone="danger" title="Failed to Load Vendors">
          {error}
        </Banner>
      )}

      <Panel
        title="Verified Vendors Master"
        actions={<Badge tone="neutral">{filteredVendors.length} of {vendors.length} Vendors</Badge>}
      >
        <div style={{ display: "grid", gap: 16 }}>
          {/* Filter Bar */}
          <div
            style={{
              display: "grid",
              gap: 12,
              gridTemplateColumns: "minmax(220px, 1fr) minmax(160px, 210px) minmax(160px, 210px)",
            }}
          >
            <Field label="Search vendors">
              {(id) => (
                <TextInput
                  id={id}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Name, vendor ID, or 0x address..."
                />
              )}
            </Field>
            <Field label="Category">
              {(id) => (
                <Select
                  id={id}
                  value={categoryFilter}
                  onChange={setCategoryFilter}
                  options={[
                    { value: "ALL", label: "All Categories" },
                    ...categories.map((c) => ({ value: c, label: c })),
                  ]}
                />
              )}
            </Field>
            <Field label="Rule-3 Lock Status">
              {(id) => (
                <Select
                  id={id}
                  value={lockFilter}
                  onChange={(v) => setLockFilter(v as "ALL" | "LOCKED" | "UNLOCKED")}
                  options={[
                    { value: "ALL", label: "All Lock States" },
                    { value: "LOCKED", label: "Locked (Rule 3)" },
                    { value: "UNLOCKED", label: "Unlocked" },
                  ]}
                />
              )}
            </Field>
          </div>

          {/* Vendor Table */}
          {loading ? (
            <div style={{ display: "grid", gap: 10 }}>
              <Skeleton h={48} />
              <Skeleton h={48} />
              <Skeleton h={48} />
            </div>
          ) : filteredVendors.length === 0 ? (
            <EmptyState
              title="No vendors match your filters"
              action={
                <Button variant="primary" onClick={() => setShowAddVendor(true)}>
                  + Add Verified Vendor
                </Button>
              }
            >
              {vendors.length === 0
                ? "Add your first verified vendor to enable policy-checked disbursements."
                : "Try clearing the search query or filter dropdowns."}
            </EmptyState>
          ) : (
            <div className="bz-tablewrap">
              <table className="bz-table">
                <thead>
                  <tr>
                    <th>Vendor Entity</th>
                    <th>Category</th>
                    <th>Preferred Rail</th>
                    <th>Verified Payout Address</th>
                    <th>Rule-3 Lock</th>
                    <th className="r">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredVendors.map((v, idx) => (
                    <tr
                      key={v.vendorId || `vendor-${idx}`}
                      onClick={() => navigate(`/vendors/${encodeURIComponent(v.vendorId)}`)}
                      style={{ cursor: "pointer" }}
                    >
                      <td>
                        <div style={{ fontWeight: 600, color: "var(--ink)" }}>{v.name}</div>
                        <div className="bz-faint bz-hash" style={{ fontSize: "0.78rem" }}>
                          {v.vendorId}
                        </div>
                      </td>
                      <td>
                        <Badge tone="neutral">{v.authorizedCategory}</Badge>
                      </td>
                      <td>
                        <RailBadge rail={v.preferredRail} />
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        {v.verifiedPayoutAddress ? (
                          <CopyChip value={v.verifiedPayoutAddress} label="payout address" />
                        ) : (
                          <Badge tone="info" hollow>
                            Linked Bank / Fiat
                          </Badge>
                        )}
                      </td>
                      <td>
                        <Badge tone={v.changeLock ? "auto" : "danger"}>
                          {v.changeLock ? "Change-Locked" : "Unlocked"}
                        </Badge>
                      </td>
                      <td className="r" onClick={(e) => e.stopPropagation()}>
                        <div style={{ display: "inline-flex", gap: 6, justifyContent: "flex-end" }}>
                          <Button
                            variant="secondary"
                            style={{ padding: "4px 10px", fontSize: "0.8rem" }}
                            onClick={() =>
                              navigate(`/payables/pay?vendorId=${encodeURIComponent(v.vendorId)}`)
                            }
                          >
                            Pay Vendor
                          </Button>
                          <Button
                            variant="quiet"
                            style={{ padding: "4px 10px", fontSize: "0.8rem" }}
                            onClick={() => navigate(`/vendors/${encodeURIComponent(v.vendorId)}`)}
                          >
                            Details →
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Panel>

      {/* Add Vendor Modal */}
      {showAddVendor && (
        <div
          className="bz-modal-backdrop"
          onClick={() => !submitting && setShowAddVendor(false)}
        >
          <div
            className="bz-modal"
            style={{ padding: 24 }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ margin: "0 0 16px", fontSize: "var(--fs-2)", color: "var(--ink)" }}>
              Register Verified Vendor
            </h3>

            {modalError && (
              <div style={{ marginBottom: 14 }}>
                <Banner tone="danger">{modalError}</Banner>
              </div>
            )}

            <form onSubmit={handleAddVendor} style={{ display: "grid", gap: 14 }}>
              <Field label="Vendor Legal Name">
                {(id) => (
                  <TextInput
                    id={id}
                    value={newVendorName}
                    onChange={(e) => setNewVendorName(e.target.value)}
                    placeholder="e.g. Datadog Inc."
                    required
                  />
                )}
              </Field>

              <Field
                label="Vendor ID (Optional)"
                hint="Leave blank to let the backend auto-generate a unique vendor ID."
              >
                {(id, describedBy) => (
                  <TextInput
                    id={id}
                    aria-describedby={describedBy}
                    className="bz-hash"
                    value={newVendorId}
                    onChange={(e) => setNewVendorId(e.target.value)}
                    placeholder="Auto-generated if left blank"
                  />
                )}
              </Field>

              <div style={{ display: "grid", gap: 14, gridTemplateColumns: "1fr 1fr" }}>
                <Field label="Authorized Category">
                  {(id) => (
                    <Select
                      id={id}
                      value={newVendorCategory}
                      onChange={setNewVendorCategory}
                      options={[
                        { value: "INFRASTRUCTURE", label: "Cloud & Infrastructure" },
                        { value: "SAAS", label: "Software & Subscriptions" },
                        { value: "PAYROLL", label: "Payroll & Compensation" },
                        { value: "LEGAL", label: "Legal & Regulatory" },
                        { value: "MARKETING", label: "Marketing & Growth" },
                        { value: "GENERAL_OPEX", label: "General Operating Expenses" },
                      ]}
                    />
                  )}
                </Field>

                <Field label="Tax ID / EIN (Optional)">
                  {(id) => (
                    <TextInput
                      id={id}
                      value={newVendorTaxId}
                      onChange={(e) => setNewVendorTaxId(e.target.value)}
                      placeholder="e.g. 82-1234567"
                    />
                  )}
                </Field>
              </div>

              <Field label="Preferred Settlement Rail">
                {(id) => (
                  <Select
                    id={id}
                    value={newVendorRail}
                    onChange={(v) => setNewVendorRail(v as T.PaymentRail)}
                    options={[
                      { value: "DISBURSAL_VAULT", label: "Rail 1: DisbursalVault (Arc L1)" },
                      { value: "MODULAR_SESSION_KEY", label: "Rail 2: Modular Session Key (ERC-7579)" },
                      { value: "ERC3009_AUTHORIZATION", label: "Rail 3: ERC-3009 Gasless Authorization" },
                      { value: "GATEWAY_X402", label: "Rail 4: Gateway x402 (HTTP 402)" },
                      { value: "FIAT_PAYOUT", label: "Rail 5: Circle Fiat Payout (Wire/ACH/SEPA/SWIFT/Card)" },
                    ]}
                  />
                )}
              </Field>

              <Field
                label={
                  newVendorRail === "FIAT_PAYOUT"
                    ? "Verified On-Chain Payout Address (Optional for Fiat Payout)"
                    : "Verified On-Chain Payout Address (Optional if Fiat)"
                }
                hint={
                  newVendorRail === "FIAT_PAYOUT"
                    ? "Not required for Circle Fiat Payout vendors — link bank or card beneficiaries after registration."
                    : undefined
                }
              >
                {(id, describedBy) => (
                  <TextInput
                    id={id}
                    aria-describedby={describedBy}
                    className="bz-hash"
                    value={newVendorAddress}
                    onChange={(e) => setNewVendorAddress(e.target.value)}
                    placeholder={
                      newVendorRail === "FIAT_PAYOUT"
                        ? "Optional — leave blank for bank/card payouts"
                        : "0x..."
                    }
                  />
                )}
              </Field>

              {newVendorRail === "GATEWAY_X402" && (
                <Field label="x402 Payment Endpoint URL">
                  {(id) => (
                    <TextInput
                      id={id}
                      type="url"
                      value={newVendorEndpoint}
                      onChange={(e) => setNewVendorEndpoint(e.target.value)}
                      placeholder="https://api.vendor.com/x402"
                    />
                  )}
                </Field>
              )}

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 8 }}>
                <Button
                  type="button"
                  variant="quiet"
                  disabled={submitting}
                  onClick={() => setShowAddVendor(false)}
                >
                  Cancel
                </Button>
                <Button variant="primary" type="submit" loading={submitting}>
                  Save to Registry
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
