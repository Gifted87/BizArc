import React, { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Search, CornerDownLeft, Zap, Compass, X } from "lucide-react";
import { useTheme } from "../context/ThemeContext";
import { Badge } from "../primitives";

export interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenAddBill?: () => void;
  onOpenSweepModal?: () => void;
  onOpenPayVendor?: () => void;
  onOpenTokenSwap?: () => void;
  onOpenTenantSwitcher?: () => void;
}

interface PaletteItem {
  id: string;
  label: string;
  section: string;
  path?: string;
  kind: "route" | "action";
  keywords?: string;
  run?: () => void;
}

const ROUTE_ITEMS: Omit<PaletteItem, "kind">[] = [
  // 1. Treasury
  { id: "r-overview", section: "Treasury", label: "Overview", path: "/", keywords: "dashboard executive solvency home" },
  { id: "r-accounts", section: "Treasury", label: "Accounts", path: "/accounts", keywords: "departments wallets balances policy floors" },
  { id: "r-yield", section: "Treasury", label: "Yield Machine", path: "/yield", keywords: "usyc sweep recall treasury yield" },
  { id: "r-funding", section: "Treasury", label: "Funding & Wires", path: "/funding", keywords: "deposit mint wire ach on-ramp" },
  { id: "r-fx", section: "Treasury", label: "FX & Swaps", path: "/fx", keywords: "transfers stablefx eurc usdc currency exchange" },
  // 2. Payables
  { id: "r-bills", section: "Payables", label: "Bills & Liabilities", path: "/bills", keywords: "invoices ap payables schedule" },
  { id: "r-payables-radar", section: "Payables", label: "48h Pre-Flight Radar", path: "/payables/radar", keywords: "preflight shortfall upcoming due bills coverage" },
  { id: "r-payables-intake", section: "Payables", label: "Invoice Intake", path: "/payables/intake", keywords: "ocr upload pdf bill extraction parse" },
  { id: "r-payables-pay", section: "Payables", label: "Pay a Vendor", path: "/payables/pay", keywords: "disburse payout settle vendor invoice" },
  { id: "r-payments", section: "Payables", label: "Payments & Payouts", path: "/payments", keywords: "disbursals settlement history receipts" },
  { id: "r-vendors", section: "Payables", label: "Vendors", path: "/vendors", keywords: "suppliers master changelock" },
  { id: "r-disputes", section: "Payables", label: "Disputes", path: "/disputes", keywords: "unmatched frozen resolution" },
  { id: "r-payroll", section: "Payables", label: "Batch Payroll", path: "/payroll", keywords: "salaries employees batch disbursal" },
  { id: "r-subscriptions", section: "Payables", label: "Subscriptions", path: "/subscriptions", keywords: "recurring saas mandates" },
  // 3. Payment Rails
  { id: "r-rails", section: "Payment Rails", label: "Payment Rails Hub", path: "/rails", keywords: "disbursalvault session keys erc3009 x402 fiat ach wire" },
  // 4. Governance
  { id: "r-approvals", section: "Governance", label: "Approvals Queue (SPRS)", path: "/approvals", keywords: "sprs pending human gate sign" },
  { id: "r-policies", section: "Governance", label: "Policy & Waterfall Center", path: "/policies", keywords: "rules caps thresholds floors waterfall" },
  { id: "r-governance-readiness", section: "Governance", label: "Readiness & Circuit Breaker", path: "/governance/readiness", keywords: "emergency stop panic kill switch readiness health" },
  { id: "r-governance-contracts", section: "Governance", label: "Smart Contracts & Vault Admin", path: "/governance/contracts", keywords: "vault disbursal arc solidity contracts admin signers" },
  { id: "r-governance-enforcer", section: "Governance", label: "Enforcer Console", path: "/governance/enforcer", keywords: "policy enforcer evaluate simulation guardrails" },
  // 5. Audit
  { id: "r-audit-journal", section: "Audit", label: "Cryptographic Ledger", path: "/audit/journal", keywords: "journal vouchers hash chain" },
  { id: "r-audit-trail", section: "Audit", label: "Audit Trail", path: "/audit/trail", keywords: "events compliance logs history exports" },
  { id: "r-audit-verify-tx", section: "Audit", label: "Tx Witness Verifier", path: "/audit/verify-tx", keywords: "tx witness hash proof verification arc" },
  // 6. AI Swarm
  { id: "r-agents", section: "AI Swarm", label: "Swarm Command Center", path: "/agents", keywords: "autonomous agents llm settings model provider" },
  { id: "r-swarm-copilot", section: "AI Swarm", label: "Copilot & Task Runner", path: "/swarm/copilot", keywords: "chat agent execute trace tool calls" },
  { id: "r-swarm-context", section: "AI Swarm", label: "Context & Memory", path: "/swarm/context", keywords: "sessions timeline episodes compact" },
  { id: "r-swarm-knowledge", section: "AI Swarm", label: "Knowledge Base", path: "/swarm/knowledge", keywords: "rag documents vector search po contract" },
  { id: "r-swarm-workflows", section: "AI Swarm", label: "Workflow Runs", path: "/swarm/workflows", keywords: "state machine orchestration transitions resume" },
  // 7. Integrations
  { id: "r-integrations", section: "Integrations", label: "14 Connectors Studio", path: "/integrations", keywords: "mcp connectors google workspace microsoft 365 slack" },
  { id: "r-integrations-erp", section: "Integrations", label: "ERP Sync", path: "/integrations/erp", keywords: "odoo erpnext netsuite xero quickbooks checkpoints" },
  { id: "r-integrations-polling", section: "Integrations", label: "Polling Scheduler", path: "/integrations/polling", keywords: "cron background jobs polling schedule sync" },
  // 8. Operations
  { id: "r-ops-runtime", section: "Operations", label: "Runtime & Daemon", path: "/ops/runtime", keywords: "daemon listener scheduler tick watched accounts" },
  { id: "r-ops-wallets", section: "Operations", label: "Wallets & Signing", path: "/ops/wallets", keywords: "circle managed server wallet browser signer" },
  { id: "r-ops-health", section: "Operations", label: "System Health", path: "/ops/health", keywords: "rpc sse uptime diagnostics latency" },
  // 9. Settings & Notifications
  { id: "r-settings-company", section: "Settings", label: "Company Profile", path: "/settings/company", keywords: "legal entity tax id jurisdiction create tenant" },
  { id: "r-settings-team", section: "Settings", label: "Team & RBAC", path: "/settings/team", keywords: "members roles permissions invites" },
  { id: "r-settings-api-keys", section: "Settings", label: "API Keys", path: "/settings/api-keys", keywords: "developer tokens scopes machine access" },
  { id: "r-settings-profile", section: "Settings", label: "Profile & Security (2FA)", path: "/settings/profile", keywords: "mfa totp authenticator password sessions" },
  { id: "r-notifications", section: "Settings", label: "Notifications Center", path: "/notifications", keywords: "alerts unread radar approvals emergency" },
  // 10. Onboarding Wizard
  { id: "r-onboarding", section: "Onboarding Wizard", label: "Setup Wizard", path: "/onboarding", keywords: "bootstrap setup policies" },
];

