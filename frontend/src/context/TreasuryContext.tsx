import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import * as T from "../types";
import { treasuryApi } from "../api/treasuryApi";
import { apiRequest } from "../api/httpClient";
import { useSseBridge, type SseNotification, type SseStatus } from "../api/sseBridge";
import { useTheme } from "./ThemeContext";
import { useAuth } from "./AuthContext";
import { toMicro, fromMicro, sumUsdc, isUsdc } from "../money";

export interface TreasuryContextType {
  theme: "light" | "dark";
  setTheme: (t: "light" | "dark") => void;
  toggleTheme: () => void;
  activeView: string;
  setActiveView: (view: string) => void;

  company: T.Company;
  setCompany: (c: T.Company) => void;
  currentUser: T.Member;
  setCurrentUser: (m: T.Member) => void;
  switchUser: (m: T.Member) => void;
  switchCompany: (companyId: string) => Promise<void>;

  // Accounts & Balances
  accounts: T.AccountDistribution[];
  totalLiquid: string;
  totalInvested: string;
  totalEffective: string;
  safeToInvestTotal: string;

  // Liabilities
  liabilities: T.Liability[];
  addLiability: (liability: Omit<T.Liability, "liabilityId">) => void;
  updateLiabilityStatus: (id: string, status: T.LiabilityStatus) => void;
  payLiability: (id: string) => Promise<void>;
  disputeLiability: (id: string, reason?: string) => Promise<void>;

  // SPRS (Human Approval Gates)
  pendingSprs: T.PermissionRequest[];
  decidedSprs: T.PermissionRequest[];
  decideSpr: (
    requestId: string,
    decision: "APPROVE" | "CANCEL_WITH_INSTRUCTIONS",
    memo?: string,
    adminSignature?: string
  ) => Promise<void>;

  // Journal & Cryptographic Audit
  journal: T.JournalVoucher[];
  isChainTampered: boolean;
  toggleChainTamper: () => void;
  appendJournalVoucher: (
    voucher: Omit<T.JournalVoucher, "sequenceId" | "previousHash" | "currentHash">
  ) => void;

  // Circuit Breaker
  circuitBreakerTripped: boolean;
  circuitBreakerReason?: string;
  tripCircuitBreaker: (reason: string) => Promise<void>;
  disarmCircuitBreaker: (clearanceCode: string) => Promise<{ success: boolean; error?: string }>;
  resetCircuitBreaker: (clearanceCode?: string) => Promise<void>;

  // Swarm & Yield Operations
  sweepExcessLiquidity: (accountId: string, amountUsdc: string) => Promise<void>;
  recallLiquidity: (accountId: string, amountUsdc: string) => Promise<void>;
  yieldAprPct: string | null;

  // Notifications, Live Toasts & Audit Log
  notifications: T.AppNotification[];
  unreadCount: number;
  markNotificationRead: (id: string) => void;
  markAllNotificationsRead: () => void;
  toasts: SseNotification[];
  dismissToast: (id: string) => void;
  auditEvents: T.AuditEvent[];

  // Live SSE, API Errors & Runtime Telemetry
  sseStatus: SseStatus;
  llmMode: "live" | "simulated";
  llmSimulationAllowed: boolean;
  llmConfigured: boolean;
  llmModeLoading: boolean;
  toggleLlmMode: () => Promise<{ success: boolean; error?: string }>;
  apiError: string | null;
  clearApiError: () => void;
  isLoadingData: boolean;

  // Onboarding Wizard Session
  wizardStep: number;
  setWizardStep: (step: number) => void;
  wizardCompleted: number[];
  completeWizardStep: (step: number) => void;

  // Shortfalls & Live Backend Sync
  shortfalls: any[];
  hasShortfalls: boolean;
  isLiveBackend: boolean;
  refreshData: () => Promise<void>;
  runShortfallRebalance: () => Promise<void>;
  createAccount: (data: any) => Promise<void>;
  updateAccountPolicy: (accountId: string, data: any) => Promise<void>;
  fundAccount: (accountId: string, amountUsdc: string, method?: string) => Promise<void>;
}

export type TreasuryContextValue = TreasuryContextType;

const TreasuryContext = createContext<TreasuryContextType | null>(null);

const EMPTY_COMPANY: T.Company = {
  companyId: "",
  name: "",
  legalName: "",
  taxId: "",
  jurisdiction: "",
  reportingCurrency: "USDC",
  activationStatus: "PENDING_ACTIVATION",
  network: "Arc Testnet",
};

const EMPTY_USER: T.Member = {
  userId: "",
  name: "",
  email: "",
  role: "VIEWER",
  status: "ACTIVE",
  emailVerified: false,
  mfaEnabled: false,
};

function mapRoleToMemberRole(role?: string): T.Member["role"] {
  const upper = (role || "").toUpperCase();
  switch (upper) {
    case "OWNER":
    case "CFO":
    case "ADMIN":
    case "TREASURY_OFFICER":
    case "AP_SPECIALIST":
    case "APPROVER":
    case "OPERATOR":
    case "AUDITOR":
    case "VIEWER":
      return upper;
    default:
      return "VIEWER";
  }
}

function parseLlmModeResponse(res: any): "live" | "simulated" | null {
  if (!res || typeof res !== "object") return null;
  const payload = res?.config ?? res?.data?.config ?? res?.data ?? res;

  const rawMode = payload?.mode ?? res?.mode ?? payload?.llmMode ?? res?.llmMode;
  if (typeof rawMode === "string") {
    const upper = rawMode.trim().toUpperCase();
    if (upper === "LIVE") return "live";
    if (upper === "SIMULATED" || upper === "SIMULATION") return "simulated";
  }

  const liveBool = payload?.live ?? payload?.liveMode ?? res?.live ?? res?.liveMode;
  if (typeof liveBool === "boolean") {
    return liveBool ? "live" : "simulated";
  }

  const simBool = payload?.simulated ?? res?.simulated;
  if (typeof simBool === "boolean") {
    return simBool ? "simulated" : "live";
  }

  return null;
}

