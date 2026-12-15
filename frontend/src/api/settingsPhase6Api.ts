/**
 * BizArc Phase 6 Settings, Team & RBAC, API Keys, Profile & Security,
 * and Notifications Center Typed API Client.
 */

import { apiRequest, type ApiResponse } from "./httpClient";

// ============================================================================
// 1. COMPANY & TENANTS TYPES
// ============================================================================

export interface CompanySettings {
  baseCurrency?: string;
  taxId?: string;
  billingEmail?: string;
  primaryContact?: string;
  requireMfa?: boolean;
  defaultReserveRatio?: number;
  [key: string]: any;
}

export interface CompanyTenantRecord {
  tenant_id: string;
  slug: string;
  name: string;
  legal_name?: string;
  country?: string;
  status: string;
  settings: CompanySettings;
  role?: string;
  created_at?: string;
  updated_at?: string;
}

export interface UpdateCompanyPayload {
  name?: string;
  legal_name?: string;
  country?: string;
  settings?: CompanySettings;
}

export interface CreateTenantPayload {
  name: string;
  legalName?: string;
  slug?: string;
  country?: string;
  settings?: CompanySettings;
}

// ============================================================================
// 2. TEAM & RBAC TYPES
// ============================================================================

export type BackendTenantRole =
  | "OWNER"
  | "CFO"
  | "TREASURY_OFFICER"
  | "AP_SPECIALIST"
  | "AUDITOR_VIEWER";

export interface TeamRoleDefinition {
  role: string;
  description: string;
  permissions: string[];
}

export interface TeamMemberRecord {
  membership_id: string;
  tenant_id: string;
  user_id: string;
  role: BackendTenantRole | string;
  status: string;
  joined_at?: string;
  email: string;
  full_name: string;
  avatar_url?: string | null;
}

export interface TeamInvitationRecord {
  invitation_id: string;
  tenant_id?: string;
  email: string;
  role: BackendTenantRole | string;
  status: "PENDING" | "ACCEPTED" | "EXPIRED" | "REVOKED" | string;
  expires_at: string;
  created_at?: string;
}

export interface InviteMemberResponse {
  invitation: TeamInvitationRecord;
  inviteToken: string;
  inviteUrl: string;
}

// ============================================================================
// 3. API KEYS TYPES
// ============================================================================

export interface TenantApiKeyDto {
  key_id: string;
  tenant_id?: string;
  name: string;
  key_prefix: string;
  scopes: string[];
  created_by_user_id?: string | null;
  is_active: boolean;
  expires_at?: string | null;
  last_used_at?: string | null;
  created_at?: string | null;
}

export interface CreateApiKeyPayload {
  name: string;
  scopes: string[];
  expiresInDays?: number;
}

export interface CreateApiKeyResponse {
  apiKey: TenantApiKeyDto;
  rawKey: string;
  secretKey?: string;
}

// ============================================================================
// 4. PROFILE, PASSWORD, MFA & SESSIONS TYPES
// ============================================================================

export interface UserProfileDto {
  userId: string;
  email: string;
  fullName: string;
  name: string;
  title?: string;
  timezone?: string;
  avatarUrl?: string | null;
  phoneNumber?: string;
  mfaEnabled: boolean;
  status: string;
  role: string;
}

export interface UpdateProfilePayload {
  fullName?: string;
  name?: string;
  title?: string;
  timezone?: string;
  avatarUrl?: string;
  phoneNumber?: string;
}

export interface ChangePasswordPayload {
  currentPassword: string;
  newPassword: string;
  revokeOtherSessions: boolean;
}

export interface MfaSetupResponse {
  otpauthUri: string;
  manualSecret: string;
  issuer: string;
}

export interface AuthSessionDto {
  sessionId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  activeTenantId?: string | null;
  createdAt?: string | null;
  lastActiveAt?: string | null;
  expiresAt?: string | null;
  isCurrent: boolean;
}

// ============================================================================
// 5. NOTIFICATIONS CENTER TYPES
// ============================================================================

export type NotificationCategory =
  | "APPROVALS"
  | "RADAR"
  | "ANOMALY"
  | "GOVERNANCE"
  | "GENERAL";

