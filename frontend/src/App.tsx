/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { Component, useEffect, useState, type ErrorInfo, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { X } from "lucide-react";
import { useAuth } from "./context/AuthContext";
import { useTheme } from "./context/ThemeContext";
import { TreasuryProvider, useTreasury } from "./context/TreasuryContext";
import { Sidebar } from "./components/Sidebar";
import { TopHeader } from "./components/TopHeader";
import { CommandPalette } from "./components/CommandPalette";
import { NotificationDrawer } from "./components/NotificationDrawer";

// 4 Public Auth Views
import { LoginView } from "./views/LoginView";
import { SignupView } from "./views/SignupView";
import { AcceptInviteView } from "./views/AcceptInviteView";
import { SelectCompanyView } from "./views/SelectCompanyView";
import { VerifyEmailView } from "./views/VerifyEmailView";
import { ForgotPasswordView } from "./views/ForgotPasswordView";
import { ResetPasswordView } from "./views/ResetPasswordView";

// 11 Existing Authenticated Views
import { OverviewView } from "./views/OverviewView";
import { ApprovalsView } from "./views/ApprovalsView";
import { AccountsView } from "./views/AccountsView";
import { LiabilitiesView } from "./views/LiabilitiesView";
import { LedgerView } from "./views/LedgerView";
import { AgentsView } from "./views/AgentsView";
import { OnboardingView } from "./views/OnboardingView";
import { TeamView } from "./views/TeamView";
import { IntegrationsView } from "./views/IntegrationsView";
import { ApiKeysView } from "./views/ApiKeysView";
import { VendorsView } from "./views/VendorsView";
// Phase 1 Views (Treasury, Yield, Funding, Transfers, Onboarding)
import { AccountDetailView } from "./views/AccountDetailView";
import { YieldView } from "./views/YieldView";
import { FundingView } from "./views/FundingView";
import { TransfersView } from "./views/TransfersView";

// Phase 2 Views (Payables, Vendors, Payments)
import { BillDetailView } from "./views/BillDetailView";
import { PreflightRadarView } from "./views/PreflightRadarView";
import { InvoiceIntakeView } from "./views/InvoiceIntakeView";
import { PayVendorView } from "./views/PayVendorView";
import { PaymentsView } from "./views/PaymentsView";
import { VendorDetailView } from "./views/VendorDetailView";

// Phase 3 Views (Governance, Contracts & Audit)
import { PolicyCenterView } from "./views/PolicyCenterView";
import { ReadinessView } from "./views/ReadinessView";
import { ContractsAdminView } from "./views/ContractsAdminView";
import { EnforcerConsoleView } from "./views/EnforcerConsoleView";
import { AuditTrailView } from "./views/AuditTrailView";
import { TxWitnessView } from "./views/TxWitnessView";

// Phase 4 Views (Payment Rails & 14 Connectors)
import { ErpSyncView } from "./views/ErpSyncView";
import { PollingSchedulerView } from "./views/PollingSchedulerView";

// Phase 5 Views (AI Swarm & Operations)
import { CopilotView } from "./views/CopilotView";
import { ContextInspectorView } from "./views/ContextInspectorView";
import { KnowledgeBaseView } from "./views/KnowledgeBaseView";
import { WorkflowsView } from "./views/WorkflowsView";
import { OpsRuntimeView } from "./views/OpsRuntimeView";
import { WalletsConfigView } from "./views/WalletsConfigView";
import { SystemHealthView } from "./views/SystemHealthView";

// Phase 6 Views (Settings, Profile/MFA & Notifications)
import { CompanySettingsView } from "./views/CompanySettingsView";
import { ProfileSecurityView } from "./views/ProfileSecurityView";
import { NotificationsCenterView } from "./views/NotificationsCenterView";

// 11 Existing Interactive Modals
import { LiabilityDetailModal } from "./components/LiabilityDetailModal";
import { AddLiabilityModal } from "./components/AddLiabilityModal";
import { SweepModal } from "./components/SweepModal";
import { FundModal } from "./components/FundModal";
import { TransferModal } from "./components/TransferModal";
import { AccountConfigModal } from "./components/AccountConfigModal";
import { AuthModal } from "./components/AuthModal";
import { TenantSwitcherModal } from "./components/TenantSwitcherModal";
import { AdHocDisbursalModal } from "./components/AdHocDisbursalModal";
import { DisputeModal } from "./components/DisputeModal";
import { TokenSwapModal } from "./components/TokenSwapModal";

import { Button, Banner } from "./primitives";
import type * as T from "./types";

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error?: Error;
}