function toUsdcStr(val: unknown): string {
  if (val === undefined || val === null || val === "") return "0.000000";
  if (typeof val === "number") {
    return Number.isFinite(val) ? val.toFixed(6) : "0.000000";
  }
  const s = String(val).trim();
  if (isUsdc(s)) return s;
  const n = Number(s);
  return Number.isFinite(n) ? n.toFixed(6) : "0.000000";
}

function formatYieldRate(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s) return null;
  if (s.includes("%")) return s;
  const n = Number(s);
  if (!Number.isFinite(n)) return s;
  const pct = n > 0 && n < 1 ? n * 100 : n;
  return `${pct.toFixed(2)}%`;
}

function normalizeAccountDistribution(raw: any): T.AccountDistribution {
  const liquidUsdc = toUsdcStr(raw.liquidUsdc ?? raw.liquid_usdc);
  const investedUsyc = toUsdcStr(raw.investedUsyc ?? raw.invested_usyc ?? raw.investedUsdc);
  const totalEffectiveUsdc =
    raw.totalEffectiveUsdc !== undefined || raw.total_effective_usdc !== undefined
      ? toUsdcStr(raw.totalEffectiveUsdc ?? raw.total_effective_usdc)
      : fromMicro(toMicro(liquidUsdc) + toMicro(investedUsyc));

  return {
    accountId: String(raw.accountId ?? raw.account_id ?? ""),
    name: String(raw.name ?? raw.accountName ?? raw.accountId ?? raw.account_id ?? "Account"),
    role: (raw.role ?? "OPERATING") as T.AccountRole,
    chain: String(raw.chain ?? "Arc Testnet"),
    address: (raw.address ?? raw.walletAddress ?? raw.wallet_address ?? "0x0000000000000000000000000000000000000000") as T.Hex,
    liquidUsdc,
    investedUsyc,
    totalEffectiveUsdc,
    committedLiabilities30dUsdc: toUsdcStr(
      raw.committedLiabilities30dUsdc ?? raw.committed_liabilities_30d_usdc
    ),
    protectedReserveUsdc: toUsdcStr(
      raw.protectedReserveUsdc ?? raw.protected_reserve_usdc
    ),
    freeCapitalUsdc: toUsdcStr(raw.freeCapitalUsdc ?? raw.free_capital_usdc),
    safeToInvestUsdc: toUsdcStr(raw.safeToInvestUsdc ?? raw.safe_to_invest_usdc),
    excludeFromWaterfall: Boolean(
      raw.excludeFromWaterfall ?? raw.exclude_from_waterfall ?? false
    ),
    isActive: raw.isActive !== undefined ? Boolean(raw.isActive) : raw.is_active !== undefined ? Boolean(raw.is_active) : true,
    authorizedCategories: Array.isArray(raw.authorizedCategories)
      ? raw.authorizedCategories
      : Array.isArray(raw.authorized_categories)
      ? raw.authorized_categories
      : [],
  };
}

function normalizeLiability(raw: any): T.Liability {
  const dueDateRaw = raw.dueDate ?? raw.due_date ?? "";
  const parsedDue = dueDateRaw ? new Date(dueDateRaw) : null;
  const dueDateIso =
    parsedDue && !Number.isNaN(parsedDue.getTime())
      ? parsedDue.toISOString()
      : new Date().toISOString();
  const status = (raw.status ?? "SCHEDULED") as T.LiabilityStatus;
  const isOverdue =
    typeof raw.isOverdue === "boolean"
      ? raw.isOverdue
      : (status === "SCHEDULED" || status === "AWAITING_APPROVAL") &&
        parsedDue !== null &&
        !Number.isNaN(parsedDue.getTime()) &&
        parsedDue.getTime() < Date.now();
  const rail = (raw.rail ?? raw.preferredPaymentRail ?? raw.preferred_payment_rail) as
    | T.PaymentRail
    | undefined;

  return {
    liabilityId: String(raw.liabilityId ?? raw.liability_id ?? raw.id ?? ""),
    accountId: String(raw.accountId ?? raw.account_id ?? ""),
    vendorId: String(raw.vendorId ?? raw.vendor_id ?? ""),
    title: String(raw.title ?? "Untitled Liability"),
    category: (raw.category ?? "GENERAL_OPERATIONS") as T.LiabilityCategory,
    amountUsdc: toUsdcStr(raw.amountUsdc ?? raw.amount_usdc),
    dueDate: dueDateIso,
    status,
    payoutAddress: String(raw.payoutAddress ?? raw.payout_address ?? ""),
    isOverdue,
    ...(rail ? { rail } : {}),
  };
}

const VALID_NOTIFICATION_TONES = new Set<T.AppNotification["tone"]>([
  "neutral",
  "auto",
  "gate",
  "danger",
  "info",
  "liquid",
  "invested",
]);

