import React, { useCallback, useEffect, useState } from "react";
import { Building2, PlusCircle, RefreshCw, ShieldCheck, ArrowRightLeft } from "lucide-react";
import {
  Panel,
  Button,
  Badge,
  Banner,
  Field,
  TextInput,
  Select,
  Switch,
  CopyChip,
  Skeleton,
  type Tone,
} from "../primitives";
import {
  getCompanyProfile,
  updateCompanyProfile,
  listTenants,
  createTenant,
  type CompanyTenantRecord,
  type CompanySettings,
} from "../api/settingsPhase6Api";
import { useAuth } from "../context/AuthContext";
import { useTreasury } from "../context/TreasuryContext";

const READ_ONLY_ROLES = new Set(["VIEWER", "AUDITOR", "AUDITOR_VIEWER"]);

const CURRENCY_OPTIONS = [
  { value: "USDC", label: "USDC — USD Coin (Arc Settlement)" },
  { value: "USD", label: "USD — United States Dollar" },
  { value: "EUR", label: "EUR — Euro" },
  { value: "GBP", label: "GBP — British Pound" },
  { value: "SGD", label: "SGD — Singapore Dollar" },
];

const COUNTRY_OPTIONS = [
  { value: "US", label: "United States (US)" },
  { value: "SG", label: "Singapore (SG)" },
  { value: "GB", label: "United Kingdom (GB)" },
  { value: "DE", label: "Germany (DE)" },
  { value: "CH", label: "Switzerland (CH)" },
  { value: "CA", label: "Canada (CA)" },
  { value: "AE", label: "United Arab Emirates (AE)" },
  { value: "GLOBAL", label: "Global / Multi-Jurisdiction" },
];