class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("ErrorBoundary caught an error:", error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div style={{ padding: 32, maxWidth: 640, margin: "40px auto", fontFamily: "var(--font-sans)" }}>
          <Banner tone="danger" title="An error occurred rendering this view">
            <p style={{ margin: "8px 0" }}>{this.state.error?.message || "Unknown error occurred"}</p>
            <Button onClick={() => window.location.reload()}>Reload Page</Button>
          </Banner>
        </div>
      );
    }
    return this.props.children;
  }
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { isAuthenticated, isLoading, demoMode } = useAuth();
  const { theme } = useTheme();
  const location = useLocation();

  if (isLoading) {
    return (
      <div
        className="bz"
        data-theme={theme}
        style={{
          minHeight: "100vh",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 14,
          backgroundColor: "var(--paper)",
          color: "var(--ink)",
        }}
      >
        <div
          style={{
            width: 32,
            height: 32,
            borderRadius: "50%",
            border: "3px solid var(--rule)",
            borderTopColor: "var(--liquid)",
            animation: "spin 0.8s linear infinite",
          }}
        />
        <div style={{ fontSize: "var(--fs-0)", color: "var(--ink-2)" }}>
          Verifying institutional session…
        </div>
        <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
      </div>
    );
  }

  if (!isAuthenticated && !demoMode) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  return <>{children}</>;
}