function normalizeAppNotification(raw: any, index: number): T.AppNotification {
  const rawTone = typeof raw?.tone === "string" ? raw.tone.trim().toLowerCase() : "";
  const severity = typeof raw?.severity === "string" ? raw.severity.trim().toUpperCase() : "";
  let tone: T.AppNotification["tone"] = "info";
  if (VALID_NOTIFICATION_TONES.has(rawTone as T.AppNotification["tone"])) {
    tone = rawTone as T.AppNotification["tone"];
  } else if (severity === "CRITICAL") {
    tone = "danger";
  } else if (severity === "HIGH") {
    tone = "gate";
  }

  const parsedDate = raw?.createdAt ? new Date(raw.createdAt) : null;
  const createdAt =
    parsedDate && !Number.isNaN(parsedDate.getTime())
      ? parsedDate.toISOString()
      : new Date().toISOString();

  return {
    id: String(raw?.id ?? raw?.notificationId ?? `notif-${index}`),
    kind: String(raw?.kind ?? raw?.type ?? raw?.category ?? "GENERAL"),
    tone,
    title: String(raw?.title ?? "Notification"),
    body: String(raw?.body ?? raw?.message ?? raw?.detail ?? ""),
    createdAt,
    read: Boolean(raw?.read),
    ...(typeof raw?.href === "string" && raw.href ? { href: raw.href } : {}),
  };
}

function mergeAppNotifications(
  existing: T.AppNotification[],
  incoming: T.AppNotification[]
): T.AppNotification[] {
  const byId = new Map<string, T.AppNotification>();
  for (const item of existing) {
    if (!item?.id) continue;
    byId.set(item.id, item);
  }
  for (const item of incoming) {
    if (!item?.id) continue;
    const prev = byId.get(item.id);
    if (prev) {
      byId.set(item.id, {
        ...prev,
        ...item,
        read: prev.read || item.read,
      });
    } else {
      byId.set(item.id, item);
    }
  }
  return Array.from(byId.values()).sort((a, b) => {
    const ta = new Date(a.createdAt).getTime();
    const tb = new Date(b.createdAt).getTime();
    return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
  });
}