function slugifyName(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export function CompanySettingsView() {
  const { role, permissions, demoMode, tenant, switchTenant, refreshMe } = useAuth();
  const { company, setCompany, refreshData } = useTreasury();

  const upperRole = (role || "").trim().toUpperCase();
  const isReadOnlyRole = !demoMode && (!upperRole || READ_ONLY_ROLES.has(upperRole));
  const canCreateTenant = !isReadOnlyRole;
  const canMutateCompany =
    demoMode ||
    upperRole === "OWNER" ||
    upperRole === "CFO" ||
    upperRole === "MASTER_ADMIN" ||
    permissions.includes("TENANT_MANAGE") ||
    permissions.includes("*");

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: Tone; title: string; detail: string } | null>(
    null
  );

  const [activeRecord, setActiveRecord] = useState<CompanyTenantRecord | null>(null);
  const [existingSettings, setExistingSettings] = useState<CompanySettings>({});

  // Editable Company Profile fields
  const [name, setName] = useState("");
  const [legalName, setLegalName] = useState("");
  const [country, setCountry] = useState("US");
  const [taxId, setTaxId] = useState("");
  const [billingEmail, setBillingEmail] = useState("");
  const [primaryContact, setPrimaryContact] = useState("");
  const [baseCurrency, setBaseCurrency] = useState("USDC");
  const [requireMfa, setRequireMfa] = useState(false);

  // Tenants list & Create Tenant form
  const [tenantsList, setTenantsList] = useState<CompanyTenantRecord[]>([]);
  const [newName, setNewName] = useState("");
  const [newLegalName, setNewLegalName] = useState("");
  const [newSlug, setNewSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [newCountry, setNewCountry] = useState("US");
  const [switchAfterCreate, setSwitchAfterCreate] = useState(true);
  const [creatingTenant, setCreatingTenant] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [createdTenantPrompt, setCreatedTenantPrompt] = useState<CompanyTenantRecord | null>(null);

  const applyCompanyRecord = useCallback((rec: CompanyTenantRecord) => {
    setActiveRecord(rec);
    const s = rec.settings || {};
    setExistingSettings(s);
    setName(rec.name || "");
    setLegalName(rec.legal_name || rec.name || "");
    setCountry(rec.country || "US");
    setTaxId(s.taxId || "");
    setBillingEmail(s.billingEmail || "");
    setPrimaryContact(s.primaryContact || "");
    setBaseCurrency(s.baseCurrency || "USDC");
    setRequireMfa(Boolean(s.requireMfa));
  }, []);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);

    const [companyRes, tenantsRes] = await Promise.all([getCompanyProfile(), listTenants()]);
    if (companyRes.success && companyRes.data) {
      applyCompanyRecord(companyRes.data);
    } else {
      setError(companyRes.error || "Unable to load organization profile.");
    }

    if (tenantsRes.success && Array.isArray(tenantsRes.data)) {
      setTenantsList(tenantsRes.data);
    }

    setLoading(false);
  }, [demoMode, tenant?.companyId, company, applyCompanyRecord]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleSaveCompany(e: React.FormEvent) {
    e.preventDefault();
    if (!canMutateCompany) return;
    setFeedback(null);
    setError(null);

    if (!name.trim()) {
      setError("Organization display name is required.");
      return;
    }

    const mergedSettings: CompanySettings = {
      ...existingSettings,
      baseCurrency,
      taxId: taxId.trim(),
      billingEmail: billingEmail.trim(),
      primaryContact: primaryContact.trim(),
      requireMfa,
    };

    if (demoMode) {
      setCompany({
        ...company,
        name: name.trim(),
        legalName: legalName.trim() || name.trim(),
        jurisdiction: country.trim(),
        taxId: taxId.trim(),
        reportingCurrency: baseCurrency,
      });
      setFeedback({
        tone: "auto",
        title: "Company Profile Updated (Demo)",
        detail: `Saved settings for ${name.trim()}.`,
      });
      return;
    }

    setSaving(true);
    try {
      const res = await updateCompanyProfile({
        name: name.trim(),
        legal_name: legalName.trim() || name.trim(),
        country: country.trim(),
        settings: mergedSettings,
      });

      if (!res.success) {
        setError(res.error || "Failed to update organization settings.");
        return;
      }

      if (res.data) {
        applyCompanyRecord(res.data);
      }

      setCompany({
        ...company,
        name: name.trim(),
        legalName: legalName.trim() || name.trim(),
        jurisdiction: country.trim(),
        taxId: taxId.trim(),
        reportingCurrency: baseCurrency,
      });

      await Promise.allSettled([refreshMe(), refreshData()]);

      setFeedback({
        tone: "auto",
        title: "Company Profile Saved",
        detail: `Organization settings for ${name.trim()} have been persisted.`,
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleSwitchToTenant(targetId: string) {
    setSwitchingId(targetId);
    setError(null);
    setFeedback(null);
    try {
      const res = await switchTenant(targetId);
      if (!res.success) {
        setError(res.error || "Failed to switch active company.");
        return;
      }
      await refreshData();
      setCreatedTenantPrompt(null);
      await loadData();
      setFeedback({
        tone: "auto",
        title: "Active Workspace Switched",
        detail: `Switched active organization context to ${targetId}.`,
      });
    } finally {
      setSwitchingId(null);
    }
  }

  async function handleCreateTenant(e: React.FormEvent) {
    e.preventDefault();
    if (!canCreateTenant) return;
    setError(null);
    setFeedback(null);
    setCreatedTenantPrompt(null);

    if (!newName.trim()) {
      setError("New company name is required.");
      return;
    }

    const effectiveSlug = (newSlug.trim() || slugifyName(newName) || "corp").toLowerCase();

    if (demoMode) {
      const demoNew: CompanyTenantRecord = {
        tenant_id: `org_demo_${Date.now()}`,
        slug: effectiveSlug,
        name: newName.trim(),
        legal_name: newLegalName.trim() || newName.trim(),
        country: newCountry,
        status: "ACTIVE",
        settings: { baseCurrency: "USDC", requireMfa: false, defaultReserveRatio: 1.2 },
      };
      setTenantsList((prev) => [...prev, demoNew]);
      setNewName("");
      setNewLegalName("");
      setNewSlug("");
      setSlugTouched(false);
      setFeedback({
        tone: "auto",
        title: "Organization Created (Demo)",
        detail: `${demoNew.name} (${demoNew.tenant_id}) provisioned in demo state.`,
      });
      return;
    }

    setCreatingTenant(true);
    try {
      const res = await createTenant({
        name: newName.trim(),
        legalName: newLegalName.trim() || newName.trim(),
        slug: effectiveSlug,
        country: newCountry,
        settings: {
          baseCurrency: "USDC",
          requireMfa: false,
          defaultReserveRatio: 1.2,
        },
      });

      if (!res.success || !res.data) {
        setError(res.error || "Failed to create new organization.");
        return;
      }

      const created = res.data;
      setTenantsList((prev) => [...prev, created]);
      setNewName("");
      setNewLegalName("");
      setNewSlug("");
      setSlugTouched(false);

      if (switchAfterCreate) {
        const sw = await switchTenant(created.tenant_id);
        if (sw.success) {
          await refreshData();
          await loadData();
          setFeedback({
            tone: "auto",
            title: "Company Created & Activated",
            detail: `${created.name} is now your active treasury workspace.`,
          });
          return;
        }
      }

      setCreatedTenantPrompt(created);
      setFeedback({
        tone: "info",
        title: "New Organization Provisioned",
        detail: `Created ${created.name} (${created.tenant_id}). You can switch into it below.`,
      });
    } finally {
      setCreatingTenant(false);
    }
  }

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
            Company Profile & Entity Settings
          </h1>
          <p className="bz-faint" style={{ margin: "4px 0 0", fontSize: "var(--fs-0)" }}>
            Configure corporate entity metadata, reporting currency, security mandates, and multi-entity workspaces.
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {activeRecord && (
            <Badge tone={activeRecord.status === "ACTIVE" ? "auto" : "gate"}>
              {activeRecord.status}
            </Badge>
          )}
          <Button variant="secondary" type="button" onClick={loadData} loading={loading}>
            <RefreshCw size={14} />
            <span>Refresh</span>
          </Button>
        </div>
      </div>

      {!canMutateCompany && (
        <Banner tone="gate" title="Read-Only Access">
          Your current role (<strong>{upperRole || "VIEWER"}</strong>) can view organization metadata, but only
          <strong> OWNER</strong> or <strong>CFO</strong> roles can modify company profile settings.
        </Banner>
      )}

      {error && (
        <Banner tone="danger" title="Company Settings Error">
          {error}
        </Banner>
      )}

      {feedback && (
        <Banner tone={feedback.tone} title={feedback.title}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <span>{feedback.detail}</span>
            {createdTenantPrompt && (
              <Button
                variant="primary"
                type="button"
                loading={switchingId === createdTenantPrompt.tenant_id}
                onClick={() => handleSwitchToTenant(createdTenantPrompt.tenant_id)}
              >
                <ArrowRightLeft size={14} />
                <span>Switch to {createdTenantPrompt.name}</span>
              </Button>
            )}
          </div>
        </Banner>
      )}

      {loading ? (
        <Panel title="Loading Organization Profile">
          <div style={{ display: "grid", gap: 12 }}>
            <Skeleton h={24} w="45%" />
            <Skeleton h={40} />
            <Skeleton h={40} />
            <Skeleton h={40} />
          </div>
        </Panel>
      ) : (
        <div className="bz-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))", alignItems: "start" }}>
          {/* Edit Active Company Profile */}
          <Panel
            title={
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                <Building2 size={17} />
                <span>Active Organization Profile</span>
              </span>
            }
            actions={
              activeRecord ? <CopyChip value={activeRecord.tenant_id} label="tenant ID" /> : undefined
            }
          >
            <form onSubmit={handleSaveCompany} style={{ display: "grid", gap: 14 }}>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <Field label="Display Name" hint="Shown in workspace header & sidebar">
                  {(id, d) => (
                    <TextInput
                      id={id}
                      aria-describedby={d}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      disabled={!canMutateCompany || saving}
                      placeholder="Acme Labs Inc."
                      required
                    />
                  )}
                </Field>

                <Field label="Registered Legal Name" hint="Used on wires, KYB & audit trails">
                  {(id, d) => (
                    <TextInput
                      id={id}
                      aria-describedby={d}
                      value={legalName}
                      onChange={(e) => setLegalName(e.target.value)}
                      disabled={!canMutateCompany || saving}
                      placeholder="Acme Labs Incorporated"
                    />
                  )}
                </Field>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <Field label="Jurisdiction / Country">
                  {(id) => (
                    <Select
                      id={id}
                      value={country}
                      onChange={setCountry}
                      disabled={!canMutateCompany || saving}
                      options={
                        COUNTRY_OPTIONS.some((o) => o.value === country)
                          ? COUNTRY_OPTIONS
                          : [{ value: country, label: country }, ...COUNTRY_OPTIONS]
                      }
                    />
                  )}
                </Field>

                <Field label="Tax ID / EIN / VAT">
                  {(id) => (
                    <TextInput
                      id={id}
                      value={taxId}
                      onChange={(e) => setTaxId(e.target.value)}
                      disabled={!canMutateCompany || saving}
                      placeholder="e.g. 94-3829104"
                    />
                  )}
                </Field>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <Field label="Billing & Treasury Email">
                  {(id) => (
                    <TextInput
                      id={id}
                      type="email"
                      value={billingEmail}
                      onChange={(e) => setBillingEmail(e.target.value)}
                      disabled={!canMutateCompany || saving}
                      placeholder="treasury@company.com"
                    />
                  )}
                </Field>

                <Field label="Primary Corporate Contact">
                  {(id) => (
                    <TextInput
                      id={id}
                      value={primaryContact}
                      onChange={(e) => setPrimaryContact(e.target.value)}
                      disabled={!canMutateCompany || saving}
                      placeholder="e.g. Amara Okafor, CFO"
                    />
                  )}
                </Field>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, alignItems: "end" }}>
                <Field label="Base Reporting Currency">
                  {(id) => (
                    <Select
                      id={id}
                      value={baseCurrency}
                      onChange={setBaseCurrency}
                      disabled={!canMutateCompany || saving}
                      options={
                        CURRENCY_OPTIONS.some((o) => o.value === baseCurrency)
                          ? CURRENCY_OPTIONS
                          : [{ value: baseCurrency, label: baseCurrency }, ...CURRENCY_OPTIONS]
                      }
                    />
                  )}
                </Field>

                <div
                  style={{
                    padding: "10px 12px",
                    borderRadius: "var(--r-ctl)",
                    border: "1px solid var(--rule)",
                    backgroundColor: "var(--sunken)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <Switch
                    checked={requireMfa}
                    onChange={setRequireMfa}
                    disabled={!canMutateCompany || saving}
                    label="Require MFA for all members"
                  />
                  <ShieldCheck size={16} style={{ color: requireMfa ? "var(--auto)" : "var(--ink-3)", flexShrink: 0 }} />
                </div>
              </div>

              {activeRecord && (
                <dl
                  className="bz-kv"
                  style={{
                    padding: "10px 12px",
                    borderRadius: "var(--r-ctl)",
                    backgroundColor: "var(--paper)",
                    border: "1px solid var(--rule)",
                    fontSize: "var(--fs-0)",
                  }}
                >
                  <dt>Workspace Slug</dt>
                  <dd className="bz-hash">{activeRecord.slug || "—"}</dd>
                  <dt>Default Reserve Ratio</dt>
                  <dd>{existingSettings.defaultReserveRatio ?? 1.2}x</dd>
                </dl>
              )}

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, paddingTop: 4 }}>
                <Button variant="primary" type="submit" disabled={!canMutateCompany} loading={saving}>
                  Save Company Settings
                </Button>
              </div>
            </form>
          </Panel>

          {/* Create New Company / Tenant & Workspace Directory */}
          <div style={{ display: "grid", gap: 20 }}>
            <Panel
              title={
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <PlusCircle size={17} />
                  <span>Create New Company / Tenant</span>
                </span>
              }
            >
              <form onSubmit={handleCreateTenant} style={{ display: "grid", gap: 14 }}>
                <p className="bz-faint" style={{ margin: 0, fontSize: "var(--fs-0)" }}>
                  Provision an isolated multi-tenant treasury workspace with you as the initial <strong>OWNER</strong>.
                </p>

                <Field label="Company Name">
                  {(id) => (
                    <TextInput
                      id={id}
                      value={newName}
                      onChange={(e) => {
                        const v = e.target.value;
                        setNewName(v);
                        if (!slugTouched) {
                          setNewSlug(slugifyName(v));
                        }
                      }}
                      placeholder="e.g. Acme Europe GmbH"
                      required
                      disabled={!canCreateTenant || creatingTenant}
                    />
                  )}
                </Field>

                <Field label="Legal Entity Name">
                  {(id) => (
                    <TextInput
                      id={id}
                      value={newLegalName}
                      onChange={(e) => setNewLegalName(e.target.value)}
                      placeholder="e.g. Acme Europe Robotics GmbH"
                      disabled={!canCreateTenant || creatingTenant}
                    />
                  )}
                </Field>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                  <Field label="Workspace Slug" hint="URL-safe identifier">
                    {(id, d) => (
                      <TextInput
                        id={id}
                        aria-describedby={d}
                        value={newSlug}
                        onChange={(e) => {
                          setSlugTouched(true);
                          setNewSlug(e.target.value);
                        }}
                        placeholder="acme-europe"
                        disabled={!canCreateTenant || creatingTenant}
                      />
                    )}
                  </Field>

                  <Field label="Country / Domicile">
                    {(id) => (
                      <Select
                        id={id}
                        value={newCountry}
                        onChange={setNewCountry}
                        disabled={!canCreateTenant || creatingTenant}
                        options={COUNTRY_OPTIONS}
                      />
                    )}
                  </Field>
                </div>

                <Switch
                  checked={switchAfterCreate}
                  onChange={setSwitchAfterCreate}
                  disabled={!canCreateTenant || creatingTenant}
                  label="Switch into new company immediately after creation"
                />

                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <Button
                    variant="primary"
                    type="submit"
                    loading={creatingTenant}
                    disabled={!canCreateTenant}
                    title={
                      !canCreateTenant
                        ? `Role ${upperRole || "VIEWER"} cannot create company workspaces.`
                        : undefined
                    }
                  >
                    Create Company Workspace
                  </Button>
                </div>
              </form>
            </Panel>

            {tenantsList.length > 0 && (
              <Panel
                title="Your Organizations"
                actions={<Badge tone="neutral">{tenantsList.length} Workspaces</Badge>}
              >
                <div style={{ display: "grid", gap: 10 }}>
                  {tenantsList.map((t) => {
                    const isActive =
                      t.tenant_id === activeRecord?.tenant_id ||
                      t.tenant_id === tenant?.companyId;
                    return (
                      <div
                        key={t.tenant_id}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 12,
                          padding: "10px 12px",
                          borderRadius: "var(--r-ctl)",
                          border: `1px solid ${isActive ? "var(--ink-2)" : "var(--rule)"}`,
                          backgroundColor: isActive ? "var(--sunken)" : "var(--surface)",
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <strong style={{ color: "var(--ink)", fontSize: "var(--fs-1)" }}>{t.name}</strong>
                            {isActive && <Badge tone="auto">Active</Badge>}
                            {t.role && <Badge tone="info" hollow>{t.role}</Badge>}
                          </div>
                          <div className="bz-faint bz-hash" style={{ fontSize: "0.78rem", marginTop: 2 }}>
                            {t.tenant_id} · {t.country || "US"}
                          </div>
                        </div>
                        {!isActive && (
                          <Button
                            variant="secondary"
                            type="button"
                            loading={switchingId === t.tenant_id}
                            onClick={() => handleSwitchToTenant(t.tenant_id)}
                          >
                            Switch
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </Panel>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
