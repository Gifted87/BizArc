import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import {
  apiRequest,
  getActiveCompanyId,
  getAuthToken,
  setActiveCompanyId,
  setAuthToken,
  setOnUnauthorized,
} from "../api/httpClient";

export interface AuthUser {
  id: string;
  email: string;
  name?: string;
  fullName?: string;
  walletAddress?: string;
  role?: string;
}

export interface AuthTenant {
  id: string;
  companyId: string;
  tenant_id?: string;
  name: string;
  role?: string;
  [key: string]: any;
}

export interface AuthContextValue {
  user: AuthUser | null;
  tenant: AuthTenant | null;
  tenants: AuthTenant[];
  role: string;
  permissions: string[];
  token: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  demoMode: boolean;
  setDemoMode: (v: boolean) => void;
  can: (permission: string | string[]) => boolean;
  refreshMe: () => Promise<void>;
  login: (
    email: string,
    password: string,
    mfaCode?: string
  ) => Promise<{ success: boolean; error?: string; mfaRequired?: boolean }>;
  signUp: (payload: {
    email: string;
    password: string;
    fullName?: string;
    name?: string;
    companyName?: string;
  }) => Promise<{ success: boolean; error?: string }>;
  loginWithWallet: (
    address: string,
    signature: string,
    message: string,
    mfaCode?: string
  ) => Promise<{ success: boolean; error?: string; mfaRequired?: boolean }>;
  acceptInvite: (payload: {
    token: string;
    password?: string;
    fullName?: string;
    name?: string;
  }) => Promise<{ success: boolean; error?: string }>;
  switchTenant: (tenantId: string) => Promise<{ success: boolean; error?: string }>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function normalizeUser(raw: any): AuthUser | null {
  if (!raw || typeof raw !== "object") return null;
  const id = raw.user_id || raw.id || raw.userId || raw.sub;
  const email = raw.email || "";
  if (!id && !email) return null;
  const resolvedName = raw.full_name || raw.fullName || raw.name || raw.displayName || undefined;
  return {
    id: String(id || email),
    email: String(email),
    name: raw.name || resolvedName || undefined,
    fullName: raw.full_name || raw.fullName || resolvedName || undefined,
    walletAddress:
      raw.wallet_address ||
      raw.walletAddress ||
      raw.approver_wallet ||
      raw.approverWallet ||
      raw.address ||
      undefined,
    role: raw.role || undefined,
  };
}

function normalizeTenant(raw: any): AuthTenant | null {
  if (!raw || typeof raw !== "object") return null;
  const companyId = raw.tenant_id || raw.company_id || raw.companyId || raw.tenantId || raw.id;
  if (!companyId) return null;
  const normalizedId = String(companyId);
  return {
    ...raw,
    id: String(raw.id || normalizedId),
    companyId: normalizedId,
    tenant_id: normalizedId,
    name: String(raw.company_name || raw.companyName || raw.name || normalizedId),
    role: raw.role || undefined,
  };
}

function extractAuthPayload(res: any) {
  const root = res?.data && typeof res.data === "object" ? res.data : res;
  const token: string | null =
    root?.token ||
    res?.token ||
    root?.access_token ||
    res?.access_token ||
    root?.accessToken ||
    res?.accessToken ||
    null;

  const user = normalizeUser(root?.user || res?.user || (root?.email || root?.user_id ? root : null));

  const rawTenants =
    root?.availableTenants ||
    res?.availableTenants ||
    root?.available_tenants ||
    res?.available_tenants ||
    root?.tenants ||
    res?.tenants ||
    root?.memberships ||
    res?.memberships ||
    [];
  const tenants: AuthTenant[] = Array.isArray(rawTenants)
    ? rawTenants.map(normalizeTenant).filter((t): t is AuthTenant => t !== null)
    : [];

  const explicitTenant = normalizeTenant(
    root?.active_tenant ||
      res?.active_tenant ||
      root?.activeTenant ||
      res?.activeTenant ||
      root?.tenant ||
      res?.tenant ||
      root?.company ||
      res?.company
  );

  const storedCompanyId = getActiveCompanyId();
  const tenant =
    explicitTenant ||
    (storedCompanyId
      ? tenants.find(
          (t) =>
            t.companyId === storedCompanyId ||
            t.id === storedCompanyId ||
            t.tenant_id === storedCompanyId
        )
      : null) ||
    tenants[0] ||
    null;

  const resolvedTenants = tenants.length > 0 ? tenants : tenant ? [tenant] : [];

  const role: string = String(
    root?.role || res?.role || tenant?.role || user?.role || "VIEWER"
  );

  const rawPerms = root?.permissions || res?.permissions || [];
  const permissions: string[] = Array.isArray(rawPerms) ? rawPerms.map(String) : [];

  return { token, user, tenant, tenants: resolvedTenants, role, permissions };
}

function parseMfaChallenge(res: any): { isMfaChallenge: boolean; errorMessage: string } {
  const root = res?.data && typeof res.data === "object" ? res.data : res;
  const candidates = [res?.error, res?.message, root?.error, root?.message].filter(
    (v): v is string => typeof v === "string" && v.length > 0
  );
  const hasMfaKeyword = candidates.some((text) => {
    const upper = text.toUpperCase();
    return upper.includes("MFA_REQUIRED") || upper.includes("INVALID_MFA_CODE");
  });
  const isMfaChallenge =
    res?.mfaRequired === true || root?.mfaRequired === true || hasMfaKeyword;

  return {
    isMfaChallenge,
    errorMessage: res?.error || res?.message || root?.error || root?.message || "MFA_REQUIRED",
  };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const demoMode = false;
  const [token, setTokenState] = useState<string | null>(() => getAuthToken());
  const [user, setUser] = useState<AuthUser | null>(null);
  const [tenant, setTenant] = useState<AuthTenant | null>(null);
  const [tenants, setTenants] = useState<AuthTenant[]>([]);
  const [role, setRole] = useState<string>("VIEWER");
  const [permissions, setPermissions] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(() => Boolean(getAuthToken()));

  const clearSession = useCallback(() => {
    setAuthToken(null);
    setActiveCompanyId(null);
    setTokenState(null);
    setUser(null);
    setTenant(null);
    setTenants([]);
    setRole("VIEWER");
    setPermissions([]);
  }, []);

  const logout = useCallback(async (): Promise<void> => {
    if (getAuthToken()) {
      try {
        await apiRequest("/api/auth/logout", { method: "POST" });
      } catch {
        // Best-effort server session revocation
      }
    }
    clearSession();
  }, [clearSession]);

  const applySessionFromResponse = useCallback((res: any) => {
    const parsed = extractAuthPayload(res);
    if (parsed.token) {
      setAuthToken(parsed.token);
      setTokenState(parsed.token);
    }
    if (parsed.user) {
      setUser(parsed.user);
    }
    if (parsed.tenants.length > 0) {
      setTenants(parsed.tenants);
    } else if (parsed.tenant) {
      setTenants([parsed.tenant]);
    }
    if (parsed.tenant) {
      setTenant(parsed.tenant);
      setActiveCompanyId(parsed.tenant.companyId);
    }
    setRole(parsed.role);
    setPermissions(parsed.permissions);
  }, []);

  const refreshMe = useCallback(async () => {
    const currentToken = getAuthToken();
    if (!currentToken) {
      setUser(null);
      setTenant(null);
      setTenants([]);
      setRole("VIEWER");
      setPermissions([]);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    try {
      const res = await apiRequest("/api/auth/me", { method: "GET" });
      if (res.success) {
        applySessionFromResponse(res);
      } else {
        clearSession();
      }
    } finally {
      setIsLoading(false);
    }
  }, [applySessionFromResponse, clearSession]);

  useEffect(() => {
    setOnUnauthorized(() => {
      clearSession();
    });
    return () => {
      setOnUnauthorized(null);
    };
  }, [clearSession]);

  useEffect(() => {
    if (getAuthToken()) {
      refreshMe();
    } else {
      setIsLoading(false);
    }
  }, [refreshMe]);

  const setDemoMode = useCallback((_v: boolean) => {
    const existingToken = getAuthToken();
    if (!existingToken) {
      clearSession();
    }
  }, [clearSession]);

  const can = useCallback(
    (permission: string | string[]): boolean => {
      if (permissions.includes("*")) return true;
      const upperRole = (role || "").trim().toUpperCase();
      if (
        upperRole === "OWNER" ||
        upperRole === "ADMIN" ||
        upperRole === "CFO" ||
        upperRole === "MASTER_ADMIN"
      ) {
        return true;
      }
      if (Array.isArray(permission)) {
        return permission.some((p) => permissions.includes(p));
      }
      return permissions.includes(permission);
    },
    [demoMode, permissions, role]
  );

  const login = useCallback(
    async (
      email: string,
      password: string,
      mfaCode?: string
    ): Promise<{ success: boolean; error?: string; mfaRequired?: boolean }> => {
      const trimmedCode = typeof mfaCode === "string" ? mfaCode.trim() : "";
      const payload: { email: string; password: string; mfaCode?: string } = {
        email,
        password,
      };
      if (trimmedCode) {
        payload.mfaCode = trimmedCode;
      }

      const res = await apiRequest("/api/auth/signin", {
        method: "POST",
        skipAuth: true,
        body: JSON.stringify(payload),
      });

      const { isMfaChallenge, errorMessage } = parseMfaChallenge(res);
      if (!res.success || isMfaChallenge) {
        if (isMfaChallenge) {
          return {
            success: false,
            mfaRequired: true,
            error: errorMessage,
          };
        }
        return { success: false, error: res.error || "Invalid credentials" };
      }

      applySessionFromResponse(res);
      const parsed = extractAuthPayload(res);
      if (parsed.token && !parsed.user) {
        await refreshMe();
      }
      return { success: true };
    },
    [applySessionFromResponse, refreshMe]
  );

  const signUp = useCallback(
    async (payload: {
      email: string;
      password: string;
      fullName?: string;
      name?: string;
      companyName?: string;
    }): Promise<{ success: boolean; error?: string }> => {
      const res = await apiRequest("/api/auth/signup", {
        method: "POST",
        skipAuth: true,
        body: JSON.stringify({
          ...payload,
          fullName: payload.fullName || payload.name,
          name: payload.name || payload.fullName,
        }),
      });

      if (!res.success) {
        return { success: false, error: res.error || "Sign up failed" };
      }

      applySessionFromResponse(res);
      const parsed = extractAuthPayload(res);
      if (parsed.token && !parsed.user) {
        await refreshMe();
      }
      return { success: true };
    },
    [applySessionFromResponse, refreshMe]
  );

  const loginWithWallet = useCallback(
    async (
      address: string,
      signature: string,
      message: string,
      mfaCode?: string
    ): Promise<{ success: boolean; error?: string; mfaRequired?: boolean }> => {
      const trimmedCode = typeof mfaCode === "string" ? mfaCode.trim() : "";
      const payload: {
        address: string;
        signature: string;
        message: string;
        mfaCode?: string;
      } = {
        address,
        signature,
        message,
      };
      if (trimmedCode) {
        payload.mfaCode = trimmedCode;
      }

      const res = await apiRequest("/api/auth/wallet/verify", {
        method: "POST",
        skipAuth: true,
        body: JSON.stringify(payload),
      });

      const { isMfaChallenge, errorMessage } = parseMfaChallenge(res);
      if (!res.success || isMfaChallenge) {
        if (isMfaChallenge) {
          return {
            success: false,
            mfaRequired: true,
            error: errorMessage,
          };
        }
        return { success: false, error: res.error || "Wallet verification failed" };
      }

      applySessionFromResponse(res);
      const parsed = extractAuthPayload(res);
      if (parsed.token && !parsed.user) {
        await refreshMe();
      }
      return { success: true };
    },
    [applySessionFromResponse, refreshMe]
  );

  const acceptInvite = useCallback(
    async (payload: {
      token: string;
      password?: string;
      fullName?: string;
      name?: string;
    }): Promise<{ success: boolean; error?: string }> => {
      const res = await apiRequest("/api/auth/invites/accept", {
        method: "POST",
        skipAuth: true,
        body: JSON.stringify({
          ...payload,
          fullName: payload.fullName || payload.name,
          name: payload.name || payload.fullName,
        }),
      });

      if (!res.success) {
        return { success: false, error: res.error || "Failed to accept invite" };
      }

      applySessionFromResponse(res);
      const parsed = extractAuthPayload(res);
      if (parsed.token && !parsed.user) {
        await refreshMe();
      }
      return { success: true };
    },
    [applySessionFromResponse, refreshMe]
  );

  const switchTenant = useCallback(
    async (tenantId: string): Promise<{ success: boolean; error?: string }> => {
      let res = await apiRequest("/api/auth/switch-company", {
        method: "POST",
        body: JSON.stringify({ companyId: tenantId, tenantId }),
      });

      if (!res.success && (res.status === 404 || res.status === 405)) {
        res = await apiRequest("/api/v1/tenants/switch", {
          method: "POST",
          body: JSON.stringify({ companyId: tenantId, tenantId }),
        });
      }

      if (!res.success) {
        return { success: false, error: res.error || "Failed to switch tenant" };
      }

      const parsed = extractAuthPayload(res);
      if (parsed.token) {
        setAuthToken(parsed.token);
        setTokenState(parsed.token);
      }

      setActiveCompanyId(parsed.tenant?.companyId || tenantId);
      await refreshMe();
      return { success: true };
    },
    [refreshMe]
  );

  const isAuthenticated = Boolean(token && user);

  return (
    <AuthContext.Provider
      value={{
        user,
        tenant,
        tenants,
        role,
        permissions,
        token,
        isAuthenticated,
        isLoading,
        demoMode,
        setDemoMode,
        can,
        refreshMe,
        login,
        signUp,
        loginWithWallet,
        acceptInvite,
        switchTenant,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return ctx;
}