export type NotificationTone =
  | "neutral"
  | "auto"
  | "gate"
  | "danger"
  | "info"
  | "liquid"
  | "invested";

export interface NotificationItemDto {
  id: string;
  kind: string;
  category: NotificationCategory;
  severity: string;
  tone: NotificationTone;
  title: string;
  body: string;
  message: string;
  createdAt: string;
  read: boolean;
  href?: string;
}

export interface NotificationsListResponse {
  count: number;
  unreadCount: number;
  notifications: NotificationItemDto[];
}

// ============================================================================
// HELPERS
// ============================================================================

function parseSettings(raw: unknown): CompanySettings {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof raw === "object" ? (raw as CompanySettings) : {};
}

function normalizeTenant(raw: any): CompanyTenantRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const tenantId = raw.tenant_id || raw.tenantId || raw.companyId || raw.id;
  if (!tenantId) return null;
  return {
    tenant_id: String(tenantId),
    slug: String(raw.slug || ""),
    name: String(raw.name || tenantId),
    legal_name: raw.legal_name ?? raw.legalName ?? "",
    country: raw.country ?? "",
    status: String(raw.status || "ACTIVE"),
    settings: parseSettings(raw.settings),
    role: raw.role,
    created_at: raw.created_at ?? raw.createdAt,
    updated_at: raw.updated_at ?? raw.updatedAt,
  };
}

function normalizeScopes(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      return raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return [];
}

function extractIndexedArray(res: any): any[] | null {
  if (Array.isArray(res)) return res;
  if (Array.isArray(res?.data)) return res.data;
  if (Array.isArray(res?.roles)) return res.roles;
  if (res && typeof res === "object") {
    const numericKeys = Object.keys(res)
      .filter((k) => /^\d+$/.test(k))
      .sort((a, b) => Number(a) - Number(b));
    if (numericKeys.length > 0) {
      return numericKeys.map((k) => res[k]);
    }
  }
  return null;
}

function inferNotificationCategory(raw: any): NotificationCategory {
  const cat = String(raw?.category || "").trim().toUpperCase();
  if (cat === "APPROVALS" || cat === "RADAR" || cat === "ANOMALY" || cat === "GOVERNANCE") {
    return cat;
  }
  const haystack = `${raw?.kind || ""} ${raw?.type || ""} ${raw?.title || ""} ${raw?.body || raw?.message || ""}`.toUpperCase();
  if (haystack.includes("SPR") || haystack.includes("APPROVAL") || haystack.includes("SIGN")) {
    return "APPROVALS";
  }
  if (
    haystack.includes("RADAR") ||
    haystack.includes("SHORTFALL") ||
    haystack.includes("DUE") ||
    haystack.includes("INTAKE") ||
    haystack.includes("INVOICE") ||
    haystack.includes("BILL") ||
    haystack.includes("LIABILITY")
  ) {
    return "RADAR";
  }
  if (
    haystack.includes("ANOMALY") ||
    haystack.includes("ALERT") ||
    haystack.includes("DENIED") ||
    haystack.includes("TAMPER") ||
    haystack.includes("BREAKER") ||
    haystack.includes("DISPUTE") ||
    haystack.includes("FROZEN") ||
    haystack.includes("FAIL")
  ) {
    return "ANOMALY";
  }
  if (
    haystack.includes("GOVERNANCE") ||
    haystack.includes("POLICY") ||
    haystack.includes("READINESS") ||
    haystack.includes("CONTRACT") ||
    haystack.includes("AUDIT") ||
    haystack.includes("COMPLIANCE") ||
    haystack.includes("KEY") ||
    haystack.includes("MFA")
  ) {
    return "GOVERNANCE";
  }
  return "GENERAL";
}

