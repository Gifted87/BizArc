import React, { useCallback, useEffect, useState } from "react";
import { Play, RefreshCw, Scale, ShieldCheck, ShieldAlert, ShieldX } from "lucide-react";
import {
  getEnforcerRules,
  simulateEnforcer,
  type EnforcerRuleItem,
  type EnforcerSimulationResult,
  type EnforcerMatchedRule,
} from "../api/governancePhase3Api";
import {
  Panel,
  Button,
  Badge,
  Field,
  TextInput,
  UsdcInput,
  Select,
  Switch,
  Banner,
  EmptyState,
  DataTable,
  Skeleton,
  type Column,
  type Tone,
} from "../primitives";
import { isUsdc } from "../money";

type SimActionType =
  | "DISBURSAL"
  | "INTERNAL_TRANSFER"
  | "YIELD_SWEEP"
  | "VENDOR_CHANGE"
  | "WATERFALL_DRAW";

function decisionTone(decision?: string): Tone {
  const d = (decision || "").toUpperCase();
  if (d === "ALLOW" || d === "AUTO_ALLOW") return "auto";
  if (d === "ESCALATE" || d === "SPRS_REQUIRED") return "gate";
  if (d === "DENY" || d === "BLOCK" || d === "REJECT") return "danger";
  return "neutral";
}

function outcomeTone(outcome?: string): Tone {
  const o = (outcome || "").toUpperCase();
  if (o === "PASS" || o === "ALLOW" || o === "AUTO_ALLOW") return "auto";
  if (o === "WARN" || o === "ESCALATE" || o === "SPRS_REQUIRED") return "gate";
  if (o === "TRIGGERED" || o === "DENY" || o === "BLOCK" || o === "REJECT") return "danger";
  return "neutral";
}

function tierTone(tier?: string): Tone {
  const t = (tier || "").toUpperCase();
  if (t.includes("TIER_A")) return "liquid";
  if (t.includes("TIER_B")) return "invested";
  return "info";
}

