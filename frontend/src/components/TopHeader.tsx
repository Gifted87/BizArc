import React, { useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useAccount, useConnect, useDisconnect, useSwitchChain } from "wagmi";
import { injected } from "wagmi/connectors";
import {
  Menu,
  Search,
  Bell,
  Sun,
  Moon,
  Wallet,
  ShieldAlert,
  OctagonAlert,
  Building2,
  Cpu,
  X,
  KeyRound,
} from "lucide-react";
import { useTreasury } from "../context/TreasuryContext";
import { useTheme } from "../context/ThemeContext";
import { useAuth } from "../context/AuthContext";
import { arcTestnet } from "../context/WagmiConfig";
import { Button, Badge } from "../primitives";
import { formatUsdc, toMicro } from "../money";

export interface TopHeaderProps {
  onOpenMobileMenu?: () => void;
  onOpenCommandPalette?: () => void;
  onOpenNotifications?: () => void;
  onOpenAddBill?: () => void;
  onOpenSweepModal?: () => void;
  onOpenPayVendor?: () => void;
  onOpenTokenSwap?: () => void;
  onOpenTenantSwitcher?: () => void;
}

const ROUTE_TITLES: Record<string, string> = {
  "/": "Executive Overview & Solvency",
  "/accounts": "Departmental Accounts & Policy Floors",
  "/yield": "Yield Machine (USYC)",
  "/funding": "Funding & Wires",
  "/transfers": "Transfers & FX",
  "/fx": "FX & Swaps",
  "/bills": "Bills & Liabilities",
  "/payables/radar": "48h Pre-Flight Radar",
  "/payables/intake": "Invoice Intake",
  "/payables/pay": "Pay a Vendor",
  "/payments": "Payments & Payouts",
  "/vendors": "Vendor Master Registry",
  "/disputes": "Disputes & Resolution",
  "/payroll": "Batch Payroll",
  "/subscriptions": "Subscriptions & Mandates",
  "/rails": "Payment Rails Hub",
  "/approvals": "Approvals Queue (SPRS)",
  "/policies": "Policy & Waterfall Center",
  "/governance/readiness": "Readiness & Circuit Breaker",
  "/governance/contracts": "Smart Contracts & Vault Admin",
  "/governance/enforcer": "Enforcer Console",
  "/audit/journal": "Cryptographic Master Journal",
  "/ledger": "Cryptographic Master Journal",
  "/audit/trail": "Audit Trail",
  "/audit/verify-tx": "Tx Witness Verifier",
  "/agents": "AI Swarm Command Center",
  "/swarm/copilot": "Copilot & Task Runner",
  "/swarm/context": "Context & Memory Inspector",
  "/swarm/knowledge": "Knowledge Base & Semantic Search",
  "/swarm/workflows": "Workflows & State Machines",
  "/integrations": "14 Connectors Studio",
  "/integrations/erp": "ERP Sync & Checkpoints",
  "/integrations/polling": "Background Polling Scheduler",
  "/ops/runtime": "Runtime & Daemon Control",
  "/ops/wallets": "Wallets & Execution Signing",
  "/ops/health": "System Health & RPC Diagnostics",
  "/settings/team": "Team & RBAC",
  "/settings/api-keys": "Developer API Keys",
  "/settings/company": "Company Profile",
  "/settings/profile": "My Profile & 2FA Security",
  "/notifications": "Notifications Center",
  "/onboarding": "Setup Wizard",
};

function getRouteTitle(pathname: string): string {
  if (ROUTE_TITLES[pathname]) return ROUTE_TITLES[pathname];
  if (pathname.startsWith("/accounts/")) return "Account Details";
  if (pathname.startsWith("/bills/")) return "Bill & Liability Details";
  if (pathname.startsWith("/vendors/")) return "Vendor Profile";
  return "BizArc Treasury";
}