export function TreasuryProvider({ children }: { children: ReactNode }) {
  const { theme, setTheme, toggleTheme } = useTheme();
  const auth = useAuth();
  const isDemo = false;

  const [activeView, setActiveView] = useState<string>("overview");

  const [company, setCompany] = useState<T.Company>(EMPTY_COMPANY);
  const [currentUser, setCurrentUser] = useState<T.Member>(EMPTY_USER);

  const [accounts, setAccounts] = useState<T.AccountDistribution[]>([]);
  const [liabilities, setLiabilities] = useState<T.Liability[]>([]);
  const [pendingSprs, setPendingSprs] = useState<T.PermissionRequest[]>([]);
  const [decidedSprs, setDecidedSprs] = useState<T.PermissionRequest[]>([]);
  const [journal, setJournal] = useState<T.JournalVoucher[]>([]);
  const [isChainTampered, setIsChainTampered] = useState(false);

  const [circuitBreakerTripped, setCircuitBreakerTripped] = useState(false);
  const [circuitBreakerReason, setCircuitBreakerReason] = useState<string>();

  const [notifications, setNotifications] = useState<T.AppNotification[]>([]);
  const [toasts, setToasts] = useState<SseNotification[]>([]);
  const [auditEvents, setAuditEvents] = useState<T.AuditEvent[]>([]);

  const [wizardStep, setWizardStep] = useState(1);
  const [wizardCompleted, setWizardCompleted] = useState<number[]>([]);

  const [shortfalls, setShortfalls] = useState<any[]>([]);
  const [isLiveBackend, setIsLiveBackend] = useState<boolean>(false);
  const [llmMode, setLlmMode] = useState<"live" | "simulated">("live");
  const [llmSimulationAllowed, setLlmSimulationAllowed] = useState<boolean>(false);
  const [llmConfigured, setLlmConfigured] = useState<boolean>(false);
  const [llmModeLoading, setLlmModeLoading] = useState<boolean>(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [isLoadingData, setIsLoadingData] = useState<boolean>(false);
  const [yieldAprPct, setYieldAprPct] = useState<string | null>(null);
  const lastNotifCompanyRef = useRef<string | null>(null);

  const clearApiError = useCallback(() => setApiError(null), []);

  const pushErrorToast = useCallback((title: string, message: string) => {
    const id = `err-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const now = new Date().toISOString();
    const toast = {
      id,
      type: "api:error",
      title,
      detail: message,
      body: message,
      timestamp: now,
      tone: "danger" as const,
    } as SseNotification & { body: string };

    setNotifications((prev) => [
      {
        id,
        kind: "API_ERROR",
        tone: "danger",
        title,
        body: message,
        createdAt: now,
        read: false,
      },
      ...prev,
    ]);
    setToasts((prev) => [toast, ...prev].slice(0, 5));
    setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 7000);
  }, []);

  // Ensure clean empty state whenever unauthenticated
  useEffect(() => {
    if (!auth.isAuthenticated) {
      setAccounts([]);
      setLiabilities([]);
      setPendingSprs([]);
      setDecidedSprs([]);
      setJournal([]);
      setNotifications([]);
      setAuditEvents([]);
      setShortfalls([]);
      setWizardCompleted([]);
      setYieldAprPct(null);
      setIsLiveBackend(false);
      setIsChainTampered(false);
      if (!auth.tenant) {
        setCompany(EMPTY_COMPANY);
      }
      if (!auth.user) {
        setCurrentUser(EMPTY_USER);
      }
    }
  }, [auth.isAuthenticated, auth.tenant, auth.user]);

  // Sync auth user & tenant into TreasuryContext state
  useEffect(() => {
    if (auth.user) {
      setCurrentUser((prev) => ({
        ...prev,
        userId: auth.user!.id,
        name: auth.user!.fullName || auth.user!.name || auth.user!.email,
        email: auth.user!.email,
        role: mapRoleToMemberRole(auth.role || auth.user!.role),
        approverWallet:
          (auth.user!.walletAddress as T.Hex | undefined) || prev.approverWallet,
      }));
    } else if (!isDemo) {
      setCurrentUser(EMPTY_USER);
    }
  }, [auth.user, auth.role, isDemo]);

  useEffect(() => {
    if (auth.tenant) {
      treasuryApi.setCompanyId(auth.tenant.companyId);
      setCompany((prev) => ({
        ...prev,
        companyId: auth.tenant!.companyId,
        name: auth.tenant!.name || prev.name,
        network: auth.tenant!.network || prev.network || "Arc Testnet",
      }));
    } else if (!isDemo) {
      setCompany(EMPTY_COMPANY);
    }
  }, [auth.tenant, isDemo]);

  // Fetch LLM inference mode config on mount/auth
  useEffect(() => {
    if (!auth.isAuthenticated && !auth.token) {
      setLlmMode("live");
      setLlmSimulationAllowed(false);
      setLlmConfigured(false);
      return;
    }

    // Reset tenant-derived status before loading the next tenant's config so a
    // prior demo tenant's simulation permission cannot leak across tenant switches.
    setLlmMode("live");
    setLlmSimulationAllowed(false);
    setLlmConfigured(false);

    let cancelled = false;
    (async () => {
      const res = await apiRequest("/api/swarm/llm-config", {
        companyId: auth.tenant?.companyId || undefined,
      });
      if (cancelled) return;
      if (res.success) {
        const simAllowed = Boolean(
          res.simulationAllowed ?? res.data?.simulationAllowed ?? res.config?.simulationAllowed ?? false
        );
        const configured = Boolean(
          res.configured ?? res.data?.configured ?? res.config?.configured ?? res.config?.hasApiKey ?? false
        );
        const parsed = parseLlmModeResponse(res);
        setLlmSimulationAllowed(simAllowed);
        setLlmConfigured(configured);
        setLlmMode(simAllowed && parsed ? parsed : "live");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [auth.isAuthenticated, auth.token, auth.tenant?.companyId]);

  const toggleLlmMode = useCallback(async (): Promise<{
    success: boolean;
    error?: string;
  }> => {
    if (!llmSimulationAllowed) {
      const errMsg =
        "LLM_SIMULATION_FORBIDDEN: Simulated LLM mode is restricted strictly to the seeded demo organization.";
      pushErrorToast("Simulation Unavailable", errMsg);
      return { success: false, error: errMsg };
    }

    const nextLive = llmMode !== "live";
    setLlmModeLoading(true);
    try {
      const res = await apiRequest("/api/swarm/llm-config", {
        method: "PUT",
        companyId: auth.tenant?.companyId || company.companyId || undefined,
        body: JSON.stringify({
          mode: nextLive ? "live" : "simulated",
          live: nextLive,
          simulated: !nextLive,
        }),
      });

      if (res.success) {
        const simAllowed = Boolean(
          res.simulationAllowed ?? res.data?.simulationAllowed ?? res.config?.simulationAllowed ?? llmSimulationAllowed
        );
        const configured = Boolean(
          res.configured ?? res.data?.configured ?? res.config?.configured ?? res.config?.hasApiKey ?? false
        );
        const parsed = parseLlmModeResponse(res);
        setLlmSimulationAllowed(simAllowed);
        setLlmConfigured(configured);
        setLlmMode(simAllowed && parsed ? parsed : "live");
        setApiError(null);
        return { success: true };
      }

      const errMsg = res.error || "Failed to update LLM inference mode.";
      setApiError(errMsg);
      pushErrorToast("LLM Mode Toggle Failed", errMsg);
      return { success: false, error: errMsg };
    } catch (err: any) {
      const errMsg = err?.message || "Network error updating LLM inference mode.";
      setApiError(errMsg);
      pushErrorToast("LLM Mode Toggle Failed", errMsg);
      return { success: false, error: errMsg };
    } finally {
      setLlmModeLoading(false);
    }
  }, [llmMode, llmSimulationAllowed, auth.tenant?.companyId, company.companyId, pushErrorToast]);

  const refreshData = useCallback(async () => {
    if (isDemo) return;
    if (!auth.isAuthenticated && !auth.token) return;

    const targetCompanyId = auth.tenant?.companyId || company.companyId || undefined;
    const switchedCompany =
      Boolean(lastNotifCompanyRef.current) &&
      Boolean(targetCompanyId) &&
      lastNotifCompanyRef.current !== targetCompanyId;
    if (targetCompanyId) {
      lastNotifCompanyRef.current = targetCompanyId;
    }

    const liabQuery = targetCompanyId
      ? `?companyId=${encodeURIComponent(targetCompanyId)}`
      : "";
    setIsLoadingData(true);
    try {
      const [distRes, sfRes, yieldRes, liabRes, notifRes] = await Promise.all([
        treasuryApi.getDistribution(targetCompanyId),
        treasuryApi.getShortfalls(targetCompanyId),
        treasuryApi.getYieldPerformance(targetCompanyId),
        apiRequest(`/api/liabilities${liabQuery}`, {
          method: "GET",
          companyId: targetCompanyId,
        }),
        apiRequest("/api/notifications", {
          method: "GET",
          companyId: targetCompanyId,
        }),
      ]);

      const distData = distRes.data as any;
      const dist = distRes.distribution ?? distData?.distribution ?? distData;
      if (distRes.success) {
        setIsLiveBackend(true);
        setApiError(null);

        const rawAccounts =
          dist?.accountsDistribution ??
          dist?.distributions ??
          dist?.accounts ??
          distData?.accountsDistribution ??
          distData?.distributions ??
          distData?.accounts ??
          (distRes as any).accountsDistribution ??
          (distRes as any).distributions ??
          distRes.accounts;
        if (Array.isArray(rawAccounts)) {
          setAccounts(rawAccounts.map(normalizeAccountDistribution));
        }

        const livePendingSprs =
          dist?.pendingSprs ?? distRes.pendingSprs ?? distData?.pendingSprs;
        if (Array.isArray(livePendingSprs)) {
          setPendingSprs(livePendingSprs);
        }

        const detectedLlm = parseLlmModeResponse(distRes) ?? parseLlmModeResponse(dist);
        if (detectedLlm) {
          // Distribution payloads can be stale or reflect a global runtime mode.
          // Never let them put a real/new tenant's UI into simulated mode.
          setLlmMode(llmSimulationAllowed ? detectedLlm : "live");
        }
      } else {
        setIsLiveBackend(false);
        const errMsg = distRes.error || "Failed to load treasury distribution from backend.";
        setApiError(errMsg);
        pushErrorToast("Treasury Sync Error", errMsg);
      }

      const liabData = liabRes.data as any;
      const rawLiabilities = liabRes.success
        ? Array.isArray(liabData)
          ? liabData
          : Array.isArray(liabData?.liabilities)
          ? liabData.liabilities
          : Array.isArray((liabRes as any).liabilities)
          ? (liabRes as any).liabilities
          : null
        : null;
      if (Array.isArray(rawLiabilities)) {
        setLiabilities(rawLiabilities.map(normalizeLiability));
      } else if (distRes.success) {
        const fallbackLiabilities =
          dist?.liabilities ?? distRes.liabilities ?? distData?.liabilities;
        if (Array.isArray(fallbackLiabilities)) {
          setLiabilities(fallbackLiabilities.map(normalizeLiability));
        }
      }

      const sfData = sfRes.data as any;
      const sfList =
        sfRes.shortfalls ??
        sfData?.shortfalls ??
        (Array.isArray(sfData) ? sfData : null);
      if (sfRes.success && Array.isArray(sfList)) {
        setShortfalls(sfList);
      } else if (!sfRes.success && distRes.success) {
        const errMsg = sfRes.error || "Failed to load shortfall assessment.";
        setApiError(errMsg);
        pushErrorToast("Shortfall Sync Error", errMsg);
      }

      if (yieldRes.success) {
        const yData = (yieldRes.data ?? yieldRes) as any;
        const rawApr =
          yData?.annualYieldRate ??
          yData?.currentAprPct ??
          yData?.performance?.annualYieldRate ??
          yData?.performance?.currentAprPct ??
          yData?.apy ??
          yData?.netApy ??
          (yieldRes as any)?.annualYieldRate ??
          null;
        const formattedApr = formatYieldRate(rawApr);
        if (formattedApr) {
          setYieldAprPct(formattedApr);
        }
      }

      if (notifRes.success) {
        const rawNotifs = Array.isArray(notifRes.notifications)
          ? notifRes.notifications
          : Array.isArray(notifRes.data?.notifications)
          ? notifRes.data.notifications
          : Array.isArray(notifRes.data)
          ? notifRes.data
          : [];
        const normalizedNotifs = rawNotifs.map(normalizeAppNotification);
        setNotifications((prev) =>
          mergeAppNotifications(switchedCompany ? [] : prev, normalizedNotifs)
        );
      } else if (switchedCompany) {
        setNotifications([]);
      }
    } catch (err: any) {
      setIsLiveBackend(false);
      const errMsg = err?.message || "Unable to connect to BizArc backend.";
      setApiError(errMsg);
      pushErrorToast("Backend Connection Error", errMsg);
    } finally {
      setIsLoadingData(false);
    }
  }, [isDemo, auth.isAuthenticated, auth.token, auth.tenant?.companyId, company.companyId, llmSimulationAllowed, pushErrorToast]);

  useEffect(() => {
    if (!isDemo && !auth.isAuthenticated && !auth.token) {
      lastNotifCompanyRef.current = null;
      setNotifications([]);
    }
  }, [isDemo, auth.isAuthenticated, auth.token]);

  useEffect(() => {
    refreshData();
  }, [refreshData]);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const handleSseNotification = useCallback((n: SseNotification) => {
    setNotifications((prev) => {
      if (prev.some((item) => item.id === n.id)) {
        return prev;
      }
      return [
        {
          id: n.id,
          kind: n.type.toUpperCase(),
          tone: n.tone,
          title: n.title,
          body: n.detail,
          createdAt: n.timestamp,
          read: false,
        },
        ...prev,
      ];
    });
    setToasts((prev) => [n, ...prev].slice(0, 5));
    setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== n.id));
    }, 6000);
  }, []);

  const handleSseEvent = useCallback(
    (event: { type: string; data: any }) => {
      if (
        event.type === "balance:mutated" ||
        event.type === "yield:swept" ||
        event.type === "yield:recalled" ||
        event.type === "deposit:confirmed" ||
        event.type === "liability:mutated" ||
        event.type === "sprs:created" ||
        event.type === "sprs:approved" ||
        event.type === "sprs:rejected"
      ) {
        refreshData();
      } else if (event.type === "circuit_breaker:tripped") {
        setCircuitBreakerTripped(true);
        setCircuitBreakerReason(
          event.data?.reason || "Autonomous operations halted by system policy."
        );
      } else if (event.type === "circuit_breaker:disarmed") {
        setCircuitBreakerTripped(false);
        setCircuitBreakerReason(undefined);
      }
    },
    [refreshData]
  );

  const { status: sseStatus } = useSseBridge({
    token: auth.token,
    companyId: auth.tenant?.companyId || company.companyId,
    onNotification: handleSseNotification,
    onEvent: handleSseEvent,
  });

  const runShortfallRebalance = async () => {
    const res = await treasuryApi.runShortfallRebalance();
    if (!res.success) {
      throw new Error(res.error || "Failed to execute shortfall rebalance");
    }
    await refreshData();
  };

  const createAccount = async (data: any) => {
    const res = await treasuryApi.createAccount(data);
    if (!res.success) {
      throw new Error(res.error || "Failed to create account");
    }
    await refreshData();
  };

  const updateAccountPolicy = async (accountId: string, data: any) => {
    const res = await treasuryApi.updateAccount(accountId, data);
    if (!res.success) {
      throw new Error(res.error || "Failed to update account policy");
    }
    await refreshData();
  };

  // Computed totals
  const totalLiquid = sumUsdc(accounts.map((a) => a.liquidUsdc));
  const totalInvested = sumUsdc(accounts.map((a) => a.investedUsyc));
  const totalEffective = sumUsdc(accounts.map((a) => a.totalEffectiveUsdc));
  const safeToInvestTotal = sumUsdc(accounts.map((a) => a.safeToInvestUsdc));

  const unreadCount = useMemo(
    () => notifications.filter((n) => !n.read).length,
    [notifications]
  );

  const appendJournalVoucher = (
    _voucherData: Omit<T.JournalVoucher, "sequenceId" | "previousHash" | "currentHash">
  ) => {
    void refreshData();
  };

  const addLiability = (liabilityData: Omit<T.Liability, "liabilityId">) => {
    const id = `0b6f1c2e-5a7d-4c1e-9d3b-${String(liabilities.length + 1).padStart(12, "0")}`;
    const newLiab: T.Liability = {
      ...liabilityData,
      liabilityId: id,
    };
    setLiabilities((prev) => [newLiab, ...prev]);

    setAccounts((prev) =>
      prev.map((a) => {
        if (a.accountId === liabilityData.accountId) {
          const newCommitted = fromMicro(
            toMicro(a.committedLiabilities30dUsdc) + toMicro(liabilityData.amountUsdc)
          );
          return {
            ...a,
            committedLiabilities30dUsdc: newCommitted,
          };
        }
        return a;
      })
    );

    setNotifications((prev) => [
      {
        id: `notif-${Date.now()}`,
        kind: "BILL_ADDED",
        tone: "info",
        title: `New Bill Added: ${liabilityData.title}`,
        body: `${liabilityData.amountUsdc} USDC due on ${new Date(
          liabilityData.dueDate
        ).toLocaleDateString()}`,
        createdAt: new Date().toISOString(),
        read: false,
      },
      ...prev,
    ]);
  };

  const switchCompany = async (companyId: string) => {
    if (auth.isAuthenticated) {
      await auth.switchTenant(companyId);
    }
    treasuryApi.setCompanyId(companyId);
    const authTenant = auth.tenants.find(
      (t) => t.companyId === companyId || t.id === companyId
    );
    if (authTenant) {
      setCompany((prev) => ({
        ...prev,
        companyId: authTenant.companyId,
        name: authTenant.name,
        network: authTenant.network || prev.network,
      }));
    }
    await refreshData();
  };

  const disputeLiability = async (id: string, reason = "Disputed by corporate officer") => {
    if (!isDemo) {
      const res = await treasuryApi.disputeLiability(id, reason);
      if (!res.success) {
        const errMsg = res.error || "Failed to dispute liability.";
        setApiError(errMsg);
        pushErrorToast("Dispute Failed", errMsg);
        throw new Error(errMsg);
      }
      setApiError(null);
      await refreshData();
      return;
    }

    updateLiabilityStatus(id, "FROZEN");
    const l = liabilities.find((item) => item.liabilityId === id);
    const fallbackAcctId = accounts[0]?.accountId || "";
    const resolvedAcctId = l?.accountId || fallbackAcctId;
    appendJournalVoucher({
      timestamp: new Date().toISOString(),
      accountId: resolvedAcctId,
      actionType: "INVOICE_DISPUTED",
      debitAccount: l?.vendorId || "vendor_disputed",
      creditAccount: `${resolvedAcctId || "treasury"}:disputed`,
      amountUsdc: l?.amountUsdc || "0.000000",
      documentRef: `DISPUTE-${id.slice(-6)}`,
      memo: reason,
    });
  };

  const updateLiabilityStatus = (id: string, status: T.LiabilityStatus) => {
    setLiabilities((prev) =>
      prev.map((l) => (l.liabilityId === id ? { ...l, status } : l))
    );
  };

  const payLiability = async (id: string) => {
    const l = liabilities.find((x) => x.liabilityId === id);
    if (!l) return;

    if (circuitBreakerTripped) {
      throw new Error(
        "Emergency stop is active. Autonomous and scheduled disbursals are halted."
      );
    }

    const acct = accounts.find((a) => a.accountId === l.accountId);
    if (!acct) return;

    const liabMicro = toMicro(l.amountUsdc);
    const liquidMicro = toMicro(acct.liquidUsdc);

    if (liquidMicro < liabMicro) {
      throw new Error(
        `Insufficient liquid cash in ${acct.name}. Required: ${l.amountUsdc} USDC, Available: ${acct.liquidUsdc} USDC.`
      );
    }

    const res = await treasuryApi.payLiability(id);
    if (!res.success) {
      const errMsg = res.error || "Failed to settle liability on backend.";
      setApiError(errMsg);
      pushErrorToast("Settlement Error", errMsg);
      throw new Error(errMsg);
    }
    setApiError(null);
    await refreshData();
  };

  const decideSpr = async (
    requestId: string,
    decision: "APPROVE" | "CANCEL_WITH_INSTRUCTIONS",
    memo?: string,
    adminSignature?: string
  ) => {
    const spr = pendingSprs.find((s) => s.requestId === requestId);
    if (!spr) return;

    const res = await treasuryApi.decideSpr(requestId, decision, memo, adminSignature);
    if (!res.success) {
      const errMsg = res.error || "Failed to submit SPRS decision.";
      setApiError(errMsg);
      pushErrorToast("SPRS Decision Error", errMsg);
      throw new Error(errMsg);
    }
    setApiError(null);
    await refreshData();
  };

  const toggleChainTamper = () => {
    setIsChainTampered(false);
    void refreshData();
  };

  const tripCircuitBreaker = async (reason: string) => {
    if (!isDemo) {
      const res = await treasuryApi.tripCircuitBreaker(reason);
      if (!res.success) {
        const errMsg = res.error || "Failed to trip emergency circuit breaker.";
        setApiError(errMsg);
        pushErrorToast("Circuit Breaker Error", errMsg);
        return;
      }
    }

    setCircuitBreakerTripped(true);
    setCircuitBreakerReason(reason);

    setAuditEvents((prev) => [
      {
        logId: String(Date.now()).slice(-4),
        accountId: "all",
        actionType: "CIRCUIT_BREAKER_TRIPPED",
        amountUsdc: "0.000000",
        isAutonomous: false,
        reason: `Emergency stop initiated: ${reason}`,
        createdAt: new Date().toISOString(),
        actorAgent: "LedgerWitnessAgent",
      },
      ...prev,
    ]);

    setNotifications((prev) => [
      {
        id: `notif-${Date.now()}`,
        kind: "CIRCUIT_BREAKER",
        tone: "danger",
        title: "Emergency Stop Activated",
        body: `All autonomous operations paused: ${reason}`,
        createdAt: new Date().toISOString(),
        read: false,
      },
      ...prev,
    ]);
  };

  const disarmCircuitBreaker = async (
    clearanceCode: string
  ): Promise<{ success: boolean; error?: string }> => {
    const trimmed = (clearanceCode || "").trim();
    if (!trimmed) {
      const errMsg = "Administrative clearance code is required to disarm the circuit breaker.";
      return { success: false, error: errMsg };
    }

    if (isDemo) {
      setCircuitBreakerTripped(false);
      setCircuitBreakerReason(undefined);
      setAuditEvents((prev) => [
        {
          logId: String(Date.now()).slice(-4),
          accountId: "all",
          actionType: "CIRCUIT_BREAKER_RESET",
          amountUsdc: "0.000000",
          isAutonomous: false,
          reason: "Emergency stop cleared (demo mode). Swarm resumed.",
          createdAt: new Date().toISOString(),
          actorAgent: "PolicyComplianceAgent",
        },
        ...prev,
      ]);
      return { success: true };
    }

    try {
      const res = await treasuryApi.disarmCircuitBreaker(trimmed);
      if (res.success === true) {
        setCircuitBreakerTripped(false);
        setCircuitBreakerReason(undefined);
        setApiError(null);
        setAuditEvents((prev) => [
          {
            logId: String(Date.now()).slice(-4),
            accountId: "all",
            actionType: "CIRCUIT_BREAKER_RESET",
            amountUsdc: "0.000000",
            isAutonomous: false,
            reason: "Emergency stop cleared with verified clearance code. Swarm resumed.",
            createdAt: new Date().toISOString(),
            actorAgent: "PolicyComplianceAgent",
          },
          ...prev,
        ]);
        return { success: true };
      }

      const errMsg =
        res.error || "Invalid clearance code. Circuit breaker remains active.";
      setApiError(errMsg);
      pushErrorToast("Circuit Breaker Disarm Rejected", errMsg);
      return { success: false, error: errMsg };
    } catch (err: any) {
      const errMsg =
        err?.message || "Failed to reach backend to disarm circuit breaker.";
      setApiError(errMsg);
      pushErrorToast("Circuit Breaker Disarm Failed", errMsg);
      return { success: false, error: errMsg };
    }
  };

  const resetCircuitBreaker = async (clearanceCode?: string): Promise<void> => {
    const res = await disarmCircuitBreaker(clearanceCode || "");
    if (!res.success && res.error) {
      pushErrorToast("Circuit Breaker Disarm Required", res.error);
    }
  };

  const sweepExcessLiquidity = async (accountId: string, amountUsdc: string) => {
    if (circuitBreakerTripped) {
      throw new Error("Cannot sweep: Emergency stop is active.");
    }

    const acct = accounts.find((a) => a.accountId === accountId);
    if (!acct) return;

    const sweepMicro = toMicro(amountUsdc);
    const liquidMicro = toMicro(acct.liquidUsdc);

    if (liquidMicro < sweepMicro) {
      throw new Error(
        `Cannot sweep ${amountUsdc}: exceeds liquid cash ${acct.liquidUsdc} USDC.`
      );
    }

    const res = await treasuryApi.executeSweep(accountId, amountUsdc);
    if (!res.success) {
      const errMsg = res.error || "Failed to execute liquidity sweep.";
      setApiError(errMsg);
      pushErrorToast("Sweep Failed", errMsg);
      throw new Error(errMsg);
    }
    setApiError(null);
    await refreshData();
  };

  const recallLiquidity = async (accountId: string, amountUsdc: string) => {
    const acct = accounts.find((a) => a.accountId === accountId);
    if (!acct) return;

    const recallMicro = toMicro(amountUsdc);
    const investedMicro = toMicro(acct.investedUsyc);

    if (investedMicro < recallMicro) {
      throw new Error(
        `Cannot recall ${amountUsdc}: exceeds invested USYC ${acct.investedUsyc}.`
      );
    }

    const res = await treasuryApi.executeRecall(accountId, amountUsdc);
    if (!res.success) {
      const errMsg = res.error || "Failed to execute USYC recall.";
      setApiError(errMsg);
      pushErrorToast("Recall Failed", errMsg);
      throw new Error(errMsg);
    }
    setApiError(null);
    await refreshData();
  };

  const markNotificationRead = useCallback(
    (id: string) => {
      if (!id) return;
      if (!isDemo && (auth.isAuthenticated || Boolean(auth.token))) {
        const targetCompanyId = auth.tenant?.companyId || company.companyId || undefined;
        setNotifications((prev) =>
          prev.map((n) => (n.id === id ? { ...n, read: true } : n))
        );
        void apiRequest("/api/notifications/read", {
          method: "POST",
          companyId: targetCompanyId,
          body: JSON.stringify({ notificationId: id }),
        }).then((res) => {
          if (!res.success) {
            setNotifications((prev) =>
              prev.map((n) => (n.id === id ? { ...n, read: false } : n))
            );
            pushErrorToast("Notification Sync Error", res.error || "Failed to mark notification as read.");
          }
        });
        return;
      }
      setNotifications((prev) =>
        prev.map((n) => (n.id === id ? { ...n, read: true } : n))
      );
    },
    [isDemo, auth.isAuthenticated, auth.token, auth.tenant?.companyId, company.companyId, pushErrorToast]
  );

  const markAllNotificationsRead = useCallback(() => {
    if (!isDemo && (auth.isAuthenticated || Boolean(auth.token))) {
      const targetCompanyId = auth.tenant?.companyId || company.companyId || undefined;
      let previousUnreadIds: Set<string> | null = null;
      setNotifications((prev) => {
        previousUnreadIds = new Set(prev.filter((n) => !n.read).map((n) => n.id));
        return prev.map((n) => ({ ...n, read: true }));
      });
      void apiRequest("/api/notifications/read-all", {
        method: "POST",
        companyId: targetCompanyId,
        body: JSON.stringify({}),
      }).then((res) => {
        if (!res.success && (res.status === 404 || res.status === 405)) {
          return apiRequest("/api/notifications/read", {
            method: "POST",
            companyId: targetCompanyId,
            body: JSON.stringify({ all: true }),
          });
        }
        return res;
      }).then((finalRes) => {
        if (finalRes && !finalRes.success) {
          if (previousUnreadIds) {
            const restoreIds = previousUnreadIds;
            setNotifications((prev) =>
              prev.map((n) => (restoreIds.has(n.id) ? { ...n, read: false } : n))
            );
          }
          pushErrorToast("Notification Sync Error", finalRes.error || "Failed to mark notifications as read.");
        }
      });
      return;
    }
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
  }, [isDemo, auth.isAuthenticated, auth.token, auth.tenant?.companyId, company.companyId, pushErrorToast]);

  const completeWizardStep = (step: number) => {
    setWizardCompleted((prev) => Array.from(new Set([...prev, step])));
    if (step < 6) {
      setWizardStep(step + 1);
    }
  };

  const fundAccount = async (accountId: string, amountUsdc: string, method = "CRYPTO") => {
    const amtNum = parseFloat(amountUsdc) || 0;
    if (amtNum <= 0) throw new Error("Invalid deposit amount.");

    const acct = accounts.find((a) => a.accountId === accountId);
    if (!acct) return;

    const res =
      method === "WIRE" || method === "ACH"
        ? await treasuryApi.reconcileFiatDeposit({
            targetAccountId: accountId,
            amountUsdc: amtNum,
            wireReference: `FIAT-DEP-${Date.now()}`,
            sourceBank: "",
          })
        : await treasuryApi.fundAccount(accountId, {
            method: "CRYPTO",
            amountUsdc: amtNum,
            sourceChain: "Arc",
            sourceToken: "USDC",
          });
    if (!res.success) {
      const errMsg = res.error || "Failed to fund account.";
      setApiError(errMsg);
      pushErrorToast("Funding Error", errMsg);
      throw new Error(errMsg);
    }
    setApiError(null);
    await refreshData();
  };

  return (
    <TreasuryContext.Provider
      value={{
        theme,
        setTheme,
        toggleTheme,
        activeView,
        setActiveView,
        company,
        setCompany,
        currentUser,
        setCurrentUser,
        switchUser: setCurrentUser,
        switchCompany,
        accounts,
        totalLiquid,
        totalInvested,
        totalEffective,
        safeToInvestTotal,
        liabilities,
        addLiability,
        updateLiabilityStatus,
        payLiability,
        disputeLiability,
        pendingSprs,
        decidedSprs,
        decideSpr,
        journal,
        isChainTampered,
        toggleChainTamper,
        appendJournalVoucher,
        circuitBreakerTripped,
        circuitBreakerReason,
        tripCircuitBreaker,
        disarmCircuitBreaker,
        resetCircuitBreaker,
        sweepExcessLiquidity,
        recallLiquidity,
        yieldAprPct,
        notifications,
        unreadCount,
        markNotificationRead,
        markAllNotificationsRead,
        toasts,
        dismissToast,
        auditEvents,
        sseStatus,
        llmMode,
        llmSimulationAllowed,
        llmConfigured,
        llmModeLoading,
        toggleLlmMode,
        apiError,
        clearApiError,
        isLoadingData,
        wizardStep,
        setWizardStep,
        wizardCompleted,
        completeWizardStep,
        shortfalls,
        hasShortfalls: shortfalls.length > 0,
        isLiveBackend,
        refreshData,
        runShortfallRebalance,
        createAccount,
        updateAccountPolicy,
        fundAccount,
      }}
    >
      {children}
    </TreasuryContext.Provider>
  );
}

export function useTreasury() {
  const context = useContext(TreasuryContext);
  if (!context) {
    throw new Error("useTreasury must be used within a TreasuryProvider");
  }
  return context;
}