export function CommandPalette({
  isOpen,
  onClose,
  onOpenAddBill,
  onOpenSweepModal,
  onOpenPayVendor,
  onOpenTokenSwap,
  onOpenTenantSwitcher,
}: CommandPaletteProps) {
  const navigate = useNavigate();
  const { theme, toggleTheme } = useTheme();
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const items: PaletteItem[] = useMemo(() => {
    const actions: PaletteItem[] = [
      {
        id: "act-add-bill",
        section: "Quick Action",
        label: "Add Bill / Liability",
        kind: "action",
        keywords: "new invoice payable create",
        run: () => onOpenAddBill?.(),
      },
      {
        id: "act-sweep",
        section: "Quick Action",
        label: "Sweep Liquidity to USYC",
        kind: "action",
        keywords: "invest yield idle surplus",
        run: () => onOpenSweepModal?.(),
      },
      {
        id: "act-pay-vendor",
        section: "Quick Action",
        label: "Pay Vendor Now (Ad-Hoc Disbursal)",
        kind: "action",
        keywords: "disburse transfer payout",
        run: () => onOpenPayVendor?.(),
      },
      {
        id: "act-swap",
        section: "Quick Action",
        label: "Token Swap (USDC / EURC / USYC)",
        kind: "action",
        keywords: "fx stablefx exchange",
        run: () => onOpenTokenSwap?.(),
      },
      {
        id: "act-theme",
        section: "Quick Action",
        label: `Toggle Theme (Switch to ${theme === "light" ? "Dark" : "Light"} Mode)`,
        kind: "action",
        keywords: "dark light appearance color",
        run: () => toggleTheme(),
      },
      {
        id: "act-switch-company",
        section: "Quick Action",
        label: "Switch Company / Entity",
        kind: "action",
        keywords: "tenant organization workspace",
        run: () => (onOpenTenantSwitcher ? onOpenTenantSwitcher() : navigate("/select-company")),
      },
    ];

    const routes: PaletteItem[] = ROUTE_ITEMS.map((r) => ({
      ...r,
      kind: "route",
      run: () => r.path && navigate(r.path),
    }));

    return [...actions, ...routes];
  }, [
    theme,
    toggleTheme,
    navigate,
    onOpenAddBill,
    onOpenSweepModal,
    onOpenPayVendor,
    onOpenTokenSwap,
    onOpenTenantSwitcher,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.section.toLowerCase().includes(q) ||
        (item.path && item.path.toLowerCase().includes(q)) ||
        (item.keywords && item.keywords.toLowerCase().includes(q))
    );
  }, [items, query]);

  useEffect(() => {
    if (isOpen) {
      setQuery("");
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [isOpen]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    if (!isOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIndex((i) => (filtered.length ? (i + 1) % filtered.length : 0));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIndex((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
      } else if (e.key === "Enter") {
        e.preventDefault();
        const chosen = filtered[selectedIndex];
        if (chosen) {
          onClose();
          chosen.run?.();
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, filtered, selectedIndex, onClose]);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Command Palette"
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 100,
        backgroundColor: "rgba(10, 16, 13, 0.55)",
        backdropFilter: "blur(3px)",
        display: "flex",
        alignItems: "flex-start",
        justifyContent: "center",
        padding: "10vh 16px 24px",
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "100%",
          maxWidth: 620,
          backgroundColor: "var(--surface)",
          border: "1px solid var(--rule-strong)",
          borderRadius: "var(--r-panel)",
          boxShadow: "0 20px 50px rgba(0, 0, 0, 0.25)",
          overflow: "hidden",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {/* Search Input */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "12px 16px",
            borderBottom: "1px solid var(--rule)",
            backgroundColor: "var(--paper)",
          }}
        >
          <Search size={17} style={{ color: "var(--ink-3)", flexShrink: 0 }} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search routes or run a treasury action…"
            style={{
              flex: 1,
              border: "none",
              outline: "none",
              background: "transparent",
              color: "var(--ink)",
              fontSize: "var(--fs-1)",
              fontFamily: "var(--font-sans)",
            }}
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            style={{
              background: "none",
              border: "none",
              color: "var(--ink-3)",
              cursor: "pointer",
              padding: 4,
              display: "inline-flex",
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Results List */}
        <div style={{ maxHeight: 400, overflowY: "auto", padding: 8 }}>
          {filtered.length === 0 ? (
            <div style={{ padding: 28, textAlign: "center", color: "var(--ink-3)", fontSize: "var(--fs-0)" }}>
              No matching routes or actions for “{query}”.
            </div>
          ) : (
            filtered.map((item, idx) => {
              const active = idx === selectedIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={() => {
                    onClose();
                    item.run?.();
                  }}
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    padding: "9px 12px",
                    borderRadius: "var(--r-ctl)",
                    border: "none",
                    backgroundColor: active ? "var(--sunken)" : "transparent",
                    color: "var(--ink)",
                    cursor: "pointer",
                    textAlign: "left",
                    fontFamily: "var(--font-sans)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                    {item.kind === "action" ? (
                      <Zap size={14} style={{ color: "var(--gate)", flexShrink: 0 }} />
                    ) : (
                      <Compass size={14} style={{ color: "var(--liquid)", flexShrink: 0 }} />
                    )}
                    <span
                      style={{
                        fontSize: "var(--fs-0)",
                        fontWeight: active ? 600 : 500,
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {item.label}
                    </span>
                    {item.path && (
                      <span className="bz-hash" style={{ fontSize: "0.75rem", color: "var(--ink-3)" }}>
                        {item.path}
                      </span>
                    )}
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                    <Badge tone={item.kind === "action" ? "gate" : "neutral"} hollow>
                      {item.section}
                    </Badge>
                    {active && <CornerDownLeft size={13} style={{ color: "var(--ink-3)" }} />}
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Footer Hints */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "8px 16px",
            borderTop: "1px solid var(--rule)",
            backgroundColor: "var(--paper)",
            fontSize: "0.75rem",
            color: "var(--ink-3)",
          }}
        >
          <span>↑↓ Navigate · ↵ Select · Esc Close</span>
          <span>{filtered.length} commands</span>
        </div>
      </div>
    </div>
  );
}
