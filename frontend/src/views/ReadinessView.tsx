import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ShieldCheck,
  ShieldAlert,
  RefreshCw,
  Rocket,
  OctagonAlert,
  LockOpen,
  Settings2,
  X,
} from "lucide-react";
import {
  getReadiness,
  promoteReadiness,
  overrideUsycVault,
  tripCircuitBreaker,
  disarmCircuitBreaker,
  type ReadinessReport,
  type ReadinessPillar,
} from "../api/governancePhase3Api";
import {
  Panel,
  Button,
  Badge,
  Field,
  TextInput,
  Select,
  Switch,
  Banner,
  Meter,
  EmptyState,
  Skeleton,
  CopyChip,
  type Tone,
} from "../primitives";
import { useAuth } from "../context/AuthContext";

const HEX_ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;

export function ReadinessView() {
  const { role, demoMode } = useAuth();
  const upperRole = (role || "").trim().toUpperCase();
  const isReadOnlyRole =
    !demoMode &&
    (!upperRole ||
      upperRole === "VIEWER" ||
      upperRole === "AUDITOR" ||
      upperRole === "AUDITOR_VIEWER");
  const isAdminRole =
    demoMode || ["OWNER", "ADMIN", "CFO", "MASTER_ADMIN"].includes(upperRole);
  const canAdminMutate = !isReadOnlyRole && isAdminRole;

  const [report, setReport] = useState<ReadinessReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: Tone; title: string; detail: string } | null>(
    null
  );

  // Circuit breaker controls
  const [tripReason, setTripReason] = useState("");
  const [clearanceCode, setClearanceCode] = useState("");
  const [cbBusy, setCbBusy] = useState(false);

  // Promote readiness form
  const [targetProfile, setTargetProfile] = useState<"PRODUCTION" | "PRODUCTION_TESTNET">(
    "PRODUCTION_TESTNET"
  );
  const [promoteRationale, setPromoteRationale] = useState("");
  const [forcePromote, setForcePromote] = useState(false);
  const [promoting, setPromoting] = useState(false);

  // USYC Vault Override modal
  const [vaultModalOpen, setVaultModalOpen] = useState(false);
  const [vaultAddress, setVaultAddress] = useState("");
  const [vaultAllowlisted, setVaultAllowlisted] = useState(true);
  const [vaultReason, setVaultReason] = useState("");
  const [vaultSaving, setVaultSaving] = useState(false);
  const [vaultError, setVaultError] = useState<string | null>(null);

  const loadReadiness = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await getReadiness();
    if (!res.success) {
      setError(res.error || "Failed to load production readiness audit.");
      setLoading(false);
      return;
    }
    const raw: ReadinessReport | null =
      res.data || (res as any).report || null;
    setReport(raw);
    const overrideAddr =
      raw?.vaultOverride?.address || raw?.usycVaultOverride?.vaultAddress || "";
    const overrideAllowlisted =
      raw?.vaultOverride?.isAllowlisted ??
      raw?.usycVaultOverride?.isAllowlisted ??
      true;
    if (overrideAddr) {
      setVaultAddress(overrideAddr);
      setVaultAllowlisted(Boolean(overrideAllowlisted));
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    loadReadiness();
  }, [loadReadiness]);

  const pillarList = useMemo<Array<{ key: string; data: ReadinessPillar }>>(() => {
    if (!report?.pillars) return [];
    return Object.entries(report.pillars).map(([key, data]) => ({ key, data }));
  }, [report]);

  const circuitBreakerActive = Boolean(
    report?.circuitBreaker?.active ??
      report?.pillars?.operationalControls?.metadata?.circuitBreakerActive ??
      false
  );

  const circuitBreakerReason =
    report?.circuitBreaker?.reason ||
    report?.pillars?.operationalControls?.metadata?.emergencyReason ||
    "";

  const activeVaultAddress =
    report?.vaultOverride?.address ||
    report?.usycVaultOverride?.vaultAddress ||
    null;

  const activeVaultAllowlisted = Boolean(
    report?.vaultOverride?.isAllowlisted ??
      report?.usycVaultOverride?.isAllowlisted ??
      true
  );

  const handleTripBreaker = async () => {
    if (isReadOnlyRole) return;
    setFeedback(null);
    const reason = tripReason.trim() || "Emergency shutdown triggered from Readiness Console.";
    setCbBusy(true);
    const res = await tripCircuitBreaker(reason);
    setCbBusy(false);
    if (!res.success) {
      setFeedback({
        tone: "danger",
        title: "Circuit Breaker Trip Failed",
        detail: res.error || "Unable to trip emergency circuit breaker.",
      });
      return;
    }
    setTripReason("");
    setFeedback({
      tone: "danger",
      title: "Emergency Circuit Breaker Tripped",
      detail: `Autonomous disbursals halted. Reason: ${reason}`,
    });
    await loadReadiness();
  };

  const handleDisarmBreaker = async () => {
    if (!canAdminMutate) return;
    setFeedback(null);
    if (!clearanceCode.trim()) {
      setFeedback({
        tone: "gate",
        title: "Clearance Code Required",
        detail: "Enter the administrative clearance code to disarm the emergency circuit breaker.",
      });
      return;
    }
    setCbBusy(true);
    const res = await disarmCircuitBreaker(clearanceCode.trim());
    setCbBusy(false);
    if (!res.success) {
      setFeedback({
        tone: "danger",
        title: "Disarm Rejected",
        detail: res.error || "Invalid clearance code or insufficient role.",
      });
      return;
    }
    setClearanceCode("");
    setFeedback({
      tone: "auto",
      title: "Circuit Breaker Disarmed",
      detail: "Normal treasury operations have been restored.",
    });
    await loadReadiness();
  };

  const handlePromote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAdminMutate) return;
    setFeedback(null);
    setPromoting(true);
    const res = await promoteReadiness({
      targetProfile,
      force: forcePromote,
      rationale: promoteRationale.trim() || undefined,
    });
    setPromoting(false);
    if (!res.success) {
      setFeedback({
        tone: "danger",
        title: "Readiness Promotion Blocked",
        detail: res.error || "Unable to promote readiness profile.",
      });
      return;
    }
    setPromoteRationale("");
    setForcePromote(false);
    setFeedback({
      tone: "auto",
      title: `Promoted to ${targetProfile}`,
      detail: "Active governance profile has been promoted and recorded in the audit log.",
    });
    await loadReadiness();
  };

  const handleVaultOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAdminMutate) return;
    setVaultError(null);

    const addr = vaultAddress.trim();
    if (!HEX_ADDRESS_RE.test(addr)) {
      setVaultError("Vault address must be a valid 42-character 0x EVM hex address.");
      return;
    }
    if (!vaultReason.trim()) {
      setVaultError("A mandatory governance rationale is required for USYC vault overrides.");
      return;
    }

    setVaultSaving(true);
    const res = await overrideUsycVault({
      vaultAddress: addr,
      isAllowlisted: vaultAllowlisted,
      reason: vaultReason.trim(),
    });
    setVaultSaving(false);

    if (!res.success) {
      setVaultError(res.error || "Server rejected the USYC vault override.");
      return;
    }

    setVaultModalOpen(false);
    setVaultReason("");
    setFeedback({
      tone: "auto",
      title: "USYC Vault Override Applied",
      detail: `Active vault set to ${addr} (${vaultAllowlisted ? "Allowlisted" : "Restricted"}).`,
    });
    await loadReadiness();
  };

  return (
    <div style={{ display: "grid", gap: 20 }}>
      <header
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          alignItems: "flex-start",
          gap: 12,
        }}
      >
        <div>
          <h2 style={{ font: "600 var(--fs-4)/1.1 var(--font-figure)", margin: 0 }}>
            Production Readiness &amp; Circuit Breakers
          </h2>
          <p className="bz-muted" style={{ margin: "6px 0 0", maxWidth: "74ch" }}>
            Eight-pillar enterprise readiness audit, emergency kill-switch controls, USYC vault
            allowlist overrides, and profile promotion governance.
          </p>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Button
            variant="secondary"
            disabled={!canAdminMutate}
            onClick={() => setVaultModalOpen(true)}
          >
            <Settings2 size={14} style={{ marginRight: 6 }} />
            USYC Vault Override
          </Button>
          <Button variant="secondary" loading={loading} onClick={loadReadiness}>
            <RefreshCw size={14} style={{ marginRight: 6 }} />
            Re-Audit
          </Button>
        </div>
      </header>

      {isReadOnlyRole ? (
        <Banner tone="gate" title="Read-Only Readiness &amp; Breaker View">
          Your current role ({upperRole || "VIEWER"}) has read-only access. Tripping or disarming
          circuit breakers, applying USYC vault overrides, and promoting readiness profiles are
          disabled.
        </Banner>
      ) : !isAdminRole ? (
        <Banner tone="info" title="Admin Role Required for Privileged Controls">
          Your current role ({upperRole}) cannot disarm the circuit breaker, apply USYC vault
          overrides, or promote readiness profiles. Those actions require OWNER, CFO, ADMIN, or
          MASTER_ADMIN.
        </Banner>
      ) : null}

      {feedback && (
        <Banner tone={feedback.tone} title={feedback.title}>
          {feedback.detail}
        </Banner>
      )}

      {error && (
        <Banner tone="danger" title="Failed to load readiness audit">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
            <span>{error}</span>
            <Button variant="secondary" onClick={loadReadiness}>
              Retry
            </Button>
          </div>
        </Banner>
      )}

      {loading ? (
        <div style={{ display: "grid", gap: 16 }}>
          <Skeleton h={96} />
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
              gap: 14,
            }}
          >
            <Skeleton h={130} />
            <Skeleton h={130} />
            <Skeleton h={130} />
            <Skeleton h={130} />
          </div>
        </div>
      ) : !report ? (
        <EmptyState
          title="Readiness audit unavailable"
          action={
            <Button variant="secondary" onClick={loadReadiness}>
              Retry Audit
            </Button>
          }
        />
      ) : (
        <>
          {/* Summary Header Panel */}
          <Panel
            title="Overall Readiness Posture"
            actions={
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <Badge tone="info">Profile: {report.activeProfile}</Badge>
                <Badge tone={report.overallReady ? "auto" : "gate"}>
                  {report.overallReady ? "PRODUCTION READY" : "ACTION REQUIRED"}
                </Badge>
              </div>
            }
          >
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                gap: 16,
                alignItems: "center",
              }}
            >
              <div>
                <div className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
                  Composite Readiness Score
                </div>
                <div
                  style={{
                    font: "600 var(--fs-4)/1.1 var(--font-figure)",
                    margin: "4px 0 8px",
                  }}
                >
                  {Math.round(report.overallScore)} / 100
                </div>
                <Meter
                  value={report.overallScore}
                  tone={
                    report.overallScore >= 85
                      ? undefined
                      : report.overallScore >= 60
                      ? "gate"
                      : "danger"
                  }
                />
              </div>

              <div>
                <div className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
                  Blocking Issues
                </div>
                <div style={{ fontSize: "var(--fs-3)", fontWeight: 600, marginTop: 4 }}>
                  {report.blockingIssues?.length ?? 0}
                </div>
              </div>

              <div>
                <div className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
                  Warnings
                </div>
                <div style={{ fontSize: "var(--fs-3)", fontWeight: 600, marginTop: 4 }}>
                  {report.warnings?.length ?? 0}
                </div>
              </div>

              <div>
                <div className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
                  Last Evaluated
                </div>
                <div style={{ fontSize: "var(--fs-0)", marginTop: 6 }}>
                  {report.evaluatedAt ? new Date(report.evaluatedAt).toLocaleString() : "—"}
                </div>
              </div>
            </div>
          </Panel>

          {report.blockingIssues?.length > 0 && (
            <Banner tone="danger" title={`Blocking Issues (${report.blockingIssues.length})`}>
              <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
                {report.blockingIssues.map((issue, idx) => (
                  <li key={idx}>{issue}</li>
                ))}
              </ul>
            </Banner>
          )}

          {report.warnings?.length > 0 && (
            <Banner tone="gate" title={`Governance Warnings (${report.warnings.length})`}>
              <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
                {report.warnings.map((w, idx) => (
                  <li key={idx}>{w}</li>
                ))}
              </ul>
            </Banner>
          )}

          {/* 8 Readiness Pillar Cards */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
              gap: 14,
            }}
          >
            {pillarList.map(({ key, data }) => (
              <Panel
                key={key}
                title={data.pillar || key}
                actions={
                  <Badge tone={data.isReady ? "auto" : "danger"}>
                    {data.isReady ? "READY" : "BLOCKED"}
                  </Badge>
                }
              >
                <div style={{ display: "grid", gap: 10 }}>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      fontSize: "var(--fs-0)",
                    }}
                  >
                    <span className="bz-muted">Pillar Score</span>
                    <strong>{Math.round(data.score)}%</strong>
                  </div>
                  <Meter
                    value={data.score}
                    tone={data.isReady ? undefined : data.score >= 50 ? "gate" : "danger"}
                  />
                  <p style={{ margin: 0, fontSize: "var(--fs-0)", color: "var(--ink-2)" }}>
                    {data.details}
                  </p>
                </div>
              </Panel>
            ))}
          </div>

          {/* Emergency Circuit Breaker + Promote Readiness */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))",
              gap: 16,
            }}
          >
            <Panel
              tone={circuitBreakerActive ? "danger" : undefined}
              title={
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  {circuitBreakerActive ? (
                    <ShieldAlert size={16} style={{ color: "var(--danger)" }} />
                  ) : (
                    <ShieldCheck size={16} style={{ color: "var(--auto)" }} />
                  )}
                  Emergency Circuit Breaker
                </span>
              }
              actions={
                <Badge tone={circuitBreakerActive ? "danger" : "auto"}>
                  {circuitBreakerActive ? "TRIPPED / HALTED" : "ARMED / STANDBY"}
                </Badge>
              }
            >
              <div style={{ display: "grid", gap: 14 }}>
                {circuitBreakerActive ? (
                  <>
                    <Banner tone="danger" title="Autonomous Execution Halted">
                      {circuitBreakerReason ||
                        "Emergency circuit breaker is currently active. All automated disbursals are blocked."}
                    </Banner>
                    {!canAdminMutate && (
                      <Banner tone="gate" title="Admin Role Required">
                        Disarming the emergency circuit breaker requires OWNER, CFO, ADMIN, or
                        MASTER_ADMIN privileges.
                      </Banner>
                    )}
                    <Field
                      label="Administrative Clearance Code"
                      hint="Required to disarm the circuit breaker and resume operations."
                    >
                      {(id, d) => (
                        <TextInput
                          id={id}
                          aria-describedby={d}
                          disabled={!canAdminMutate}
                          type="password"
                          value={clearanceCode}
                          onChange={(e) => setClearanceCode(e.target.value)}
                          placeholder="Enter CFO/Owner clearance code"
                        />
                      )}
                    </Field>
                    <div>
                      <Button
                        variant="primary"
                        disabled={!canAdminMutate}
                        loading={cbBusy}
                        onClick={handleDisarmBreaker}
                      >
                        <LockOpen size={14} style={{ marginRight: 6 }} />
                        Disarm Circuit Breaker
                      </Button>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="bz-muted" style={{ margin: 0, fontSize: "var(--fs-0)" }}>
                      Circuit breaker is armed and healthy. Tripping immediately halts all
                      autonomous treasury disbursals and sweeps across the active tenant.
                    </p>
                    <Field label="Emergency Reason">
                      {(id) => (
                        <TextInput
                          id={id}
                          disabled={isReadOnlyRole}
                          value={tripReason}
                          onChange={(e) => setTripReason(e.target.value)}
                          placeholder="e.g., Suspected vendor compromise or RPC anomaly"
                        />
                      )}
                    </Field>
                    <div>
                      <Button
                        variant="danger"
                        disabled={isReadOnlyRole}
                        loading={cbBusy}
                        onClick={handleTripBreaker}
                      >
                        <OctagonAlert size={14} style={{ marginRight: 6 }} />
                        Trip Circuit Breaker
                      </Button>
                    </div>
                  </>
                )}
              </div>
            </Panel>

            <Panel
              title={
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <Rocket size={16} />
                  Promote Readiness Profile
                </span>
              }
            >
              <form onSubmit={handlePromote} style={{ display: "grid", gap: 14 }}>
                {!canAdminMutate && (
                  <Banner tone="gate" title="Admin Role Required">
                    Promoting governance readiness profiles requires OWNER, CFO, ADMIN, or
                    MASTER_ADMIN privileges.
                  </Banner>
                )}

                <Field label="Target Governance Profile">
                  {(id) => (
                    <Select<"PRODUCTION" | "PRODUCTION_TESTNET">
                      id={id}
                      disabled={!canAdminMutate}
                      value={targetProfile}
                      onChange={setTargetProfile}
                      options={[
                        { value: "PRODUCTION_TESTNET", label: "PRODUCTION_TESTNET (Arc Testnet)" },
                        { value: "PRODUCTION", label: "PRODUCTION (Mainnet Enforcement)" },
                      ]}
                    />
                  )}
                </Field>

                <Field
                  label="Promotion Rationale"
                  hint="Logged permanently in the governance audit trail."
                >
                  {(id, d) => (
                    <TextInput
                      id={id}
                      aria-describedby={d}
                      disabled={!canAdminMutate}
                      value={promoteRationale}
                      onChange={(e) => setPromoteRationale(e.target.value)}
                      placeholder="e.g., Q4 readiness audit sign-off"
                    />
                  )}
                </Field>

                {report.blockingIssues?.length > 0 && (
                  <Switch
                    disabled={!canAdminMutate}
                    checked={forcePromote}
                    onChange={setForcePromote}
                    label="Force override blocking issues (Admin Emergency)"
                  />
                )}

                <div>
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={!canAdminMutate}
                    loading={promoting}
                  >
                    <Rocket size={14} style={{ marginRight: 6 }} />
                    Promote Readiness
                  </Button>
                </div>
              </form>
            </Panel>
          </div>

          {activeVaultAddress && (
            <Panel title="Active USYC Vault Override">
              <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                <CopyChip value={activeVaultAddress} label="USYC Vault Address" />
                <Badge tone={activeVaultAllowlisted ? "auto" : "gate"}>
                  {activeVaultAllowlisted ? "ALLOWLISTED" : "RESTRICTED"}
                </Badge>
              </div>
            </Panel>
          )}
        </>
      )}

      {/* USYC Vault Override Modal */}
      {vaultModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="USYC Vault Override"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 50,
            background: "var(--backdrop)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
          }}
          onClick={() => setVaultModalOpen(false)}
        >
          <div
            style={{
              width: "min(500px, 96vw)",
              background: "var(--surface)",
              border: "1px solid var(--rule)",
              borderRadius: "var(--r-panel)",
              boxShadow: "var(--shadow-lg)",
              padding: 24,
              display: "grid",
              gap: 16,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0, font: "600 var(--fs-2)/1.2 var(--font-figure)" }}>
                USYC Vault Override
              </h3>
              <Button variant="quiet" onClick={() => setVaultModalOpen(false)} aria-label="Close modal">
                <X size={16} />
              </Button>
            </div>

            {vaultError && (
              <Banner tone="danger" title="Validation / Override Error">
                {vaultError}
              </Banner>
            )}

            <form onSubmit={handleVaultOverride} style={{ display: "grid", gap: 14 }}>
              <Field
                label="USYC Vault Address (0x...)"
                hint="Must be a valid 20-byte EVM hex address."
              >
                {(id, d) => (
                  <TextInput
                    id={id}
                    aria-describedby={d}
                    value={vaultAddress}
                    onChange={(e) => setVaultAddress(e.target.value)}
                    placeholder="0x0000000000000000000000000000000000000000"
                    style={{ fontFamily: "var(--font-hash)" }}
                  />
                )}
              </Field>

              <Switch
                checked={vaultAllowlisted}
                onChange={setVaultAllowlisted}
                label="Mark vault as allowlisted for production sweeps"
              />

              <Field
                label="Mandatory Governance Reason"
                hint="Recorded in immutable audit logs."
              >
                {(id, d) => (
                  <TextInput
                    id={id}
                    aria-describedby={d}
                    value={vaultReason}
                    onChange={(e) => setVaultReason(e.target.value)}
                    placeholder="e.g., Upgraded to audited Arc Testnet USYC vault contract"
                  />
                )}
              </Field>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setVaultModalOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={!canAdminMutate}
                  loading={vaultSaving}
                >
                  Apply Vault Override
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default ReadinessView;