export function EnforcerConsoleView() {
  const [rules, setRules] = useState<EnforcerRuleItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Simulation form state
  const [actionType, setActionType] = useState<SimActionType>("DISBURSAL");
  const [accountId, setAccountId] = useState("");
  const [amountUsdc, setAmountUsdc] = useState("1000.000000");
  const [recipientAddress, setRecipientAddress] = useState("");
  const [vendorVerified, setVendorVerified] = useState(true);
  const [hasThreeWayMatch, setHasThreeWayMatch] = useState(true);
  const [priceIncreasePct, setPriceIncreasePct] = useState("0");
  const [declaredReason, setDeclaredReason] = useState("");

  const [simulating, setSimulating] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);
  const [simResult, setSimResult] = useState<EnforcerSimulationResult | null>(null);

  const loadRules = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await getEnforcerRules();
    if (!res.success) {
      setError(res.error || "Failed to load active enforcer rules.");
      setLoading(false);
      return;
    }
    const list: EnforcerRuleItem[] = Array.isArray(res.data)
      ? res.data
      : Array.isArray((res.data as any)?.rules)
        ? (res.data as any).rules
        : Array.isArray((res as any).rules)
          ? (res as any).rules
          : [];
    setRules(list);
    setLoading(false);
  }, []);

  useEffect(() => {
    loadRules();
  }, [loadRules]);

  const handleRunSimulation = async (e: React.FormEvent) => {
    e.preventDefault();
    setSimError(null);

    if (!isUsdc(amountUsdc)) {
      setSimError("Amount USDC must be a valid decimal string (max 6 decimal places).");
      return;
    }

    setSimulating(true);
    const res = await simulateEnforcer({
      actionType,
      accountId: accountId.trim() || undefined,
      amountUsdc: amountUsdc.trim(),
      recipientAddress: recipientAddress.trim() || undefined,
      vendorVerified,
      hasThreeWayMatch,
      priceIncreasePct: Number(priceIncreasePct) || 0,
      declaredReason: declaredReason.trim() || undefined,
    });
    setSimulating(false);

    if (!res.success) {
      setSimError(res.error || "Simulation request failed.");
      return;
    }

    const result: EnforcerSimulationResult =
      (res.data as EnforcerSimulationResult) || (res as any);
    setSimResult(result);
  };

  const ruleColumns: Column<EnforcerRuleItem>[] = [
    {
      key: "ruleId",
      header: "Rule ID",
      render: (r) => <span className="bz-hash">{r.ruleId}</span>,
    },
    {
      key: "tier",
      header: "Tier",
      render: (r) => <Badge tone={tierTone(r.tier)}>{r.tier}</Badge>,
    },
    {
      key: "category",
      header: "Category",
      render: (r) => <span>{r.category}</span>,
    },
    {
      key: "name",
      header: "Rule Name",
      render: (r) => (
        <div>
          <strong>{r.name}</strong>
          {r.description && (
            <div className="bz-muted" style={{ fontSize: "var(--fs-0)" }}>
              {r.description}
            </div>
          )}
        </div>
      ),
    },
    {
      key: "threshold",
      header: "Threshold",
      render: (r) => <span className="bz-hash">{r.threshold}</span>,
    },
    {
      key: "action",
      header: "Action",
      render: (r) => <Badge tone={decisionTone(r.action)}>{r.action}</Badge>,
    },
    {
      key: "active",
      header: "Status",
      align: "r",
      render: (r) => {
        const isActive = Boolean(r.isActive ?? r.active);
        return (
          <Badge tone={isActive ? "auto" : "neutral"}>
            {isActive ? "ACTIVE" : "DISABLED"}
          </Badge>
        );
      },
    },
  ];

  const matchedColumns: Column<EnforcerMatchedRule>[] = [
    {
      key: "ruleId",
      header: "Rule ID",
      render: (m) => <span className="bz-hash">{m.ruleId}</span>,
    },
    {
      key: "tier",
      header: "Tier",
      render: (m) => {
        const tier =
          m.tier ||
          (m.ruleId?.startsWith("TIER_A")
            ? "TIER_A_MATH"
            : m.ruleId?.startsWith("TIER_B")
              ? "TIER_B_POLICY"
              : undefined);
        return tier ? <Badge tone={tierTone(tier)}>{tier}</Badge> : "—";
      },
    },
    {
      key: "name",
      header: "Rule",
      render: (m) => <strong>{m.name || m.ruleId}</strong>,
    },
    {
      key: "triggered",
      header: "Triggered",
      render: (m) => {
        const upper = (m.outcome || "").toUpperCase();
        const isTriggered =
          m.triggered !== undefined
            ? Boolean(m.triggered)
            : upper === "TRIGGERED" || upper === "WARN";
        const tone: Tone =
          upper === "TRIGGERED" ? "danger" : isTriggered ? "gate" : "neutral";
        return <Badge tone={tone}>{isTriggered ? "YES" : "NO"}</Badge>;
      },
    },
    {
      key: "outcome",
      header: "Outcome",
      render: (m) => <Badge tone={outcomeTone(m.outcome)}>{m.outcome}</Badge>,
    },
    {
      key: "detail",
      header: "Evaluation Detail",
      render: (m) => <span style={{ fontSize: "var(--fs-0)" }}>{m.detail}</span>,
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
          gap: 12,
        }}
      >
        <div>
          <h2 style={{ font: "600 var(--fs-4)/1.1 var(--font-figure)", margin: 0 }}>
            Enforcer &amp; Policy Simulation Console
          </h2>
          <p className="bz-muted" style={{ margin: "6px 0 0", maxWidth: "74ch" }}>
            Inspect deterministic Tier-A mathematical invariants and Tier-B governance policy rules,
            and dry-run treasury intents before execution.
          </p>
        </div>

        <Button variant="secondary" loading={loading} onClick={loadRules}>
          <RefreshCw size={14} style={{ marginRight: 6 }} />
          Reload Rules
        </Button>
      </header>

      {error && (
        <Banner tone="danger" title="Failed to load enforcer rules">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
            <span>{error}</span>
            <Button variant="secondary" onClick={loadRules}>
              Retry
            </Button>
          </div>
        </Banner>
      )}

      {/* Active Rules Table */}
      <Panel
        title={
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <Scale size={16} />
            Active Enforcer &amp; Policy Rules
          </span>
        }
        actions={<Badge tone="info">{rules.length} Rules</Badge>}
      >
        {loading ? (
          <div style={{ display: "grid", gap: 10 }}>
            <Skeleton h={32} />
            <Skeleton h={32} />
            <Skeleton h={32} />
          </div>
        ) : (
          <DataTable
            columns={ruleColumns}
            rows={rules}
            rowKey={(r) => r.ruleId}
            empty={<EmptyState title="No active enforcer rules returned" />}
          />
        )}
      </Panel>

      {/* Interactive Policy Simulation Form */}
      <Panel title="Interactive Policy Simulation (Dry-Run)">
        <form onSubmit={handleRunSimulation} style={{ display: "grid", gap: 16 }}>
          {simError && (
            <Banner tone="danger" title="Simulation Error">
              {simError}
            </Banner>
          )}

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
              gap: 14,
            }}
          >
            <Field label="Action Type">
              {(id) => (
                <Select<SimActionType>
                  id={id}
                  value={actionType}
                  onChange={setActionType}
                  options={[
                    { value: "DISBURSAL", label: "DISBURSAL" },
                    { value: "INTERNAL_TRANSFER", label: "INTERNAL_TRANSFER" },
                    { value: "YIELD_SWEEP", label: "YIELD_SWEEP" },
                    { value: "VENDOR_CHANGE", label: "VENDOR_CHANGE" },
                    { value: "WATERFALL_DRAW", label: "WATERFALL_DRAW" },
                  ]}
                />
              )}
            </Field>

            <Field label="Account ID (Optional)">
              {(id) => (
                <TextInput
                  id={id}
                  value={accountId}
                  onChange={(e) => setAccountId(e.target.value)}
                  placeholder="e.g., acct_opex_main"
                />
              )}
            </Field>

            <Field label="Amount (USDC)">
              {(id) => (
                <UsdcInput id={id} value={amountUsdc} onChange={(v) => setAmountUsdc(v)} />
              )}
            </Field>

            <Field label="Recipient Address (Optional)">
              {(id) => (
                <TextInput
                  id={id}
                  value={recipientAddress}
                  onChange={(e) => setRecipientAddress(e.target.value)}
                  placeholder="0x..."
                  style={{ fontFamily: "var(--font-hash)" }}
                />
              )}
            </Field>

            <Field label="Invoice Price Increase (%)">
              {(id) => (
                <TextInput
                  id={id}
                  type="number"
                  step="0.5"
                  min="0"
                  max="1000"
                  value={priceIncreasePct}
                  onChange={(e) => setPriceIncreasePct(e.target.value)}
                />
              )}
            </Field>

            <Field label="Declared Reason (Optional)">
              {(id) => (
                <TextInput
                  id={id}
                  value={declaredReason}
                  onChange={(e) => setDeclaredReason(e.target.value)}
                  placeholder="e.g., Monthly cloud infrastructure invoice"
                />
              )}
            </Field>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: 24, alignItems: "center" }}>
            <Switch
              checked={vendorVerified}
              onChange={setVendorVerified}
              label="Vendor Verified in Registry"
            />
            <Switch
              checked={hasThreeWayMatch}
              onChange={setHasThreeWayMatch}
              label="Has Three-Way Invoice Match"
            />
          </div>

          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <Button type="submit" variant="primary" loading={simulating}>
              <Play size={14} style={{ marginRight: 6 }} />
              Run Simulation
            </Button>
          </div>
        </form>
      </Panel>

      {/* Simulation Result Card */}
      {simResult && (
        <Panel
          tone={decisionTone(simResult.decision)}
          title={
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              {simResult.decision === "ALLOW" ? (
                <ShieldCheck size={17} style={{ color: "var(--auto)" }} />
              ) : simResult.decision === "DENY" ? (
                <ShieldX size={17} style={{ color: "var(--danger)" }} />
              ) : (
                <ShieldAlert size={17} style={{ color: "var(--gate)" }} />
              )}
              Simulation Verdict
            </span>
          }
          actions={<Badge tone={decisionTone(simResult.decision)}>{simResult.decision}</Badge>}
        >
          <div style={{ display: "grid", gap: 16 }}>
            <Banner tone={decisionTone(simResult.decision)} title={`Decision: ${simResult.decision}`}>
              {simResult.reason || simResult.summary || "Policy evaluation completed."}
            </Banner>

            <DataTable
              columns={matchedColumns}
              rows={simResult.matchedRules || []}
              rowKey={(m) => `${m.ruleId}-${m.outcome}`}
              empty={<EmptyState title="No individual rule evaluations returned" />}
            />
          </div>
        </Panel>
      )}
    </div>
  );
}

export default EnforcerConsoleView;
