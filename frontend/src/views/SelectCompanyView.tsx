import React, { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Sun, Moon, Building2, Plus, ArrowRight, CheckCircle2 } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useTheme } from "../context/ThemeContext";
import { apiRequest } from "../api/httpClient";
import { Button, Field, TextInput, Banner, Badge } from "../primitives";

interface TenantItem {
  id?: string;
  companyId?: string;
  tenant_id?: string;
  company_id?: string;
  name?: string;
  companyName?: string;
  company_name?: string;
  role?: string;
  jurisdiction?: string;
  network?: string;
  activationStatus?: string;
}

export function SelectCompanyView() {
  const { tenants: authTenants, tenant: activeTenant, switchTenant, refreshMe } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();

  const [tenants, setTenants] = useState<TenantItem[]>((authTenants as TenantItem[]) || []);
  const [loadingList, setLoadingList] = useState(true);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  const [newName, setNewName] = useState("");
  const [newJurisdiction, setNewJurisdiction] = useState("Delaware, US");
  const [newTaxId, setNewTaxId] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoadingList(true);
      try {
        const res = await apiRequest<any>("/api/tenants");
        const list: TenantItem[] = Array.isArray(res)
          ? res
          : res?.available_tenants ||
            res?.availableTenants ||
            res?.tenants ||
            (Array.isArray(res?.data)
              ? res.data
              : res?.data?.available_tenants || res?.data?.tenants) ||
            [];
        if (!cancelled && res?.success !== false && list.length > 0) {
          setTenants(list);
        } else if (!cancelled && authTenants?.length) {
          setTenants(authTenants as TenantItem[]);
        }
      } catch {
        if (!cancelled && authTenants?.length) {
          setTenants(authTenants as TenantItem[]);
        }
      } finally {
        if (!cancelled) setLoadingList(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [authTenants]);

  function getTenantId(t: TenantItem) {
    return t.tenant_id || t.company_id || t.companyId || t.id || "";
  }

  function getTenantName(t: TenantItem) {
    return t.company_name || t.companyName || t.name || "Unnamed Entity";
  }

  async function handleSelect(tenantId: string) {
    setError(null);
    setSwitchingId(tenantId);
    try {
      const res = await switchTenant(tenantId);
      if (!res.success) {
        setError(res.error || "Failed to switch organization.");
        return;
      }
      navigate("/", { replace: true });
    } catch (err: any) {
      setError(err?.message || "Failed to switch organization.");
    } finally {
      setSwitchingId(null);
    }
  }

  async function handleCreateEntity(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim()) return;
    setError(null);
    setCreating(true);
    try {
      const created = await apiRequest<any>("/api/tenants", {
        method: "POST",
        body: JSON.stringify({
          name: newName.trim(),
          legalName: newName.trim(),
          jurisdiction: newJurisdiction.trim() || "Delaware, US",
          taxId: newTaxId.trim() || undefined,
        }),
      });
      if (!created.success) {
        setError(created.error || "Failed to provision new entity.");
        return;
      }
      const createdId =
        created?.tenant_id ||
        created?.companyId ||
        created?.id ||
        created?.data?.tenant_id ||
        created?.data?.companyId ||
        created?.data?.id ||
        created?.tenant?.tenant_id ||
        created?.tenant?.companyId ||
        created?.tenant?.id;
      await refreshMe();
      if (createdId) {
        const switchRes = await switchTenant(String(createdId));
        if (!switchRes.success) {
          setError(switchRes.error || "Entity created, but failed to switch organization.");
          return;
        }
      }
      navigate("/", { replace: true });
    } catch (err: any) {
      setError(err?.message || "Failed to provision new entity.");
    } finally {
      setCreating(false);
    }
  }

  const activeId =
    (activeTenant as TenantItem | null)?.tenant_id ||
    (activeTenant as TenantItem | null)?.company_id ||
    (activeTenant as TenantItem | null)?.companyId ||
    (activeTenant as TenantItem | null)?.id;

  return (
    <div
      className="bz"
      data-theme={theme}
      style={{
        minHeight: "100vh",
        backgroundColor: "var(--paper)",
        color: "var(--ink)",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <header
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "16px 24px",
          borderBottom: "1px solid var(--rule)",
          backgroundColor: "var(--surface)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div
            style={{
              width: 28,
              height: 28,
              borderRadius: 6,
              backgroundColor: "var(--ink)",
              color: "var(--paper)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontFamily: "var(--font-figure)",
              fontWeight: 700,
              fontSize: "1.05rem",
            }}
          >
            B
          </div>
          <span style={{ fontWeight: 700, fontSize: "var(--fs-1)", letterSpacing: "-0.02em" }}>
            BizArc Treasury
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <Link to="/" className="bz-btn" data-v="quiet" style={{ textDecoration: "none", padding: "6px 10px" }}>
            Overview
          </Link>
          <button
            type="button"
            onClick={toggleTheme}
            className="bz-btn"
            data-v="quiet"
            style={{ padding: "6px 10px", display: "inline-flex", alignItems: "center", gap: 6 }}
            aria-label="Toggle color theme"
          >
            {theme === "light" ? <Moon size={15} /> : <Sun size={15} />}
            <span>{theme === "light" ? "Dark" : "Light"}</span>
          </button>
        </div>
      </header>

      <main
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "32px 16px",
        }}
      >
        <div
          style={{
            width: "100%",
            maxWidth: 560,
            backgroundColor: "var(--surface)",
            border: "1px solid var(--rule)",
            borderRadius: "var(--r-panel)",
            padding: 28,
            display: "grid",
            gap: 20,
            boxShadow: "0 12px 32px rgba(0, 0, 0, 0.06)",
          }}
        >
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
            <div style={{ display: "grid", gap: 6 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, color: "var(--liquid)", fontSize: "var(--fs-0)", fontWeight: 600 }}>
                <Building2 size={15} />
                <span>Multi-Entity Workspace</span>
              </div>
              <h1
                style={{
                  margin: 0,
                  fontFamily: "var(--font-figure)",
                  fontSize: "var(--fs-3)",
                  fontWeight: 600,
                  letterSpacing: "-0.02em",
                  color: "var(--ink)",
                }}
              >
                Select Company / Entity
              </h1>
              <p style={{ margin: 0, fontSize: "var(--fs-0)", color: "var(--ink-2)" }}>
                Choose an active corporate treasury tenant or provision a new legal entity.
              </p>
            </div>

            <Button
              variant="secondary"
              type="button"
              onClick={() => setShowCreate((v) => !v)}
              style={{ whiteSpace: "nowrap", display: "inline-flex", alignItems: "center", gap: 6 }}
            >
              <Plus size={14} />
              <span>{showCreate ? "Cancel" : "New Entity"}</span>
            </Button>
          </div>

          {error && <Banner tone="danger">{error}</Banner>}

          {/* Create New Company Form */}
          {showCreate && (
            <form
              onSubmit={handleCreateEntity}
              style={{
                padding: 16,
                borderRadius: "var(--r-ctl)",
                backgroundColor: "var(--paper)",
                border: "1px solid var(--rule)",
                display: "grid",
                gap: 12,
              }}
            >
              <strong style={{ fontSize: "var(--fs-1)", color: "var(--ink)" }}>
                Create New Company / Entity
              </strong>

              <Field label="Legal Entity Name">
                {(id) => (
                  <TextInput
                    id={id}
                    required
                    placeholder="Acme Europe GmbH"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                  />
                )}
              </Field>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <Field label="Jurisdiction">
                  {(id) => (
                    <TextInput
                      id={id}
                      placeholder="Delaware, US"
                      value={newJurisdiction}
                      onChange={(e) => setNewJurisdiction(e.target.value)}
                    />
                  )}
                </Field>
                <Field label="Tax ID / EIN (optional)">
                  {(id) => (
                    <TextInput
                      id={id}
                      placeholder="XX-XXXXXXX"
                      value={newTaxId}
                      onChange={(e) => setNewTaxId(e.target.value)}
                    />
                  )}
                </Field>
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <Button type="button" variant="quiet" onClick={() => setShowCreate(false)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" loading={creating}>
                  Provision Entity
                </Button>
              </div>
            </form>
          )}

          {/* Tenant List */}
          <div style={{ display: "grid", gap: 10 }}>
            {loadingList && tenants.length === 0 ? (
              <div style={{ padding: 24, textAlign: "center", color: "var(--ink-3)", fontSize: "var(--fs-0)" }}>
                Loading authorized entities…
              </div>
            ) : tenants.length === 0 ? (
              <div
                style={{
                  padding: 24,
                  textAlign: "center",
                  border: "1px dashed var(--rule-strong)",
                  borderRadius: "var(--r-ctl)",
                  color: "var(--ink-2)",
                  fontSize: "var(--fs-0)",
                }}
              >
                No organizations found for your session. Create a new entity above to get started.
              </div>
            ) : (
              tenants.map((t) => {
                const tid = getTenantId(t);
                const tname = getTenantName(t);
                const isCurrent = Boolean(activeId && tid === activeId);
                return (
                  <button
                    key={tid || tname}
                    type="button"
                    disabled={switchingId !== null}
                    onClick={() => handleSelect(tid)}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 12,
                      width: "100%",
                      padding: "14px 16px",
                      borderRadius: "var(--r-ctl)",
                      border: isCurrent ? "1.5px solid var(--liquid)" : "1px solid var(--rule)",
                      backgroundColor: isCurrent ? "var(--paper)" : "var(--surface)",
                      cursor: "pointer",
                      textAlign: "left",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
                      <div
                        style={{
                          width: 34,
                          height: 34,
                          borderRadius: 6,
                          backgroundColor: "var(--ink)",
                          color: "var(--paper)",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          fontFamily: "var(--font-figure)",
                          fontWeight: 700,
                          fontSize: "1.05rem",
                          flexShrink: 0,
                        }}
                      >
                        {tname.charAt(0).toUpperCase()}
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div
                          style={{
                            fontWeight: 600,
                            fontSize: "var(--fs-1)",
                            color: "var(--ink)",
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                          }}
                        >
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {tname}
                          </span>
                          {isCurrent && (
                            <CheckCircle2 size={14} style={{ color: "var(--liquid)", flexShrink: 0 }} />
                          )}
                        </div>
                        <div style={{ fontSize: "0.78rem", color: "var(--ink-3)", marginTop: 2 }}>
                          {t.role || "MEMBER"} · {t.network || "Arc Testnet"}
                          {t.jurisdiction ? ` · ${t.jurisdiction}` : ""}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                      {t.activationStatus && (
                        <Badge tone={t.activationStatus === "ACTIVE" ? "auto" : "gate"} hollow>
                          {t.activationStatus}
                        </Badge>
                      )}
                      <span style={{ color: "var(--ink-2)", fontSize: "var(--fs-0)", display: "inline-flex", alignItems: "center", gap: 4 }}>
                        {switchingId === tid ? "Opening…" : <ArrowRight size={15} />}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
