import React, { useState } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import {
  ChevronDown,
  ChevronRight,
  LogOut,
  Building2,
  X,
  ShieldAlert,
  CheckCircle2,
  AlertTriangle,
} from "lucide-react";
import { useTreasury } from "../context/TreasuryContext";
import { useAuth } from "../context/AuthContext";
import { Badge, CopyChip } from "../primitives";

export interface SidebarProps {
  isOpen?: boolean;
  onClose?: () => void;
  onOpenTenantSwitcher?: () => void;
  onOpenAuthModal?: () => void;
}

interface NavRouteItem {
  to: string;
  label: string;
  end?: boolean;
  permission?: string | string[];
  badge?: { text: string | number; tone: "gate" | "danger" | "auto" | "info" | "liquid" } | null;
}

interface NavSection {
  id: string;
  title: string;
  items: NavRouteItem[];
}

export function Sidebar({
  isOpen = false,
  onClose,
  onOpenTenantSwitcher,
  onOpenAuthModal,
}: SidebarProps) {
  const navigate = useNavigate();
  const {
    pendingSprs,
    liabilities,
    isChainTampered,
    circuitBreakerTripped,
    hasShortfalls,
    currentUser,
    company,
  } = useTreasury();
  const { user, role, permissions, demoMode, can, logout } = useAuth();

  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const overdueCount = liabilities.filter((l) => l.isOverdue && l.status !== "SETTLED").length;
  const pendingCount = pendingSprs.length;

  const displayUserName =
    (user as any)?.fullName || (user as any)?.name || currentUser.name || "Signed-in User";
  const resolvedRole = (role || currentUser.role || "").trim().toUpperCase();
  const displayRole = resolvedRole || (demoMode ? "CFO" : "UNASSIGNED");

  function isVisible(permission?: string | string[]): boolean {
    if (!permission) return true;
    if (demoMode) return true;
    if (!resolvedRole) return false;
    if (
      resolvedRole === "OWNER" ||
      resolvedRole === "CFO" ||
      resolvedRole === "ADMIN" ||
      resolvedRole === "MASTER_ADMIN"
    ) {
      return true;
    }
    if (!permissions || permissions.length === 0) return false;
    return can(permission);
  }

  const sections: NavSection[] = [
    {
      id: "treasury",
      title: "Treasury",
      items: [
        { to: "/", label: "Overview", end: true },
        { to: "/accounts", label: "Accounts" },
        { to: "/yield", label: "Yield Machine" },
        { to: "/funding", label: "Funding & Wires" },
        { to: "/fx", label: "FX & Swaps" },
      ],
    },
    {
      id: "payables",
      title: "Payables",
      items: [
        {
          to: "/bills",
          label: "Bills & Liabilities",
          badge: overdueCount > 0 ? { text: overdueCount, tone: "danger" } : null,
        },
        { to: "/payables/radar", label: "48h Pre-Flight Radar" },
        { to: "/payables/intake", label: "Invoice Intake" },
        { to: "/payables/pay", label: "Pay a Vendor" },
        { to: "/payments", label: "Payments & Payouts" },
        { to: "/vendors", label: "Vendors" },
      ],
    },
    {
      id: "rails",
      title: "Payment Rails",
      items: [
        { to: "/rails", label: "Payment Rails Hub" },
      ],
    },
    {
      id: "governance",
      title: "Governance",
      items: [
        {
          to: "/approvals",
          label: "Approvals Queue",
          permission: ["SPRS_DECIDE", "SPRS_SIGN", "AUDIT_READ"],
          badge: pendingCount > 0 ? { text: pendingCount, tone: "gate" } : null,
        },
        { to: "/policies", label: "Policy Center", permission: ["POLICY_MANAGE", "TREASURY_MUTATE", "AUDIT_READ"] },
        {
          to: "/governance/readiness",
          label: "Readiness & Breaker",
          permission: ["POLICY_MANAGE", "AUDIT_READ"],
          badge: circuitBreakerTripped ? { text: "TRIPPED", tone: "danger" } : null,
        },
        { to: "/governance/contracts", label: "Smart Contracts", permission: ["POLICY_MANAGE", "AUDIT_READ"] },
        { to: "/governance/enforcer", label: "Enforcer Console", permission: ["POLICY_MANAGE", "AUDIT_READ"] },
      ],
    },
    {
      id: "audit",
      title: "Audit",
      items: [
        {
          to: "/audit/journal",
          label: "Cryptographic Ledger",
          permission: ["LEDGER_READ", "AUDIT_READ"],
          badge: isChainTampered ? { text: "ALERT", tone: "danger" } : null,
        },
        { to: "/audit/trail", label: "Audit Trail", permission: ["AUDIT_READ"] },
        { to: "/audit/verify-tx", label: "Tx Witness Verifier", permission: ["AUDIT_READ"] },
      ],
    },
    {
      id: "ai-swarm",
      title: "AI Swarm",
      items: [
        { to: "/agents", label: "Swarm Command Center" },
        { to: "/swarm/copilot", label: "Copilot & Task Runner" },
        { to: "/swarm/context", label: "Context & Memory" },
        { to: "/swarm/knowledge", label: "Knowledge Base" },
        { to: "/swarm/workflows", label: "Workflow Runs" },
      ],
    },
    {
      id: "integrations",
      title: "Integrations",
      items: [
        { to: "/integrations", label: "14 Connectors Studio" },
        { to: "/integrations/erp", label: "ERP Sync" },
        { to: "/integrations/polling", label: "Polling Scheduler" },
      ],
    },
    {
      id: "operations",
      title: "Operations",
      items: [
        { to: "/ops/runtime", label: "Runtime & Daemon" },
        { to: "/ops/wallets", label: "Wallets & Signing" },
        { to: "/ops/health", label: "System Health" },
      ],
    },
    {
      id: "settings",
      title: "Settings",
      items: [
        { to: "/settings/company", label: "Company Profile", permission: ["TENANT_MANAGE", "TEAM_MANAGE"] },
        { to: "/settings/team", label: "Team & RBAC", permission: ["TEAM_MANAGE", "TENANT_MANAGE"] },
        { to: "/settings/api-keys", label: "API Keys", permission: ["API_KEYS_MANAGE", "TENANT_MANAGE"] },
        { to: "/settings/profile", label: "Profile & Security" },
        { to: "/notifications", label: "Notifications" },
      ],
    },
    {
      id: "onboarding",
      title: "Onboarding Wizard",
      items: [{ to: "/onboarding", label: "Setup Wizard" }],
    },
  ];

  function toggleSection(id: string) {
    setCollapsed((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  async function handleLogout() {
    await logout();
    navigate("/login", { replace: true });
  }

  const sidebarContent = (
    <aside
      style={{
        width: 264,
        backgroundColor: "var(--surface)",
        borderRight: "1px solid var(--rule)",
        display: "flex",
        flexDirection: "column",
        flexShrink: 0,
        height: "100vh",
        position: "sticky",
        top: 0,
      }}
    >
      {/* Brand Header */}
      <div
        style={{
          padding: "16px 14px 14px",
          borderBottom: "1px solid var(--rule)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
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
              display: "flex",
              alignItems: "center",
              gap: 8,
              flex: 1,
              minWidth: 0,
              background: "none",
              border: "none",
              padding: 0,
              cursor: "pointer",
              textAlign: "left",
            }}
            title="Switch organization or entity"
          >
            <div
              style={{
                width: 26,
                height: 26,
                borderRadius: 5,
                backgroundColor: "var(--ink)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "var(--paper)",
                fontFamily: "var(--font-figure)",
                fontWeight: 700,
                fontSize: "1rem",
                flexShrink: 0,
              }}
            >
              {(company.name || "B").charAt(0)}
            </div>
            <span
              style={{
                font: "700 var(--fs-1) var(--font-figure)",
                letterSpacing: "-0.02em",
                color: "var(--ink)",
                flex: 1,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {company.name || "BizArc Treasury"}
            </span>
            <ChevronDown size={14} style={{ color: "var(--ink-3)", flexShrink: 0 }} />
          </button>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="lg:hidden"
              aria-label="Close navigation menu"
              style={{
                background: "none",
                border: "none",
                color: "var(--ink-3)",
                cursor: "pointer",
                padding: 4,
              }}
            >
              <X size={18} />
            </button>
          )}
        </div>

        <div
          style={{
            fontSize: "0.75rem",
            color: "var(--ink-3)",
            marginTop: 4,
            display: "flex",
            alignItems: "center",
            gap: 6,
          }}
        >
          <span>{company.jurisdiction}</span>
          <span>·</span>
          <span>{company.network}</span>
        </div>

        {circuitBreakerTripped && (
          <div style={{ marginTop: 8, display: "flex", alignItems: "center", gap: 6 }}>
            <Badge tone="danger">
              <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                <ShieldAlert size={12} />
                <span>EMERGENCY STOP ON</span>
              </span>
            </Badge>
          </div>
        )}
      </div>

      {/* 10 Collapsible Navigation Sections */}
      <nav aria-label="Primary Treasury Navigation" style={{ padding: "10px 8px", flex: 1, overflowY: "auto" }}>
        <div style={{ display: "grid", gap: 10 }}>
          {sections.map((section) => {
            const visibleItems = section.items.filter((item) => isVisible(item.permission));
            if (visibleItems.length === 0) return null;
            const isCollapsed = Boolean(collapsed[section.id]);

            return (
              <div key={section.id}>
                <button
                  type="button"
                  onClick={() => toggleSection(section.id)}
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "4px 8px",
                    background: "none",
                    border: "none",
                    cursor: "pointer",
                    color: "var(--ink-3)",
                    fontSize: "0.7rem",
                    fontWeight: 700,
                    textTransform: "uppercase",
                    letterSpacing: "0.06em",
                  }}
                >
                  <span>{section.title}</span>
                  {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                </button>

                {!isCollapsed && (
                  <ul style={{ listStyle: "none", margin: "2px 0 0", padding: 0, display: "grid", gap: 1 }}>
                    {visibleItems.map((item) => (
                      <li key={item.to}>
                        <NavLink
                          to={item.to}
                          end={item.end}
                          onClick={() => onClose?.()}
                          style={({ isActive }) => ({
                            width: "100%",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                            padding: "7px 10px",
                            borderRadius: "var(--r-ctl)",
                            textDecoration: "none",
                            backgroundColor: isActive ? "var(--sunken)" : "transparent",
                            color: isActive ? "var(--ink)" : "var(--ink-2)",
                            fontWeight: isActive ? 600 : 500,
                            fontSize: "var(--fs-0)",
                            fontFamily: "var(--font-sans)",
                            transition: "background 0.12s var(--ease)",
                          })}
                        >
                          <span
                            style={{
                              whiteSpace: "nowrap",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                            }}
                          >
                            {item.label}
                          </span>
                          {item.badge && (
                            <Badge tone={item.badge.tone}>{item.badge.text}</Badge>
                          )}
                        </NavLink>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>

        {/* Solvency Invariant Anchor Box */}
        <div
          style={{
            margin: "18px 4px 8px",
            padding: 10,
            borderRadius: "var(--r-ctl)",
            border: "1px solid var(--rule)",
            backgroundColor: "var(--paper)",
            fontSize: "0.75rem",
          }}
        >
          <strong style={{ display: "block", color: "var(--ink)", marginBottom: 2 }}>
            Solvency Invariant
          </strong>
          <div style={{ color: "var(--ink-2)", fontVariantNumeric: "tabular-nums" }}>
            B_E = B_L + B_Y
          </div>
          <div
            style={{
              marginTop: 5,
              display: "flex",
              alignItems: "center",
              gap: 5,
              color: isChainTampered ? "var(--danger)" : "var(--auto)",
              fontWeight: 600,
            }}
          >
            {isChainTampered ? <AlertTriangle size={13} /> : <CheckCircle2 size={13} />}
            <span>{isChainTampered ? "Chain Tampered" : "Invariant Verified"}</span>
          </div>
        </div>
      </nav>

      {/* Footer: Current User, Role Badge, Company Switcher & Logout */}
      <div
        style={{
          padding: "12px 14px",
          borderTop: "1px solid var(--rule)",
          backgroundColor: "var(--surface)",
          display: "grid",
          gap: 8,
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <div
            onClick={onOpenAuthModal}
            style={{ cursor: onOpenAuthModal ? "pointer" : "default", minWidth: 0 }}
            title="Switch persona or inspect wallet session"
          >
            <div
              style={{
                fontWeight: 600,
                fontSize: "var(--fs-0)",
                color: "var(--ink)",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {displayUserName}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 2 }}>
              <Badge tone="info" hollow>
                {displayRole}
              </Badge>
              {demoMode && (
                <Badge tone="gate" hollow>
                  DEMO
                </Badge>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={handleLogout}
            className="bz-btn"
            data-v="quiet"
            style={{ padding: "5px 8px", display: "inline-flex", alignItems: "center", gap: 4, fontSize: "0.78rem" }}
            title="Sign out"
            aria-label="Sign out"
          >
            <LogOut size={14} />
            <span>Logout</span>
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
          <button
            type="button"
            onClick={() => navigate("/select-company")}
            className="bz-btn"
            data-v="quiet"
            style={{
              padding: "4px 8px",
              fontSize: "0.75rem",
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              width: "100%",
              justifyContent: "center",
              border: "1px solid var(--rule)",
            }}
          >
            <Building2 size={13} />
            <span>Switch Company</span>
          </button>
        </div>

        {currentUser.approverWallet && (
          <div style={{ display: "flex", alignItems: "center", gap: 4, fontSize: "0.72rem" }}>
            <span className="bz-faint">Signer:</span>
            <CopyChip value={currentUser.approverWallet} label="approver wallet" />
          </div>
        )}
      </div>
    </aside>
  );

  return (
    <>
      {/* Desktop Sticky Sidebar */}
      <div className="hidden lg:block" style={{ flexShrink: 0 }}>
        {sidebarContent}
      </div>

      {/* Mobile / Tablet Slide-Over Drawer */}
      {isOpen && (
        <div
          className="lg:hidden"
          onClick={onClose}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 80,
            backgroundColor: "rgba(10, 16, 13, 0.5)",
            display: "flex",
          }}
        >
          <div onClick={(e) => e.stopPropagation()} style={{ height: "100vh" }}>
            {sidebarContent}
          </div>
        </div>
      )}
    </>
  );
}