function inferNotificationTone(raw: any): NotificationTone {
  const explicit = String(raw?.tone || "").trim().toLowerCase();
  if (
    explicit === "neutral" ||
    explicit === "auto" ||
    explicit === "gate" ||
    explicit === "danger" ||
    explicit === "info" ||
    explicit === "liquid" ||
    explicit === "invested"
  ) {
    return explicit;
  }
  const sev = String(raw?.severity || "").trim().toUpperCase();
  if (sev === "HIGH" || sev === "CRITICAL" || sev === "DANGER" || sev === "ERROR") {
    return "danger";
  }
  if (sev === "WARN" || sev === "WARNING" || sev === "MEDIUM") {
    return "gate";
  }
  if (sev === "SUCCESS" || sev === "OK") {
    return "auto";
  }
  return "info";
}

function inferNotificationHref(raw: any, category: NotificationCategory): string | undefined {
  if (typeof raw?.href === "string" && raw.href.trim().startsWith("/")) {
    return raw.href.trim();
  }
  switch (category) {
    case "APPROVALS":
      return "/approvals";
    case "RADAR":
      return "/payables/radar";
    case "ANOMALY":
      return "/governance/readiness";
    case "GOVERNANCE":
      return "/audit/trail";
    default:
      return undefined;
  }
}

// ============================================================================
// COMPANY & TENANT API
// ============================================================================

export async function getCompanyProfile(): Promise<ApiResponse<CompanyTenantRecord>> {
  const res = await apiRequest<any>("/api/company", { method: "GET" });
  if (!res.success) return res;
  const raw = res.tenant || res.company || res.data?.tenant || res.data?.company || res.data;
  const tenant = normalizeTenant(raw);
  if (!tenant) {
    return { ...res, success: false, error: "Invalid company payload returned by server." };
  }
  return { ...res, data: tenant, tenant, company: tenant };
}