export function TopHeader({
  onOpenMobileMenu,
  onOpenCommandPalette,
  onOpenNotifications,
  onOpenAddBill,
  onOpenSweepModal,
  onOpenPayVendor,
  onOpenTokenSwap,
  onOpenTenantSwitcher,
}: TopHeaderProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const { theme, toggleTheme } = useTheme();
  const { role, demoMode } = useAuth();

  const upperRole = (role || "").trim().toUpperCase();
  const isReadOnlyRole =
    !demoMode &&
    (!upperRole ||
      upperRole === "VIEWER" ||
      upperRole === "AUDITOR" ||
      upperRole === "AUDITOR_VIEWER");
  const readOnlyTooltip = `Action disabled for ${upperRole || "VIEWER"} role: read-only and auditor accounts cannot perform mutations.`;
  const canDisarmCircuitBreaker =
    demoMode || upperRole === "OWNER" || upperRole === "CFO" || upperRole === "MASTER_ADMIN";
  const disarmDisabledTooltip = `Disarm disabled for ${upperRole || "VIEWER"} role: requires OWNER, CFO, or MASTER_ADMIN.`;

  const {
    circuitBreakerTripped,
    circuitBreakerReason,
    tripCircuitBreaker,
    disarmCircuitBreaker,
    notifications,
    unreadCount,
    safeToInvestTotal,
    company,
    sseStatus,
    llmMode,
    llmSimulationAllowed,
    llmConfigured,
    llmModeLoading,
    toggleLlmMode,
  } = useTreasury();

  const [showDisarmModal, setShowDisarmModal] = useState(false);
  const [clearanceCode, setClearanceCode] = useState("");
  const [disarmLoading, setDisarmLoading] = useState(false);
  const [disarmError, setDisarmError] = useState<string | null>(null);

  const { address, isConnected, chainId } = useAccount();
  const { connect, isPending: isConnecting } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain } = useSwitchChain();

  const computedUnread =
    typeof unreadCount === "number"
      ? unreadCount
      : notifications.filter((n) => !n.read).length;

  const pageTitle = getRouteTitle(location.pathname);
  const isWrongChain = isConnected && chainId !== arcTestnet.id;

  const sseColor =
    sseStatus === "connected"
      ? "var(--auto)"
      : sseStatus === "connecting"
      ? "var(--gate)"
      : "var(--danger)";

  const sseLabel =
    sseStatus === "connected"
      ? "SSE Live"
      : sseStatus === "connecting"
      ? "SSE Connecting"
      : "SSE Offline";

  function handlePanicTrip() {
    if (isReadOnlyRole) return;
    const reason = window.prompt(
      "Trigger Emergency Circuit Breaker? Enter incident reason to halt all autonomous disbursals:",
      "Manual CFO Emergency Stop"
    );
    if (reason && reason.trim()) {
      tripCircuitBreaker(reason.trim());
    }
  }

  function openDisarmModal() {
    if (!canDisarmCircuitBreaker) return;
    setClearanceCode("");
    setDisarmError(null);
    setShowDisarmModal(true);
  }

  function closeDisarmModal() {
    if (disarmLoading) return;
    setShowDisarmModal(false);
    setClearanceCode("");
    setDisarmError(null);
  }

  async function handleDisarmSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canDisarmCircuitBreaker) return;
    const trimmed = clearanceCode.trim();
    if (!trimmed) {
      setDisarmError("Please enter the administrative clearance code.");
      return;
    }

    setDisarmLoading(true);
    setDisarmError(null);
    const res = await disarmCircuitBreaker(trimmed);
    setDisarmLoading(false);

    if (res.success === true) {
      setShowDisarmModal(false);
      setClearanceCode("");
      setDisarmError(null);
    } else {
      setDisarmError(res.error || "Invalid clearance code. Circuit breaker remains active.");
    }
  }

  return (
    <div style={{ position: "sticky", top: 0, zIndex: 25 }}>
      {/* Un-dismissible Red Emergency Circuit Breaker Banner */}
      {circuitBreakerTripped && (
        <div
          role="alert"
          style={{
            backgroundColor: "var(--danger)",
            color: "#ffffff",
            padding: "10px 20px",
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            fontSize: "var(--fs-0)",
            fontWeight: 600,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <OctagonAlert size={18} />
            <span>
              EMERGENCY CIRCUIT BREAKER TRIPPED — All autonomous disbursals and USYC sweeps are frozen.
              {circuitBreakerReason ? ` Reason: ${circuitBreakerReason}` : ""}
            </span>
          </div>
          <button
            type="button"
            disabled={!canDisarmCircuitBreaker}
            onClick={() => {
              if (!canDisarmCircuitBreaker) return;
              openDisarmModal();
            }}
            title={
              canDisarmCircuitBreaker
                ? "Disarm emergency circuit breaker and resume autonomous operations"
                : disarmDisabledTooltip
            }
            style={{
              backgroundColor: "#ffffff",
              color: "#8e1f19",
              border: "none",
              borderRadius: "var(--r-ctl)",
              padding: "5px 12px",
              fontWeight: 700,
              fontSize: "0.8rem",
              cursor: canDisarmCircuitBreaker ? "pointer" : "not-allowed",
              opacity: canDisarmCircuitBreaker ? 1 : 0.55,
            }}
          >
            Disarm & Resume Swarm
          </button>
        </div>
      )}

      {/* Main Header Bar */}
      <header
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          padding: "10px 20px",
          backgroundColor: "var(--surface)",
          borderBottom: "1px solid var(--rule)",
        }}
      >
        {/* Left: Mobile Hamburger + Company Switcher + Page Title */}
        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
          {onOpenMobileMenu && (
            <button
              type="button"
              onClick={onOpenMobileMenu}
              className="lg:hidden bz-btn"
              data-v="quiet"
              style={{ padding: "6px 8px" }}
              aria-label="Open navigation menu"
            >
              <Menu size={18} />
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              if (onOpenTenantSwitcher) {
                onOpenTenantSwitcher();
              } else {
                navigate("/select-company");
              }
            }}
            style={{
              background: "none",
              border: "none",
              padding: 0,
              cursor: "pointer",
              color: "var(--ink-3)",
              fontSize: "var(--fs-0)",
              fontWeight: 500,
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
            }}
            title="Switch Company / Entity"
          >
            <Building2 size={14} />
            <span>{company.name || "BizArc Treasury"}</span>
          </button>

          <span style={{ color: "var(--rule-strong)", fontSize: "var(--fs-0)" }}>/</span>

          <h2
            style={{
              margin: 0,
              fontSize: "var(--fs-1)",
              fontWeight: 600,
              color: "var(--ink)",
              fontFamily: "var(--font-sans)",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {pageTitle}
          </h2>
        </div>

        {/* Right: Command Palette, Telemetry Pills, Wallet, Theme, Bell, Quick Actions */}
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          {/* Ctrl+K Search Button */}
          {onOpenCommandPalette && (
            <button
              type="button"
              onClick={onOpenCommandPalette}
              className="bz-btn"
              data-v="quiet"
              style={{
                padding: "5px 10px",
                fontSize: "0.8rem",
                border: "1px solid var(--rule)",
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                color: "var(--ink-2)",
              }}
              title="Open Command Palette (Ctrl+K)"
            >
              <Search size={13} />
              <span className="hidden sm:inline">Search</span>
              <kbd
                style={{
                  fontSize: "0.7rem",
                  padding: "1px 5px",
                  borderRadius: 4,
                  backgroundColor: "var(--sunken)",
                  border: "1px solid var(--rule)",
                  fontFamily: "var(--font-hash)",
                }}
              >
                Ctrl K
              </kbd>
            </button>
          )}

          {/* LLM Status / Toggle (Simulation toggle permitted ONLY on seeded demo tenant) */}
          {llmSimulationAllowed ? (
            <button
              type="button"
              disabled={llmModeLoading || isReadOnlyRole}
              onClick={() => {
                if (isReadOnlyRole || llmModeLoading) return;
                void toggleLlmMode();
              }}
              title={
                isReadOnlyRole
                  ? readOnlyTooltip
                  : `Seeded Demo AI Swarm Mode: ${llmMode === "live" ? "Live" : "Simulated"} (click to switch to ${llmMode === "live" ? "Simulated" : "Live"})`
              }
              aria-label={`Toggle AI Swarm LLM inference mode (currently ${llmMode === "live" ? "Live" : "Simulated"})`}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                padding: "4px 9px",
                borderRadius: 999,
                border: `1px solid ${llmMode === "live" ? "var(--auto)" : "var(--rule)"}`,
                backgroundColor: "var(--paper)",
                fontSize: "0.74rem",
                fontWeight: 600,
                color: llmMode === "live" ? "var(--auto)" : "var(--ink-2)",
                cursor: isReadOnlyRole ? "not-allowed" : llmModeLoading ? "wait" : "pointer",
                opacity: llmModeLoading || isReadOnlyRole ? 0.55 : 1,
              }}
            >
              <Cpu size={12} />
              <span>
                {llmModeLoading
                  ? "LLM: Switching…"
                  : `LLM: ${llmMode === "live" ? "Live" : "Simulated"}`}
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => navigate("/agents")}
              title={
                llmConfigured
                  ? "AI Swarm running on Live LLM provider — click to manage provider settings"
                  : "Live LLM API key not configured — click to configure provider in AI Swarm Settings"
              }
              aria-label={llmConfigured ? "LLM: Live" : "LLM: Setup Required"}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                padding: "4px 9px",
                borderRadius: 999,
                border: `1px solid ${llmConfigured ? "var(--auto)" : "var(--gate)"}`,
                backgroundColor: "var(--paper)",
                fontSize: "0.74rem",
                fontWeight: 600,
                color: llmConfigured ? "var(--auto)" : "var(--gate)",
                cursor: "pointer",
              }}
            >
              <Cpu size={12} />
              <span>{llmConfigured ? "LLM: Live" : "LLM: Setup Required"}</span>
            </button>
          )}

          {/* Live SSE Connection Dot */}
          <span
            title={`Real-time event bridge: ${sseLabel}`}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              padding: "4px 8px",
              borderRadius: 999,
              border: "1px solid var(--rule)",
              backgroundColor: "var(--paper)",
              fontSize: "0.74rem",
              color: "var(--ink-2)",
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: "50%",
                backgroundColor: sseColor,
                display: "inline-block",
              }}
            />
            <span className="hidden md:inline">{sseLabel}</span>
          </span>

          {/* Arc Testnet Chain Badge + Wagmi Wallet Connect */}
          <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <Badge tone={isWrongChain ? "danger" : "liquid"} hollow>
              Arc 5042002
            </Badge>

            {isConnected && address ? (
              isWrongChain ? (
                <Button
                  variant="danger"
                  type="button"
                  style={{ padding: "5px 10px", fontSize: "0.78rem" }}
                  onClick={() => switchChain?.({ chainId: arcTestnet.id })}
                >
                  Switch to Arc
                </Button>
              ) : (
                <button
                  type="button"
                  onClick={() => disconnect()}
                  className="bz-btn"
                  data-v="secondary"
                  style={{
                    padding: "5px 10px",
                    fontSize: "0.78rem",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                  }}
                  title={`Connected: ${address} (click to disconnect)`}
                >
                  <Wallet size={13} />
                  <span className="bz-hash">
                    {address.slice(0, 6)}…{address.slice(-4)}
                  </span>
                </button>
              )
            ) : (
              <button
                type="button"
                disabled={isConnecting}
                onClick={() => connect({ connector: injected() })}
                className="bz-btn"
                data-v="secondary"
                style={{
                  padding: "5px 10px",
                  fontSize: "0.78rem",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                }}
              >
                <Wallet size={13} />
                <span>{isConnecting ? "Connecting…" : "Connect Wallet"}</span>
              </button>
            )}
          </div>

          {/* Quick Actions (when circuit breaker is not tripped) */}
          {!circuitBreakerTripped && (
            <div className="hidden xl:flex" style={{ alignItems: "center", gap: 6 }}>
              {onOpenTokenSwap && (
                <Button
                  variant="quiet"
                  disabled={isReadOnlyRole}
                  title={isReadOnlyRole ? readOnlyTooltip : "Open Token Swap"}
                  style={{ fontSize: "0.8rem", padding: "5px 10px" }}
                  onClick={() => {
                    if (isReadOnlyRole) return;
                    onOpenTokenSwap();
                  }}
                >
                  Swap
                </Button>
              )}

              {toMicro(safeToInvestTotal) > 0n && onOpenSweepModal && (
                <Button
                  variant="secondary"
                  disabled={isReadOnlyRole}
                  title={isReadOnlyRole ? readOnlyTooltip : "Sweep excess liquidity to USYC yield"}
                  style={{ fontSize: "0.8rem", padding: "5px 10px" }}
                  onClick={() => {
                    if (isReadOnlyRole) return;
                    onOpenSweepModal();
                  }}
                >
                  Sweep ({formatUsdc(safeToInvestTotal, { symbol: true })})
                </Button>
              )}

              {onOpenPayVendor && (
                <Button
                  variant="secondary"
                  disabled={isReadOnlyRole}
                  title={isReadOnlyRole ? readOnlyTooltip : "Pay a vendor"}
                  style={{ fontSize: "0.8rem", padding: "5px 10px" }}
                  onClick={() => {
                    if (isReadOnlyRole) return;
                    onOpenPayVendor();
                  }}
                >
                  Pay Vendor
                </Button>
              )}

              {onOpenAddBill && (
                <Button
                  variant="primary"
                  disabled={isReadOnlyRole}
                  title={isReadOnlyRole ? readOnlyTooltip : "Add a new bill or liability"}
                  style={{ fontSize: "0.8rem", padding: "5px 10px" }}
                  onClick={() => {
                    if (isReadOnlyRole) return;
                    onOpenAddBill();
                  }}
                >
                  + Bill
                </Button>
              )}
            </div>
          )}

          {/* Panic / Circuit Breaker Trigger */}
          {!circuitBreakerTripped && (
            <button
              type="button"
              disabled={isReadOnlyRole}
              onClick={() => {
                if (isReadOnlyRole) return;
                handlePanicTrip();
              }}
              className="bz-btn"
              data-v="quiet"
              style={{
                padding: "5px 8px",
                color: "var(--danger)",
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                fontSize: "0.78rem",
                cursor: isReadOnlyRole ? "not-allowed" : "pointer",
                opacity: isReadOnlyRole ? 0.45 : 1,
              }}
              title={isReadOnlyRole ? readOnlyTooltip : "Trigger Emergency Circuit Breaker"}
              aria-label="Trigger Emergency Circuit Breaker"
            >
              <ShieldAlert size={15} />
            </button>
          )}

          {/* Theme Toggle */}
          <button
            type="button"
            onClick={toggleTheme}
            className="bz-btn"
            data-v="quiet"
            style={{ padding: "5px 8px", display: "inline-flex", alignItems: "center" }}
            title={`Switch to ${theme === "light" ? "dark" : "light"} mode`}
            aria-label="Toggle color theme"
          >
            {theme === "light" ? <Moon size={15} /> : <Sun size={15} />}
          </button>

          {/* Notification Bell */}
          <button
            type="button"
            className="bz-btn"
            data-v="quiet"
            style={{
              padding: "5px 9px",
              position: "relative",
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
            }}
            onClick={onOpenNotifications}
            aria-label="Open notifications"
          >
            <Bell size={15} />
            {computedUnread > 0 && (
              <span
                style={{
                  background: "var(--danger)",
                  color: "#fff",
                  borderRadius: 10,
                  fontSize: "0.7rem",
                  padding: "1px 5px",
                  fontWeight: 700,
                  lineHeight: 1.2,
                }}
              >
                {computedUnread}
              </span>
            )}
          </button>
        </div>
      </header>

      {/* Circuit Breaker Disarm Clearance Modal */}
      {showDisarmModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="disarm-cb-title"
          onClick={closeDisarmModal}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 100,
            backgroundColor: "rgba(10, 16, 13, 0.55)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "min(440px, 100%)",
              backgroundColor: "var(--surface)",
              border: "1px solid var(--rule-strong)",
              borderRadius: "var(--r-panel)",
              padding: 20,
              boxShadow: "0 16px 40px rgba(0, 0, 0, 0.25)",
              display: "grid",
              gap: 14,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <KeyRound size={17} style={{ color: "var(--danger)" }} />
                <h3
                  id="disarm-cb-title"
                  style={{ margin: 0, fontSize: "var(--fs-2)", fontWeight: 700, color: "var(--ink)" }}
                >
                  Disarm Emergency Circuit Breaker
                </h3>
              </div>
              <button
                type="button"
                onClick={closeDisarmModal}
                disabled={disarmLoading}
                aria-label="Close disarm dialog"
                style={{
                  background: "none",
                  border: "none",
                  color: "var(--ink-3)",
                  cursor: disarmLoading ? "not-allowed" : "pointer",
                  padding: 4,
                }}
              >
                <X size={16} />
              </button>
            </div>

            <p style={{ margin: 0, fontSize: "var(--fs-0)", color: "var(--ink-2)", lineHeight: 1.45 }}>
              Enter the administrative clearance code to verify authorization and resume autonomous treasury operations.
            </p>

            <form onSubmit={handleDisarmSubmit} style={{ display: "grid", gap: 12 }}>
              <label style={{ display: "grid", gap: 6, fontSize: "0.82rem", fontWeight: 600, color: "var(--ink)" }}>
                <span>Administrative Clearance Code</span>
                <input
                  type="password"
                  value={clearanceCode}
                  onChange={(e) => {
                    setClearanceCode(e.target.value);
                    if (disarmError) setDisarmError(null);
                  }}
                  placeholder="Enter clearance code"
                  autoFocus
                  disabled={disarmLoading}
                  style={{
                    width: "100%",
                    padding: "8px 10px",
                    borderRadius: "var(--r-ctl)",
                    border: `1px solid ${disarmError ? "var(--danger)" : "var(--rule-strong)"}`,
                    backgroundColor: "var(--paper)",
                    color: "var(--ink)",
                    fontSize: "var(--fs-0)",
                    fontFamily: "var(--font-hash)",
                  }}
                />
              </label>

              {disarmError && (
                <div
                  role="alert"
                  style={{
                    padding: "8px 10px",
                    borderRadius: "var(--r-ctl)",
                    backgroundColor: "rgba(180, 35, 24, 0.1)",
                    border: "1px solid var(--danger)",
                    color: "var(--danger)",
                    fontSize: "0.8rem",
                    fontWeight: 500,
                  }}
                >
                  {disarmError}
                </div>
              )}

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
                <Button
                  type="button"
                  variant="quiet"
                  disabled={disarmLoading}
                  onClick={closeDisarmModal}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="danger"
                  disabled={!canDisarmCircuitBreaker || disarmLoading || !clearanceCode.trim()}
                  title={!canDisarmCircuitBreaker ? disarmDisabledTooltip : undefined}
                >
                  {disarmLoading ? "Verifying…" : "Verify & Disarm"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