function AppShell() {
  const { theme } = useTheme();
  const { toasts, dismissToast } = useTreasury();

  // Shell overlays
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);

  // Interactive modals state
  const [inspectingLiability, setInspectingLiability] = useState<T.Liability | null>(null);
  const [showAddBillModal, setShowAddBillModal] = useState(false);
  const [showSweepModal, setShowSweepModal] = useState(false);
  const [showTransferModal, setShowTransferModal] = useState(false);
  const [fundingAccount, setFundingAccount] = useState<T.AccountDistribution | null>(null);
  const [configuringAccount, setConfiguringAccount] = useState<T.AccountDistribution | null | undefined>(undefined);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [showTenantSwitcherModal, setShowTenantSwitcherModal] = useState(false);
  const [showAdHocDisbursalModal, setShowAdHocDisbursalModal] = useState(false);
  const [disputingLiability, setDisputingLiability] = useState<T.Liability | null | undefined>(undefined);
  const [showTokenSwapModal, setShowTokenSwapModal] = useState(false);

  // Global Ctrl+K / Cmd+K shortcut
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandPaletteOpen((open) => !open);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="bz" data-theme={theme} style={{ display: "flex", minHeight: "100vh", backgroundColor: "var(--paper)" }}>
      {/* 10-Section Collapsible Navigation Sidebar */}
      <Sidebar
        isOpen={mobileMenuOpen}
        onClose={() => setMobileMenuOpen(false)}
        onOpenTenantSwitcher={() => setShowTenantSwitcherModal(true)}
        onOpenAuthModal={() => setShowAuthModal(true)}
      />

      {/* Main Viewport */}
      <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
        <TopHeader
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onOpenCommandPalette={() => setCommandPaletteOpen(true)}
          onOpenNotifications={() => setNotificationsOpen(true)}
          onOpenAddBill={() => setShowAddBillModal(true)}
          onOpenSweepModal={() => setShowSweepModal(true)}
          onOpenPayVendor={() => setShowAdHocDisbursalModal(true)}
          onOpenTokenSwap={() => setShowTokenSwapModal(true)}
          onOpenTenantSwitcher={() => setShowTenantSwitcherModal(true)}
        />

        <main style={{ flex: 1, padding: "24px 28px 64px", maxWidth: 1240, width: "100%", margin: "0 auto" }}>
          <Routes>
            {/* Section 1: Treasury (5 routes) */}
            <Route
              path="/"
              element={
                <OverviewView
                  onOpenLiability={(l) => setInspectingLiability(l)}
                  onOpenSweepModal={() => setShowSweepModal(true)}
                  onOpenFundModal={(a) => setFundingAccount(a)}
                />
              }
            />
            <Route
              path="/accounts"
              element={
                <AccountsView
                  onOpenFundModal={(a) => setFundingAccount(a)}
                  onOpenTransferModal={() => setShowTransferModal(true)}
                  onOpenCreateAccount={() => setConfiguringAccount(null)}
                  onOpenConfigAccount={(a) => setConfiguringAccount(a)}
                />
              }
            />
            <Route path="/accounts/:id" element={<AccountDetailView />} />
            <Route path="/yield" element={<YieldView />} />
            <Route path="/funding" element={<FundingView />} />
            <Route path="/transfers" element={<TransfersView />} />
            <Route path="/fx" element={<TransfersView />} />

            {/* Section 2: Payables (Bills, Radar, Intake, Pay-a-Vendor, Payments, Vendors) */}
            <Route
              path="/bills"
              element={
                <LiabilitiesView
                  onOpenLiability={(l) => setInspectingLiability(l)}
                  onOpenAddBill={() => setShowAddBillModal(true)}
                  onOpenDispute={(l) => setDisputingLiability(l || null)}
                />
              }
            />
            <Route path="/bills/:id" element={<BillDetailView />} />
            <Route path="/payables/radar" element={<PreflightRadarView />} />
            <Route path="/payables/intake" element={<InvoiceIntakeView />} />
            <Route path="/payables/pay" element={<PayVendorView />} />
            <Route path="/payments" element={<PaymentsView />} />
            <Route path="/vendors" element={<VendorsView />} />
            <Route path="/vendors/:id" element={<VendorDetailView />} />
            <Route path="/disputes" element={<Navigate to="/bills" replace />} />
            <Route path="/payroll" element={<Navigate to="/payables/pay" replace />} />
            <Route path="/subscriptions" element={<Navigate to="/payments" replace />} />

            {/* Legacy multi-rail screens route into the unified Circle payout history. */}
            <Route path="/rails" element={<Navigate to="/payments" replace />} />
            <Route path="/rails/fiat" element={<Navigate to="/rails" replace />} />
            <Route path="/rails/crypto" element={<Navigate to="/rails" replace />} />
            <Route path="/rails/disbursals" element={<Navigate to="/rails" replace />} />

            {/* Section 4: Governance (Phase 3) */}
            <Route path="/approvals" element={<ApprovalsView />} />
            <Route path="/policies" element={<PolicyCenterView />} />
            <Route path="/governance/readiness" element={<ReadinessView />} />
            <Route path="/circuit-breaker" element={<Navigate to="/governance/readiness" replace />} />
            <Route path="/governance/contracts" element={<ContractsAdminView />} />
            <Route path="/governance/enforcer" element={<EnforcerConsoleView />} />

            {/* Section 5: Audit (Phase 3) */}
            <Route path="/audit/journal" element={<LedgerView />} />
            <Route path="/ledger" element={<LedgerView />} />
            <Route path="/audit/trail" element={<AuditTrailView />} />
            <Route path="/audit-log" element={<Navigate to="/audit/trail" replace />} />
            <Route path="/audit/verify-tx" element={<TxWitnessView />} />

            {/* Section 6: AI Swarm (Phase 5) */}
            <Route path="/agents" element={<AgentsView />} />
            <Route path="/swarm/copilot" element={<CopilotView />} />
            <Route path="/swarm/context" element={<ContextInspectorView />} />
            <Route path="/swarm/knowledge" element={<KnowledgeBaseView />} />
            <Route path="/swarm/workflows" element={<WorkflowsView />} />
            <Route path="/agents/telemetry" element={<Navigate to="/swarm/context" replace />} />
            <Route path="/agents/discovery" element={<Navigate to="/swarm/knowledge" replace />} />
            <Route path="/agents/prompts" element={<Navigate to="/agents" replace />} />

            {/* Section 7: Integrations (Phase 4) */}
            <Route path="/integrations" element={<IntegrationsView />} />
            <Route path="/integrations/erp" element={<ErpSyncView />} />
            <Route path="/integrations/polling" element={<PollingSchedulerView />} />

            {/* Section 8: Operations (Phase 5) */}
            <Route path="/ops/runtime" element={<OpsRuntimeView />} />
            <Route path="/ops/wallets" element={<WalletsConfigView />} />
            <Route path="/ops/health" element={<SystemHealthView />} />
            <Route path="/ops/shortfalls" element={<Navigate to="/payables/radar" replace />} />
            <Route path="/ops/state-machine" element={<Navigate to="/swarm/workflows" replace />} />

            {/* Section 9: Settings & Notifications (5 routes) */}
            <Route path="/settings/team" element={<TeamView />} />
            <Route path="/settings/api-keys" element={<ApiKeysView />} />
            <Route path="/settings/company" element={<CompanySettingsView />} />
            <Route path="/settings/profile" element={<ProfileSecurityView />} />
            <Route path="/notifications" element={<NotificationsCenterView />} />

            {/* Section 10: Onboarding Wizard (1 route) */}
            <Route path="/onboarding" element={<OnboardingView />} />

            {/* Catch-all inside authenticated shell -> redirect to Overview */}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
      </div>

      {/* Command Palette (Ctrl+K / Cmd+K) */}
      <CommandPalette
        isOpen={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        onOpenAddBill={() => setShowAddBillModal(true)}
        onOpenSweepModal={() => setShowSweepModal(true)}
        onOpenPayVendor={() => setShowAdHocDisbursalModal(true)}
        onOpenTokenSwap={() => setShowTokenSwapModal(true)}
        onOpenTenantSwitcher={() => setShowTenantSwitcherModal(true)}
      />

      {/* Slide-Over Notification Drawer */}
      <NotificationDrawer
        isOpen={notificationsOpen}
        onClose={() => setNotificationsOpen(false)}
      />

      {/* Live SSE Toast Stack (bottom-right) */}
      {toasts && toasts.length > 0 && (
        <div
          aria-live="polite"
          style={{
            position: "fixed",
            right: 20,
            bottom: 20,
            zIndex: 95,
            display: "grid",
            gap: 10,
            width: "min(360px, calc(100vw - 32px))",
          }}
        >
          {toasts.map((toast: any) => {
            const toneVar = toast.tone ? `var(--${toast.tone})` : "var(--liquid)";
            return (
              <div
                key={toast.id}
                style={{
                  backgroundColor: "var(--surface)",
                  border: "1px solid var(--rule-strong)",
                  borderLeft: `4px solid ${toneVar}`,
                  borderRadius: "var(--r-panel)",
                  padding: "12px 14px",
                  boxShadow: "0 10px 28px rgba(0, 0, 0, 0.18)",
                  display: "flex",
                  alignItems: "flex-start",
                  justifyContent: "space-between",
                  gap: 10,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <strong style={{ display: "block", fontSize: "var(--fs-0)", color: "var(--ink)" }}>
                    {toast.title}
                  </strong>
                  {toast.body && (
                    <p style={{ margin: "3px 0 0", fontSize: "0.78rem", color: "var(--ink-2)", lineHeight: 1.4 }}>
                      {toast.body}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => dismissToast?.(toast.id)}
                  aria-label="Dismiss notification"
                  style={{
                    background: "none",
                    border: "none",
                    color: "var(--ink-3)",
                    cursor: "pointer",
                    padding: 2,
                    flexShrink: 0,
                  }}
                >
                  <X size={14} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* 11 Interactive Modals */}
      {inspectingLiability && (
        <LiabilityDetailModal
          liability={inspectingLiability}
          onClose={() => setInspectingLiability(null)}
        />
      )}

      {showAddBillModal && (
        <AddLiabilityModal onClose={() => setShowAddBillModal(false)} />
      )}

      {showSweepModal && (
        <SweepModal onClose={() => setShowSweepModal(false)} />
      )}

      {fundingAccount && (
        <FundModal account={fundingAccount} onClose={() => setFundingAccount(null)} />
      )}

      {showTransferModal && (
        <TransferModal onClose={() => setShowTransferModal(false)} />
      )}

      {configuringAccount !== undefined && (
        <AccountConfigModal
          account={configuringAccount}
          onClose={() => setConfiguringAccount(undefined)}
          onSaved={() => setConfiguringAccount(undefined)}
        />
      )}

      {showAuthModal && (
        <AuthModal onClose={() => setShowAuthModal(false)} />
      )}

      {showTenantSwitcherModal && (
        <TenantSwitcherModal onClose={() => setShowTenantSwitcherModal(false)} />
      )}

      {showAdHocDisbursalModal && (
        <AdHocDisbursalModal onClose={() => setShowAdHocDisbursalModal(false)} />
      )}

      {disputingLiability !== undefined && (
        <DisputeModal
          liability={disputingLiability}
          onClose={() => setDisputingLiability(undefined)}
        />
      )}

      {showTokenSwapModal && (
        <TokenSwapModal onClose={() => setShowTokenSwapModal(false)} />
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <Routes>
        {/* Public Auth Routes */}
        <Route path="/login" element={<LoginView />} />
        <Route path="/signup" element={<SignupView />} />
        <Route path="/verify-email" element={<VerifyEmailView />} />
        <Route path="/forgot-password" element={<ForgotPasswordView />} />
        <Route path="/reset-password" element={<ResetPasswordView />} />
        <Route path="/accept-invite" element={<AcceptInviteView />} />
        <Route path="/select-company" element={<SelectCompanyView />} />

        {/* 35 Authenticated Routes + Catch-All inside RequireAuth + TreasuryProvider */}
        <Route
          path="/*"
          element={
            <RequireAuth>
              <TreasuryProvider>
                <AppShell />
              </TreasuryProvider>
            </RequireAuth>
          }
        />
      </Routes>
    </ErrorBoundary>
  );
}