export async function updateCompanyProfile(
  payload: UpdateCompanyPayload
): Promise<ApiResponse<CompanyTenantRecord>> {
  const res = await apiRequest<any>("/api/company", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
  if (!res.success) return res;
  const raw = res.tenant || res.company || res.data?.tenant || res.data?.company || res.data;
  const tenant = normalizeTenant(raw);
  return {
    ...res,
    data: tenant ?? undefined,
    tenant: tenant ?? undefined,
    company: tenant ?? undefined,
  };
}

export async function listTenants(): Promise<ApiResponse<CompanyTenantRecord[]>> {
  const res = await apiRequest<any>("/api/tenants", { method: "GET" });
  if (!res.success) return res;
  const rawList = Array.isArray(res.tenants)
    ? res.tenants
    : Array.isArray(res.data?.tenants)
    ? res.data.tenants
    : Array.isArray(res.data)
    ? res.data
    : [];
  const tenants = rawList
    .map(normalizeTenant)
    .filter((t: CompanyTenantRecord | null): t is CompanyTenantRecord => t !== null);
  return { ...res, data: tenants, tenants };
}

export async function createTenant(
  payload: CreateTenantPayload
): Promise<ApiResponse<CompanyTenantRecord>> {
  const res = await apiRequest<any>("/api/tenants", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  if (!res.success) return res;
  const raw = res.tenant || res.data?.tenant || res.data;
  const tenant = normalizeTenant(raw);
  if (!tenant) {
    return { ...res, success: false, error: "Invalid tenant payload returned by server." };
  }
  return { ...res, data: tenant, tenant };
}

export async function switchCompany(tenantId: string): Promise<ApiResponse<any>> {
  return apiRequest<any>("/api/auth/switch-company", {
    method: "POST",
    body: JSON.stringify({ tenantId, companyId: tenantId }),
  });
}

// ============================================================================
// TEAM & RBAC API
// ============================================================================

export async function listTeamRoles(): Promise<ApiResponse<TeamRoleDefinition[]>> {
  const res = await apiRequest<any>("/api/team/roles", { method: "GET" });
  if (!res.success) return res;
  const arr = extractIndexedArray(res) ?? [];
  const normalized: TeamRoleDefinition[] = arr
    .filter((item) => item && typeof item === "object" && item.role)
    .map((item) => ({
      role: String(item.role),
      description: String(item.description || ""),
      permissions: Array.isArray(item.permissions) ? item.permissions.map(String) : [],
    }));
  return { ...res, data: normalized };
}

export async function listTeamMembers(): Promise<ApiResponse<TeamMemberRecord[]>> {
  const res = await apiRequest<any>("/api/team/members", { method: "GET" });
  if (!res.success) return res;
  const rawList = Array.isArray(res.members)
    ? res.members
    : Array.isArray(res.data?.members)
    ? res.data.members
    : Array.isArray(res.data)
    ? res.data
    : [];
  return { ...res, data: rawList as TeamMemberRecord[] };
}

export async function inviteTeamMember(payload: {
  email: string;
  role: string;
}): Promise<ApiResponse<InviteMemberResponse>> {
  const res = await apiRequest<any>("/api/team/invites", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  if (!res.success) return res;
  const data: InviteMemberResponse = {
    invitation: res.invitation || res.data?.invitation,
    inviteToken: String(res.inviteToken || res.data?.inviteToken || ""),
    inviteUrl: String(res.inviteUrl || res.data?.inviteUrl || ""),
  };
  return { ...res, data };
}

export async function listTeamInvitations(): Promise<ApiResponse<TeamInvitationRecord[]>> {
  const res = await apiRequest<any>("/api/team/invitations", { method: "GET" });
  if (!res.success) return res;
  const rawList = Array.isArray(res.invitations)
    ? res.invitations
    : Array.isArray(res.data?.invitations)
    ? res.data.invitations
    : Array.isArray(res.data)
    ? res.data
    : [];
  return { ...res, data: rawList as TeamInvitationRecord[] };
}

export async function updateTeamMemberRole(
  userId: string,
  role: string
): Promise<ApiResponse<any>> {
  return apiRequest<any>(
    `/api/v1/teams/members/${encodeURIComponent(userId)}/role`,
    {
      method: "PUT",
      body: JSON.stringify({ role }),
    }
  );
}

export async function removeTeamMember(userId: string): Promise<ApiResponse<any>> {
  return apiRequest<any>(
    `/api/v1/teams/members/${encodeURIComponent(userId)}`,
    {
      method: "DELETE",
    }
  );
}

export async function revokeTeamInvitation(invitationId: string): Promise<ApiResponse<any>> {
  return apiRequest<any>(
    `/api/v1/teams/invitations/${encodeURIComponent(invitationId)}`,
    {
      method: "DELETE",
    }
  );
}

// ============================================================================
// API KEYS API
// ============================================================================

export async function listApiKeys(): Promise<ApiResponse<TenantApiKeyDto[]>> {
  const res = await apiRequest<any>("/api/api-keys", { method: "GET" });
  if (!res.success) return res;
  const rawList = Array.isArray(res.apiKeys)
    ? res.apiKeys
    : Array.isArray(res.data?.apiKeys)
    ? res.data.apiKeys
    : Array.isArray(res.data)
    ? res.data
    : [];
  const normalized: TenantApiKeyDto[] = rawList.map((k: any) => ({
    key_id: String(k.key_id ?? k.keyId ?? ""),
    tenant_id: k.tenant_id ?? k.tenantId,
    name: String(k.name ?? k.label ?? "API Key"),
    key_prefix: String(k.key_prefix ?? k.prefix ?? ""),
    scopes: normalizeScopes(k.scopes),
    created_by_user_id: k.created_by_user_id ?? k.createdByUserId ?? null,
    is_active: k.is_active !== undefined ? Boolean(k.is_active) : k.status !== "REVOKED",
    expires_at: k.expires_at ?? k.expiresAt ?? null,
    last_used_at: k.last_used_at ?? k.lastUsedAt ?? null,
    created_at: k.created_at ?? k.createdAt ?? null,
  }));
  return { ...res, data: normalized, apiKeys: normalized };
}

export async function createApiKey(
  payload: CreateApiKeyPayload
): Promise<ApiResponse<CreateApiKeyResponse>> {
  const res = await apiRequest<any>("/api/api-keys", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  if (!res.success) return res;
  const rawKey = String(res.rawKey || res.secretKey || res.secret || res.data?.rawKey || "");
  const rawApiKey = res.apiKey || res.data?.apiKey || {};
  const apiKey: TenantApiKeyDto = {
    key_id: String(rawApiKey.key_id ?? rawApiKey.keyId ?? ""),
    tenant_id: rawApiKey.tenant_id,
    name: String(rawApiKey.name ?? payload.name),
    key_prefix: String(rawApiKey.key_prefix ?? rawKey.slice(0, 12)),
    scopes: normalizeScopes(rawApiKey.scopes ?? payload.scopes),
    created_by_user_id: rawApiKey.created_by_user_id ?? null,
    is_active: rawApiKey.is_active !== undefined ? Boolean(rawApiKey.is_active) : true,
    expires_at: rawApiKey.expires_at ?? null,
    last_used_at: rawApiKey.last_used_at ?? null,
    created_at: rawApiKey.created_at ?? new Date().toISOString(),
  };
  return {
    ...res,
    data: { apiKey, rawKey, secretKey: rawKey },
    apiKey,
    rawKey,
    secretKey: rawKey,
  };
}

export async function revokeApiKey(keyId: string): Promise<ApiResponse<any>> {
  return apiRequest<any>(`/api/api-keys/${encodeURIComponent(keyId)}`, {
    method: "DELETE",
  });
}

// ============================================================================
// AUTH PROFILE, PASSWORD, MFA & SESSIONS API
// ============================================================================

export async function getAuthProfile(): Promise<ApiResponse<UserProfileDto>> {
  const res = await apiRequest<any>("/api/auth/profile", { method: "GET" });
  if (!res.success) return res;
  const raw = res.profile || res.data?.profile || res.user || res.data || {};
  const profile: UserProfileDto = {
    userId: String(raw.userId ?? raw.user_id ?? raw.id ?? ""),
    email: String(raw.email ?? ""),
    fullName: String(raw.fullName ?? raw.full_name ?? raw.name ?? ""),
    name: String(raw.name ?? raw.fullName ?? raw.full_name ?? ""),
    title: raw.title ?? "",
    timezone: raw.timezone ?? "UTC",
    avatarUrl: raw.avatarUrl ?? raw.avatar_url ?? null,
    phoneNumber: raw.phoneNumber ?? raw.phone_number ?? "",
    mfaEnabled: Boolean(raw.mfaEnabled ?? raw.mfa_enabled ?? false),
    status: String(raw.status ?? "ACTIVE"),
    role: String(raw.role ?? "VIEWER"),
  };
  return { ...res, data: profile, profile };
}

export async function updateAuthProfile(
  payload: UpdateProfilePayload
): Promise<ApiResponse<UserProfileDto>> {
  const res = await apiRequest<any>("/api/auth/profile", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
  if (!res.success) return res;
  const raw = res.profile || res.data?.profile || res.data || {};
  const profile: UserProfileDto = {
    userId: String(raw.userId ?? raw.user_id ?? ""),
    email: String(raw.email ?? ""),
    fullName: String(raw.fullName ?? raw.full_name ?? payload.fullName ?? ""),
    name: String(raw.name ?? raw.fullName ?? payload.fullName ?? ""),
    title: raw.title ?? payload.title ?? "",
    timezone: raw.timezone ?? payload.timezone ?? "UTC",
    avatarUrl: raw.avatarUrl ?? raw.avatar_url ?? null,
    phoneNumber: raw.phoneNumber ?? raw.phone_number ?? payload.phoneNumber ?? "",
    mfaEnabled: Boolean(raw.mfaEnabled ?? raw.mfa_enabled ?? false),
    status: String(raw.status ?? "ACTIVE"),
    role: String(raw.role ?? "VIEWER"),
  };
  return { ...res, data: profile, profile };
}

export async function changeAuthPassword(
  payload: ChangePasswordPayload
): Promise<ApiResponse<any>> {
  return apiRequest<any>("/api/auth/password", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function setupAuthMfa(): Promise<ApiResponse<MfaSetupResponse>> {
  const res = await apiRequest<any>("/api/auth/mfa/setup", {
    method: "POST",
    body: JSON.stringify({}),
  });
  if (!res.success) return res;
  const raw = res.data || res;
  const data: MfaSetupResponse = {
    otpauthUri: String(raw.otpauthUri || res.otpauthUri || ""),
    manualSecret: String(raw.manualSecret || res.manualSecret || ""),
    issuer: String(raw.issuer || res.issuer || "BizArc Treasury"),
  };
  return { ...res, data };
}

export async function verifyAuthMfa(code: string): Promise<ApiResponse<any>> {
  return apiRequest<any>("/api/auth/mfa/verify", {
    method: "POST",
    body: JSON.stringify({ code }),
  });
}

export async function disableAuthMfa(payload: {
  password?: string;
  code?: string;
}): Promise<ApiResponse<any>> {
  return apiRequest<any>("/api/auth/mfa/disable", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function listAuthSessions(): Promise<ApiResponse<AuthSessionDto[]>> {
  const res = await apiRequest<any>("/api/auth/sessions", { method: "GET" });
  if (!res.success) return res;
  const rawList = Array.isArray(res.sessions)
    ? res.sessions
    : Array.isArray(res.data?.sessions)
    ? res.data.sessions
    : Array.isArray(res.data)
    ? res.data
    : [];
  const sessions: AuthSessionDto[] = rawList.map((s: any) => ({
    sessionId: String(s.sessionId ?? s.session_id ?? s.id ?? ""),
    ipAddress: s.ipAddress ?? s.ip_address ?? s.ip ?? null,
    userAgent: s.userAgent ?? s.user_agent ?? null,
    activeTenantId: s.activeTenantId ?? s.active_tenant_id ?? null,
    createdAt: s.createdAt ?? s.created_at ?? null,
    lastActiveAt: s.lastActiveAt ?? s.last_active_at ?? null,
    expiresAt: s.expiresAt ?? s.expires_at ?? null,
    isCurrent: Boolean(s.isCurrent ?? s.is_current ?? s.current ?? false),
  }));
  return { ...res, data: sessions, sessions };
}

export async function revokeAuthSession(sessionId: string): Promise<ApiResponse<any>> {
  return apiRequest<any>(`/api/auth/sessions/${encodeURIComponent(sessionId)}`, {
    method: "DELETE",
  });
}

// ============================================================================
// NOTIFICATIONS CENTER API
// ============================================================================

export async function listNotifications(): Promise<ApiResponse<NotificationsListResponse>> {
  const res = await apiRequest<any>("/api/notifications", { method: "GET" });
  if (!res.success) return res;
  const rawList = Array.isArray(res.notifications)
    ? res.notifications
    : Array.isArray(res.data?.notifications)
    ? res.data.notifications
    : Array.isArray(res.data)
    ? res.data
    : [];

  const notifications: NotificationItemDto[] = rawList.map((n: any, idx: number) => {
    const category = inferNotificationCategory(n);
    const tone = inferNotificationTone(n);
    const body = String(n.body ?? n.message ?? n.detail ?? "");
    return {
      id: String(n.id ?? `notif-${idx}`),
      kind: String(n.kind ?? n.type ?? category),
      category,
      severity: String(n.severity ?? (tone === "danger" ? "HIGH" : "INFO")),
      tone,
      title: String(n.title ?? "Notification"),
      body,
      message: String(n.message ?? body),
      createdAt: n.createdAt ? String(n.createdAt) : new Date().toISOString(),
      read: Boolean(n.read),
      href: inferNotificationHref(n, category),
    };
  });

  const unreadCount =
    typeof res.unreadCount === "number"
      ? res.unreadCount
      : notifications.filter((n) => !n.read).length;

  return {
    ...res,
    data: {
      count: typeof res.count === "number" ? res.count : notifications.length,
      unreadCount,
      notifications,
    },
  };
}

export async function markNotificationReadApi(notificationId: string): Promise<ApiResponse<any>> {
  return apiRequest<any>("/api/notifications/read", {
    method: "POST",
    body: JSON.stringify({ notificationId }),
  });
}

export async function markAllNotificationsReadApi(): Promise<ApiResponse<any>> {
  const res = await apiRequest<any>("/api/notifications/read-all", {
    method: "POST",
    body: JSON.stringify({}),
  });
  if (!res.success && (res.status === 404 || res.status === 405)) {
    return apiRequest<any>("/api/notifications/read", {
      method: "POST",
      body: JSON.stringify({ all: true }),
    });
  }
  return res;
}
