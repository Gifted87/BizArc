import type { DomainRouter, RouteContext } from "./types.js";
import { DbClient } from "../../database/dbClient.js";
import { encryptSecret, decryptSecret } from "../../security/secretCipher.js";
import { PasswordHasher } from "../../security/passwordHasher.js";
import {
  generateTotpSecret,
  buildOtpAuthUri,
  verifyTotpCode,
} from "../../security/totp.js";

const SAFE_PROFILE_COLUMNS = `
  user_id, email, full_name, title, timezone, avatar_url, phone_number,
  is_system_admin, mfa_enabled, status, created_at, updated_at
`;

let schemaReadyPromise: Promise<void> | null = null;

/**
 * Ensures additive Phase 6 schema columns and tables exist (cached once per process).
 * Widens users.mfa_secret from VARCHAR(128) to TEXT to hold AES-256-GCM encrypted secrets.
 */
async function ensureAuthProfileSchema(): Promise<void> {
  if (!schemaReadyPromise) {
    schemaReadyPromise = (async () => {
      await DbClient.query(`
        ALTER TABLE users
          ADD COLUMN IF NOT EXISTS title VARCHAR(128),
          ADD COLUMN IF NOT EXISTS timezone VARCHAR(64) DEFAULT 'UTC',
          ADD COLUMN IF NOT EXISTS mfa_pending_secret TEXT;
      `);
      await DbClient.query(`
        ALTER TABLE users ALTER COLUMN mfa_secret TYPE TEXT;
      `);
      await DbClient.query(`
        CREATE TABLE IF NOT EXISTS user_notification_reads (
          user_id VARCHAR(64) NOT NULL,
          company_id VARCHAR(64) NOT NULL,
          notification_id VARCHAR(128) NOT NULL,
          read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (user_id, company_id, notification_id)
        );
      `);
    })().catch((err) => {
      schemaReadyPromise = null;
      throw err;
    });
  }
  return schemaReadyPromise;
}

async function safeParseBody<T extends Record<string, any>>(
  ctx: RouteContext
): Promise<T | null> {
  try {
    const parsed = await ctx.parseBody<T>();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      ctx.sendJson(400, {
        success: false,
        error: "INVALID_JSON_BODY",
      });
      return null;
    }
    return parsed;
  } catch {
    ctx.sendJson(400, {
      success: false,
      error: "INVALID_JSON_BODY",
    });
    return null;
  }
}

function requireUserAuth(ctx: RouteContext): string | null {
  const userId = ctx.auth?.user?.user_id;
  if (!userId) {
    ctx.sendJson(401, {
      success: false,
      error: "USER_AUTH_REQUIRED",
      message: "Authenticated user session required.",
    });
    return null;
  }
  return userId;
}

function mapSafeProfile(row: any, ctx: RouteContext) {
  return {
    userId: row.user_id,
    email: row.email,
    fullName: row.full_name,
    name: row.full_name,
    title: row.title ?? null,
    timezone: row.timezone || "UTC",
    avatarUrl: row.avatar_url ?? null,
    phoneNumber: row.phone_number ?? null,
    mfaEnabled: Boolean(row.mfa_enabled),
    status: row.status,
    role: ctx.auth.role || ctx.auth.session?.role || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function matchAuthRoute(pathname: string, suffix: string): boolean {
  return pathname === `/api/auth${suffix}` || pathname === `/api/v1/auth${suffix}`;
}

function matchNotificationRoute(pathname: string, suffix = ""): boolean {
  return (
    pathname === `/api/notifications${suffix}` ||
    pathname === `/api/v1/notifications${suffix}`
  );
}

async function recordMfaAuditEvent(
  companyId: string,
  userId: string,
  actionType: string,
  reason: string,
  preState: Record<string, unknown>,
  postState: Record<string, unknown>
): Promise<void> {
  try {
    const accRes = await DbClient.query<{ account_id: string }>(
      `SELECT account_id FROM treasury_accounts WHERE company_id = $1 ORDER BY created_at ASC LIMIT 1;`,
      [companyId]
    );
    const accountId = accRes.rows[0]?.account_id ?? null;

    await DbClient.query(
      `INSERT INTO account_agent_audit_log (
         account_id, company_id, action_type, amount_usdc, is_autonomous,
         reason, pre_state_snapshot, post_state_snapshot, actor_agent
       ) VALUES ($1, $2, $3, 0, FALSE, $4, $5, $6, $7);`,
      [
        accountId,
        companyId,
        actionType,
        reason,
        JSON.stringify(preState),
        JSON.stringify(postState),
        userId,
      ]
    );
  } catch {
    // Best-effort audit logging must never fail MFA state transitions.
  }
}

export interface NotificationItem {
  id: string;
  kind: string;
  category: "APPROVALS" | "RADAR" | "ANOMALY" | "GOVERNANCE";
  severity: "INFO" | "HIGH" | "CRITICAL";
  tone: "neutral" | "gate" | "danger";
  title: string;
  body: string;
  message: string;
  createdAt: string | Date;
  read: boolean;
  href: string;
}

async function buildTenantNotifications(
  companyId: string,
  userId: string
): Promise<NotificationItem[]> {
  const byId = new Map<string, Omit<NotificationItem, "read">>();

  const addNotification = (item: Omit<NotificationItem, "read">) => {
    if (!byId.has(item.id)) {
      byId.set(item.id, item);
    }
  };

  // (a) Pending SPRS Approvals
  try {
    const res = await DbClient.query<{
      request_id: string;
      action_type: string;
      reason: string;
      amount_usdc: string | number;
      created_at: Date;
    }>(
      `SELECT request_id, action_type, reason, amount_usdc, created_at
       FROM permission_requests
       WHERE company_id = $1 AND status = 'PENDING'
       ORDER BY created_at DESC
       LIMIT 25;`,
      [companyId]
    );
    for (const row of res.rows) {
      const amount = Number(row.amount_usdc || 0).toFixed(2);
      const body = row.reason || `Pending approval for $${amount} USDC`;
      addNotification({
        id: `approval:${row.request_id}`,
        kind: "PENDING_APPROVAL",
        category: "APPROVALS",
        severity: "HIGH",
        tone: "gate",
        title: `Approval required: ${String(row.action_type || "ACTION").replace(/_/g, " ")}`,
        body,
        message: body,
        createdAt: row.created_at || new Date(),
        href: "/approvals",
      });
    }
  } catch {
    // Degrade gracefully if query fails
  }

  // (b) Overdue / 48h Preflight Radar Liabilities
  try {
    const res = await DbClient.query<{
      liability_id: string;
      title: string;
      vendor_id: string;
      amount_usdc: string | number;
      due_date: Date;
      status: string;
      account_name: string | null;
    }>(
      `SELECT l.liability_id, l.title, l.vendor_id, l.amount_usdc, l.due_date, l.status, t.name AS account_name
       FROM account_liabilities l
       LEFT JOIN treasury_accounts t ON l.account_id = t.account_id
       WHERE l.company_id = $1
         AND l.due_date <= NOW() + INTERVAL '48 hours'
         AND l.status IN ('SCHEDULED', 'AWAITING_APPROVAL')
       ORDER BY l.due_date ASC
       LIMIT 25;`,
      [companyId]
    );
    const nowMs = Date.now();
    for (const row of res.rows) {
      const dueMs = new Date(row.due_date).getTime();
      const isOverdue = Number.isFinite(dueMs) && dueMs < nowMs;
      const amount = Number(row.amount_usdc || 0).toFixed(2);
      const acctSuffix = row.account_name ? ` on ${row.account_name}` : "";
      const body = `$${amount} USDC (${row.vendor_id})${acctSuffix}`;
      addNotification({
        id: `radar:${row.liability_id}`,
        kind: isOverdue ? "LIABILITY_OVERDUE" : "LIABILITY_PREFLIGHT_48H",
        category: "RADAR",
        severity: isOverdue ? "CRITICAL" : "HIGH",
        tone: isOverdue ? "danger" : "gate",
        title: isOverdue ? `Overdue payable: ${row.title}` : `Due within 48h: ${row.title}`,
        body,
        message: body,
        createdAt: row.due_date || new Date(),
        href: "/payables/radar",
      });
    }
  } catch {
    // Degrade gracefully
  }

  // (c) Anomalies, Pending Recurring Proposals, Disputed Liabilities & Alert Audit Events
  try {
    const propRes = await DbClient.query<{
      proposal_id: string;
      action_type: string;
      vendor_id: string;
      proposed_by: string;
      details: Record<string, any> | null;
      created_at: Date;
    }>(
      `SELECT proposal_id, action_type, vendor_id, proposed_by, details, created_at
       FROM recurring_liability_proposals
       WHERE company_id = $1 AND status IN ('PENDING_HUMAN_APPROVAL', 'PENDING')
       ORDER BY created_at DESC
       LIMIT 20;`,
      [companyId]
    );
    for (const row of propRes.rows) {
      const titleDetail =
        row.details && typeof row.details.title === "string"
          ? row.details.title
          : row.vendor_id;
      const body = `${row.action_type} recurring proposal by ${row.proposed_by} for ${titleDetail}`;
      addNotification({
        id: `proposal:${row.proposal_id}`,
        kind: "RECURRING_PROPOSAL_PENDING",
        category: "ANOMALY",
        severity: "HIGH",
        tone: "danger",
        title: `Recurring change review: ${titleDetail}`,
        body,
        message: body,
        createdAt: row.created_at || new Date(),
        href: "/payables/intake",
      });
    }
  } catch {
    // Degrade gracefully
  }

  try {
    const disputeRes = await DbClient.query<{
      liability_id: string;
      title: string;
      vendor_id: string;
      amount_usdc: string | number;
      created_at: Date;
    }>(
      `SELECT liability_id, title, vendor_id, amount_usdc, created_at
       FROM account_liabilities
       WHERE company_id = $1 AND status = 'UNMATCHED_DISPUTED'
       ORDER BY created_at DESC
       LIMIT 20;`,
      [companyId]
    );
    for (const row of disputeRes.rows) {
      const amount = Number(row.amount_usdc || 0).toFixed(2);
      const body = `Unmatched or disputed payable ($${amount} USDC) for vendor ${row.vendor_id}`;
      addNotification({
        id: `dispute:${row.liability_id}`,
        kind: "LIABILITY_DISPUTED",
        category: "ANOMALY",
        severity: "HIGH",
        tone: "danger",
        title: `Disputed payable: ${row.title}`,
        body,
        message: body,
        createdAt: row.created_at || new Date(),
        href: "/payables/intake",
      });
    }
  } catch {
    // Degrade gracefully
  }

  try {
    const anomalyAuditRes = await DbClient.query<{
      log_id: string | number;
      action_type: string;
      reason: string;
      actor_agent: string;
      timestamp: Date;
    }>(
      `SELECT log_id, action_type, reason, actor_agent, timestamp
       FROM account_agent_audit_log
       WHERE company_id = $1
         AND (
           action_type ILIKE '%ANOMALY%'
           OR action_type ILIKE '%PRICE_HIKE%'
           OR action_type ILIKE '%ALERT%'
           OR action_type ILIKE '%DENIED%'
           OR action_type ILIKE '%DISPUTE%'
         )
       ORDER BY timestamp DESC
       LIMIT 20;`,
      [companyId]
    );
    for (const row of anomalyAuditRes.rows) {
      const body =
        row.reason || `${row.actor_agent || "Agent"} recorded ${row.action_type}`;
      addNotification({
        id: `audit:${String(row.log_id)}`,
        kind: row.action_type,
        category: "ANOMALY",
        severity: "HIGH",
        tone: "danger",
        title: String(row.action_type || "ANOMALY").replace(/_/g, " "),
        body,
        message: body,
        createdAt: row.timestamp || new Date(),
        href: "/payables/intake",
      });
    }
  } catch {
    // Degrade gracefully
  }

  // (d) Governance / Circuit Breaker State
  try {
    const govRes = await DbClient.query<{
      id: string;
      circuit_breaker_active: boolean;
      emergency_reason: string | null;
      emergency_triggered_at: Date | null;
      updated_at: Date;
    }>(
      `SELECT id, circuit_breaker_active, emergency_reason, emergency_triggered_at, updated_at
       FROM system_governance_state
       WHERE (id = $1 OR id = 'default') AND circuit_breaker_active = TRUE
       ORDER BY CASE WHEN id = $1 THEN 0 ELSE 1 END
       LIMIT 1;`,
      [companyId]
    );
    for (const row of govRes.rows) {
      const body =
        row.emergency_reason ||
        "Autonomous treasury execution is paused due to active governance circuit breaker.";
      addNotification({
        id: `governance:breaker:${row.id}`,
        kind: "CIRCUIT_BREAKER_ACTIVE",
        category: "GOVERNANCE",
        severity: "CRITICAL",
        tone: "danger",
        title: "Circuit breaker active",
        body,
        message: body,
        createdAt: row.emergency_triggered_at || row.updated_at || new Date(),
        href: "/governance/readiness",
      });
    }
  } catch {
    // Degrade gracefully
  }

  // (e) Recent Audit / Chain Events
  try {
    const auditRes = await DbClient.query<{
      log_id: string | number;
      action_type: string;
      reason: string;
      actor_agent: string;
      timestamp: Date;
    }>(
      `SELECT log_id, action_type, reason, actor_agent, timestamp
       FROM account_agent_audit_log
       WHERE company_id = $1
       ORDER BY timestamp DESC
       LIMIT 25;`,
      [companyId]
    );
    for (const row of auditRes.rows) {
      const isAlert = /ANOMALY|PRICE_HIKE|ALERT|DENIED|DISPUTE/i.test(
        String(row.action_type || "")
      );
      const body =
        row.reason || `${row.actor_agent || "Agent"} recorded ${row.action_type}`;
      addNotification({
        id: `audit:${String(row.log_id)}`,
        kind: row.action_type,
        category: isAlert ? "ANOMALY" : "GOVERNANCE",
        severity: isAlert ? "HIGH" : "INFO",
        tone: isAlert ? "danger" : "neutral",
        title: String(row.action_type || "AUDIT_EVENT").replace(/_/g, " "),
        body,
        message: body,
        createdAt: row.timestamp || new Date(),
        href: "/audit/trail",
      });
    }
  } catch {
    // Degrade gracefully
  }

  // Join read receipts for this user + company
  const readIds = new Set<string>();
  try {
    const readRes = await DbClient.query<{ notification_id: string }>(
      `SELECT notification_id
       FROM user_notification_reads
       WHERE user_id = $1 AND company_id = $2;`,
      [userId, companyId]
    );
    for (const r of readRes.rows) {
      readIds.add(r.notification_id);
    }
  } catch {
    // Degrade gracefully
  }

  const items: NotificationItem[] = Array.from(byId.values()).map((item) => ({
    ...item,
    read: readIds.has(item.id),
  }));

  items.sort((a, b) => {
    const ta = new Date(a.createdAt).getTime();
    const tb = new Date(b.createdAt).getTime();
    return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
  });

  return items;
}

async function markNotificationIdsRead(
  userId: string,
  companyId: string,
  ids: string[]
): Promise<void> {
  if (ids.length === 0) return;
  await DbClient.query(
    `INSERT INTO user_notification_reads (user_id, company_id, notification_id)
     SELECT $1, $2, unnest($3::text[])
     ON CONFLICT (user_id, company_id, notification_id) DO NOTHING;`,
    [userId, companyId, ids]
  );
}

/**
 * Phase 6 Domain Router:
 * - Operator Profile & Preferences (/api/auth/profile)
 * - Password Management (/api/auth/password)
 * - TOTP MFA Setup, Verification & Disable (/api/auth/mfa/*)
 * - Active Session Management (/api/auth/sessions, /api/auth/sessions/:sessionId)
 * - Persistent Tenant-Scoped Notifications Inbox (/api/notifications*)
 */
export const authProfileRoutes: DomainRouter = async (
  ctx: RouteContext
): Promise<boolean> => {
  const { pathname, method } = ctx;

  // 1. GET /api/auth/profile
  if (matchAuthRoute(pathname, "/profile") && method === "GET") {
    const userId = requireUserAuth(ctx);
    if (!userId) return true;

    try {
      await ensureAuthProfileSchema();
      const res = await DbClient.query(
        `SELECT ${SAFE_PROFILE_COLUMNS} FROM users WHERE user_id = $1 LIMIT 1;`,
        [userId]
      );
      if (res.rows.length === 0) {
        ctx.sendJson(404, { success: false, error: "USER_NOT_FOUND" });
        return true;
      }
      const profile = mapSafeProfile(res.rows[0], ctx);
      ctx.sendJson(200, { success: true, profile, user: profile });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "PROFILE_FETCH_FAILED",
        message: err?.message || "Failed to load user profile.",
      });
    }
    return true;
  }

  // 2. PUT /api/auth/profile
  if (matchAuthRoute(pathname, "/profile") && method === "PUT") {
    const userId = requireUserAuth(ctx);
    if (!userId) return true;

    const body = await safeParseBody<Record<string, any>>(ctx);
    if (!body) return true;

    try {
      await ensureAuthProfileSchema();

      const rawFullName =
        body.fullName !== undefined ? body.fullName : body.name;
      const setClauses: string[] = [];
      const values: any[] = [];

      if (rawFullName !== undefined) {
        if (typeof rawFullName !== "string" || rawFullName.trim().length === 0) {
          ctx.sendJson(400, {
            success: false,
            error: "INVALID_FULL_NAME",
            message: "fullName must be a non-empty string.",
          });
          return true;
        }
        values.push(rawFullName.trim());
        setClauses.push(`full_name = $${values.length}`);
      }

      if (body.title !== undefined) {
        if (body.title !== null && typeof body.title !== "string") {
          ctx.sendJson(400, {
            success: false,
            error: "INVALID_TITLE",
            message: "title must be a string or null.",
          });
          return true;
        }
        values.push(body.title === null ? null : body.title.trim() || null);
        setClauses.push(`title = $${values.length}`);
      }

      if (body.timezone !== undefined) {
        if (body.timezone !== null && typeof body.timezone !== "string") {
          ctx.sendJson(400, {
            success: false,
            error: "INVALID_TIMEZONE",
            message: "timezone must be a string or null.",
          });
          return true;
        }
        const tz =
          typeof body.timezone === "string" && body.timezone.trim().length > 0
            ? body.timezone.trim()
            : "UTC";
        values.push(tz);
        setClauses.push(`timezone = $${values.length}`);
      }

      if (body.avatarUrl !== undefined) {
        if (body.avatarUrl !== null && typeof body.avatarUrl !== "string") {
          ctx.sendJson(400, {
            success: false,
            error: "INVALID_AVATAR_URL",
            message: "avatarUrl must be a string or null.",
          });
          return true;
        }
        values.push(
          body.avatarUrl === null ? null : body.avatarUrl.trim() || null
        );
        setClauses.push(`avatar_url = $${values.length}`);
      }

      if (body.phoneNumber !== undefined) {
        if (body.phoneNumber !== null && typeof body.phoneNumber !== "string") {
          ctx.sendJson(400, {
            success: false,
            error: "INVALID_PHONE_NUMBER",
            message: "phoneNumber must be a string or null.",
          });
          return true;
        }
        values.push(
          body.phoneNumber === null ? null : body.phoneNumber.trim() || null
        );
        setClauses.push(`phone_number = $${values.length}`);
      }

      let row: any;
      if (setClauses.length === 0) {
        const res = await DbClient.query(
          `SELECT ${SAFE_PROFILE_COLUMNS} FROM users WHERE user_id = $1 LIMIT 1;`,
          [userId]
        );
        row = res.rows[0];
      } else {
        setClauses.push("updated_at = NOW()");
        values.push(userId);
        const res = await DbClient.query(
          `UPDATE users
           SET ${setClauses.join(", ")}
           WHERE user_id = $${values.length}
           RETURNING ${SAFE_PROFILE_COLUMNS};`,
          values
        );
        row = res.rows[0];
      }

      if (!row) {
        ctx.sendJson(404, { success: false, error: "USER_NOT_FOUND" });
        return true;
      }

      const profile = mapSafeProfile(row, ctx);
      ctx.sendJson(200, { success: true, profile, user: profile });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "PROFILE_UPDATE_FAILED",
        message: err?.message || "Failed to update user profile.",
      });
    }
    return true;
  }

  // 3. POST /api/auth/password
  if (matchAuthRoute(pathname, "/password") && method === "POST") {
    const userId = requireUserAuth(ctx);
    if (!userId) return true;

    const body = await safeParseBody<{
      currentPassword?: unknown;
      newPassword?: unknown;
      revokeOtherSessions?: unknown;
    }>(ctx);
    if (!body) return true;

    if (typeof body.newPassword !== "string" || body.newPassword.length < 10) {
      ctx.sendJson(400, {
        success: false,
        error: "PASSWORD_TOO_SHORT",
        message: "New password must be at least 10 characters.",
      });
      return true;
    }

    try {
      await ensureAuthProfileSchema();
      const userRes = await DbClient.query<{ password_hash: string }>(
        `SELECT password_hash FROM users WHERE user_id = $1 LIMIT 1;`,
        [userId]
      );
      if (userRes.rows.length === 0) {
        ctx.sendJson(404, { success: false, error: "USER_NOT_FOUND" });
        return true;
      }

      const storedHash = userRes.rows[0].password_hash;
      const currentPassword =
        typeof body.currentPassword === "string" ? body.currentPassword : "";

      if (
        !storedHash ||
        storedHash === "WALLET_AUTH_NO_PASSWORD" ||
        !currentPassword ||
        !(await PasswordHasher.verifyPassword(currentPassword, storedHash))
      ) {
        ctx.sendJson(401, {
          success: false,
          error: "INVALID_CURRENT_PASSWORD",
          message: "Current password verification failed.",
        });
        return true;
      }

      const newHash = await PasswordHasher.hashPassword(body.newPassword);
      await DbClient.query(
        `UPDATE users SET password_hash = $1, updated_at = NOW() WHERE user_id = $2;`,
        [newHash, userId]
      );

      let revokedOtherSessions = 0;
      if (body.revokeOtherSessions === true && ctx.auth.session?.token) {
        const currentHash = PasswordHasher.hashToken(ctx.auth.session.token);
        const delRes = await DbClient.query(
          `DELETE FROM user_sessions WHERE user_id = $1 AND token_hash != $2;`,
          [userId, currentHash]
        );
        revokedOtherSessions = delRes.rowCount ?? 0;
      }

      ctx.sendJson(200, {
        success: true,
        updated: true,
        revokedOtherSessions,
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "PASSWORD_UPDATE_FAILED",
        message: err?.message || "Failed to update password.",
      });
    }
    return true;
  }

  // 4. POST /api/auth/mfa/setup
  if (matchAuthRoute(pathname, "/mfa/setup") && method === "POST") {
    const userId = requireUserAuth(ctx);
    if (!userId) return true;

    try {
      await ensureAuthProfileSchema();
      const userRes = await DbClient.query<{
        mfa_enabled: boolean;
        mfa_secret: string | null;
        password_hash: string | null;
        email: string;
      }>(
        `SELECT mfa_enabled, mfa_secret, password_hash, email FROM users WHERE user_id = $1 LIMIT 1;`,
        [userId]
      );
      if (userRes.rows.length === 0) {
        ctx.sendJson(404, { success: false, error: "USER_NOT_FOUND" });
        return true;
      }

      const row = userRes.rows[0];
      if (row.mfa_enabled && row.mfa_secret) {
        const body = await safeParseBody<{
          currentPassword?: unknown;
          currentMfaCode?: unknown;
          currentCode?: unknown;
        }>(ctx);
        if (!body) return true;

        const currentPassword =
          typeof body.currentPassword === "string" ? body.currentPassword : "";
        const rawCode =
          (typeof body.currentMfaCode === "string" || typeof body.currentMfaCode === "number"
            ? String(body.currentMfaCode).trim()
            : "") ||
          (typeof body.currentCode === "string" || typeof body.currentCode === "number"
            ? String(body.currentCode).trim()
            : "");

        let reauthenticated = false;
        if (
          currentPassword &&
          row.password_hash &&
          row.password_hash !== "WALLET_AUTH_NO_PASSWORD"
        ) {
          reauthenticated = await PasswordHasher.verifyPassword(
            currentPassword,
            row.password_hash
          );
        }

        if (!reauthenticated && /^\d{6}$/.test(rawCode)) {
          try {
            const plaintextSecret = decryptSecret(row.mfa_secret);
            if (verifyTotpCode(plaintextSecret, rawCode, 1)) {
              reauthenticated = true;
            }
          } catch {
            reauthenticated = false;
          }
        }

        if (!reauthenticated) {
          ctx.sendJson(403, {
            success: false,
            error: "MFA_REAUTH_REQUIRED",
            message:
              "Verify your current password or active authenticator code before rotating MFA.",
          });
          return true;
        }
      }

      const userEmail = row.email || ctx.auth.user?.email || userId;
      const secret = generateTotpSecret(20);
      const encrypted = encryptSecret(secret);

      await DbClient.query(
        `UPDATE users SET mfa_pending_secret = $1, updated_at = NOW() WHERE user_id = $2;`,
        [encrypted, userId]
      );

      const otpauthUri = buildOtpAuthUri(secret, userEmail, "BizArc");
      ctx.sendJson(200, {
        success: true,
        otpauthUri,
        manualSecret: secret,
        issuer: "BizArc",
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "MFA_SETUP_FAILED",
        message: err?.message || "Failed to initialize MFA setup.",
      });
    }
    return true;
  }

  // 5. POST /api/auth/mfa/verify
  if (matchAuthRoute(pathname, "/mfa/verify") && method === "POST") {
    const userId = requireUserAuth(ctx);
    if (!userId) return true;

    const body = await safeParseBody<{ code?: unknown }>(ctx);
    if (!body) return true;

    try {
      await ensureAuthProfileSchema();
      const userRes = await DbClient.query<{
        mfa_enabled: boolean;
        mfa_secret: string | null;
        mfa_pending_secret: string | null;
      }>(
        `SELECT mfa_enabled, mfa_secret, mfa_pending_secret FROM users WHERE user_id = $1 LIMIT 1;`,
        [userId]
      );
      if (userRes.rows.length === 0) {
        ctx.sendJson(404, { success: false, error: "USER_NOT_FOUND" });
        return true;
      }

      const row = userRes.rows[0];
      const encryptedSecret = row.mfa_pending_secret || row.mfa_secret;
      if (!encryptedSecret) {
        ctx.sendJson(400, {
          success: false,
          error: "MFA_NOT_INITIALIZED",
          message: "MFA has not been initialized. Run /api/auth/mfa/setup first.",
        });
        return true;
      }

      const code = typeof body.code === "string" ? body.code.trim() : "";
      if (!/^\d{6}$/.test(code)) {
        ctx.sendJson(400, {
          success: false,
          error: "INVALID_MFA_CODE",
          message: "Verification code must be a 6-digit numeric string.",
        });
        return true;
      }

      const plaintextSecret = decryptSecret(encryptedSecret);
      if (!verifyTotpCode(plaintextSecret, code, 1)) {
        ctx.sendJson(400, {
          success: false,
          error: "INVALID_MFA_CODE",
          message: "Invalid or expired MFA verification code.",
        });
        return true;
      }

      if (row.mfa_pending_secret) {
        await DbClient.query(
          `UPDATE users
           SET mfa_enabled = TRUE, mfa_secret = $1, mfa_pending_secret = NULL, updated_at = NOW()
           WHERE user_id = $2;`,
          [row.mfa_pending_secret, userId]
        );
      }

      const companyId =
        ctx.tenantId || ctx.auth.tenant?.tenant_id || ctx.auth.session?.companyId || "default_org";
      await recordMfaAuditEvent(
        companyId,
        userId,
        "MFA_ENABLED",
        `User ${userId} verified and enabled TOTP MFA.`,
        { mfaEnabled: Boolean(row.mfa_enabled) },
        { mfaEnabled: true }
      );

      ctx.sendJson(200, { success: true, mfaEnabled: true });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "MFA_VERIFY_FAILED",
        message: err?.message || "Failed to verify MFA code.",
      });
    }
    return true;
  }

  // 6. POST /api/auth/mfa/disable
  if (matchAuthRoute(pathname, "/mfa/disable") && method === "POST") {
    const userId = requireUserAuth(ctx);
    if (!userId) return true;

    const body = await safeParseBody<{ password?: unknown; code?: unknown }>(ctx);
    if (!body) return true;

    const password = typeof body.password === "string" ? body.password : "";
    const code = typeof body.code === "string" ? body.code.trim() : "";
    if (!password && !code) {
      ctx.sendJson(400, {
        success: false,
        error: "VERIFICATION_REQUIRED",
        message: "Supply either password or TOTP code to disable MFA.",
      });
      return true;
    }

    try {
      await ensureAuthProfileSchema();
      const userRes = await DbClient.query<{
        password_hash: string;
        mfa_enabled: boolean;
        mfa_secret: string | null;
      }>(
        `SELECT password_hash, mfa_enabled, mfa_secret FROM users WHERE user_id = $1 LIMIT 1;`,
        [userId]
      );
      if (userRes.rows.length === 0) {
        ctx.sendJson(404, { success: false, error: "USER_NOT_FOUND" });
        return true;
      }

      const row = userRes.rows[0];
      let verified = false;

      if (code && row.mfa_secret) {
        try {
          const plaintext = decryptSecret(row.mfa_secret);
          if (verifyTotpCode(plaintext, code, 1)) {
            verified = true;
          }
        } catch {
          verified = false;
        }
      }

      if (!verified && password && row.password_hash) {
        verified = await PasswordHasher.verifyPassword(password, row.password_hash);
      }

      if (!verified) {
        ctx.sendJson(401, {
          success: false,
          error: "MFA_DISABLE_VERIFICATION_FAILED",
          message: "Could not verify password or MFA code.",
        });
        return true;
      }

      await DbClient.query(
        `UPDATE users
         SET mfa_enabled = FALSE, mfa_secret = NULL, mfa_pending_secret = NULL, updated_at = NOW()
         WHERE user_id = $1;`,
        [userId]
      );

      const companyId =
        ctx.tenantId || ctx.auth.tenant?.tenant_id || ctx.auth.session?.companyId || "default_org";
      await recordMfaAuditEvent(
        companyId,
        userId,
        "MFA_DISABLED",
        `User ${userId} disabled TOTP MFA.`,
        { mfaEnabled: Boolean(row.mfa_enabled) },
        { mfaEnabled: false }
      );

      ctx.sendJson(200, { success: true, mfaEnabled: false });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "MFA_DISABLE_FAILED",
        message: err?.message || "Failed to disable MFA.",
      });
    }
    return true;
  }

  // 7. GET /api/auth/sessions
  if (matchAuthRoute(pathname, "/sessions") && method === "GET") {
    const userId = requireUserAuth(ctx);
    if (!userId) return true;

    try {
      await ensureAuthProfileSchema();
      const res = await DbClient.query<{
        session_id: string;
        active_tenant_id: string;
        token_hash: string;
        user_agent: string | null;
        ip_address: string | null;
        expires_at: Date;
        last_active_at: Date;
        created_at: Date;
      }>(
        `SELECT session_id, active_tenant_id, token_hash, user_agent, ip_address,
                expires_at, last_active_at, created_at
         FROM user_sessions
         WHERE user_id = $1 AND expires_at > NOW()
         ORDER BY last_active_at DESC;`,
        [userId]
      );

      const currentHash = ctx.auth.session?.token
        ? PasswordHasher.hashToken(ctx.auth.session.token)
        : null;

      const sessions = res.rows.map((row) => ({
        sessionId: row.session_id,
        ipAddress: row.ip_address ?? null,
        userAgent: row.user_agent ?? null,
        activeTenantId: row.active_tenant_id,
        createdAt: row.created_at,
        lastActiveAt: row.last_active_at,
        expiresAt: row.expires_at,
        isCurrent: Boolean(currentHash && row.token_hash === currentHash),
      }));

      ctx.sendJson(200, {
        success: true,
        count: sessions.length,
        sessions,
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "SESSIONS_LIST_FAILED",
        message: err?.message || "Failed to list user sessions.",
      });
    }
    return true;
  }

  // 8. DELETE /api/auth/sessions/:sessionId
  const sessionDeleteMatch = pathname.match(/^\/api(?:\/v1)?\/auth\/sessions\/([^/]+)$/);
  if (sessionDeleteMatch && method === "DELETE") {
    const userId = requireUserAuth(ctx);
    if (!userId) return true;

    let sessionId: string;
    try {
      sessionId = decodeURIComponent(sessionDeleteMatch[1]).trim();
    } catch {
      ctx.sendJson(400, { success: false, error: "INVALID_SESSION_ID" });
      return true;
    }

    if (!sessionId) {
      ctx.sendJson(400, { success: false, error: "INVALID_SESSION_ID" });
      return true;
    }

    try {
      await ensureAuthProfileSchema();
      const delRes = await DbClient.query<{ session_id: string }>(
        `DELETE FROM user_sessions
         WHERE session_id = $1 AND user_id = $2
         RETURNING session_id;`,
        [sessionId, userId]
      );

      if ((delRes.rowCount ?? 0) === 0) {
        ctx.sendJson(404, { success: false, error: "SESSION_NOT_FOUND" });
        return true;
      }

      ctx.sendJson(200, {
        success: true,
        revokedSessionId: delRes.rows[0].session_id,
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "SESSION_REVOKE_FAILED",
        message: err?.message || "Failed to revoke session.",
      });
    }
    return true;
  }

  // 9a. GET /api/notifications
  if (matchNotificationRoute(pathname) && method === "GET") {
    const actorUserId = ctx.auth?.user?.user_id || ctx.auth?.session?.operatorId;
    if (!actorUserId) {
      ctx.sendJson(401, {
        success: false,
        error: "USER_AUTH_REQUIRED",
        message: "Authenticated session required.",
      });
      return true;
    }

    let companyId: string;
    try {
      companyId = ctx.resolveTenantId
        ? ctx.resolveTenantId(ctx.url.searchParams.get("companyId"))
        : ctx.tenantId || "default_org";
    } catch (err: any) {
      const status = err?.message?.startsWith("FORBIDDEN") ? 403 : 400;
      ctx.sendJson(status, {
        success: false,
        error: err?.message || "FORBIDDEN_TENANT_ACCESS",
      });
      return true;
    }

    try {
      await ensureAuthProfileSchema();
      const allNotifications = await buildTenantNotifications(companyId, actorUserId);

      const categoryFilter = ctx.url.searchParams.get("category")?.trim().toUpperCase();
      const unreadOnly =
        ctx.url.searchParams.get("unreadOnly")?.trim().toLowerCase() === "true";

      let notifications = allNotifications;
      if (categoryFilter) {
        notifications = notifications.filter(
          (n) => n.category.toUpperCase() === categoryFilter
        );
      }
      if (unreadOnly) {
        notifications = notifications.filter((n) => !n.read);
      }

      const unreadCount = notifications.filter((n) => !n.read).length;

      ctx.sendJson(200, {
        success: true,
        count: notifications.length,
        unreadCount,
        notifications,
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "NOTIFICATIONS_FETCH_FAILED",
        message: err?.message || "Failed to fetch notifications.",
      });
    }
    return true;
  }

  // 9b. POST /api/notifications/read
  if (matchNotificationRoute(pathname, "/read") && method === "POST") {
    const actorUserId = ctx.auth?.user?.user_id || ctx.auth?.session?.operatorId;
    if (!actorUserId) {
      ctx.sendJson(401, {
        success: false,
        error: "USER_AUTH_REQUIRED",
        message: "Authenticated session required.",
      });
      return true;
    }

    const body = await safeParseBody<{
      notificationId?: unknown;
      id?: unknown;
      notificationIds?: unknown;
      ids?: unknown;
      all?: unknown;
    }>(ctx);
    if (!body) return true;

    let companyId: string;
    try {
      companyId = ctx.resolveTenantId
        ? ctx.resolveTenantId(ctx.url.searchParams.get("companyId"))
        : ctx.tenantId || "default_org";
    } catch (err: any) {
      const status = err?.message?.startsWith("FORBIDDEN") ? 403 : 400;
      ctx.sendJson(status, {
        success: false,
        error: err?.message || "FORBIDDEN_TENANT_ACCESS",
      });
      return true;
    }

    try {
      await ensureAuthProfileSchema();

      let readIds: string[];
      if (body.all === true) {
        const notifications = await buildTenantNotifications(companyId, actorUserId);
        readIds = notifications.map((n) => n.id);
      } else {
        const idSet = new Set<string>();
        const singleCandidates = [body.notificationId, body.id];
        for (const candidate of singleCandidates) {
          if (typeof candidate === "string" && candidate.trim().length > 0) {
            idSet.add(candidate.trim());
          }
        }
        const arrayCandidates = [body.notificationIds, body.ids];
        for (const arr of arrayCandidates) {
          if (Array.isArray(arr)) {
            for (const item of arr) {
              if (typeof item === "string" && item.trim().length > 0) {
                idSet.add(item.trim());
              }
            }
          }
        }
        readIds = Array.from(idSet);
        if (readIds.length === 0) {
          ctx.sendJson(400, {
            success: false,
            error: "MISSING_NOTIFICATION_ID",
            message: "Provide notificationId, notificationIds, or all: true.",
          });
          return true;
        }
      }

      await markNotificationIdsRead(actorUserId, companyId, readIds);
      ctx.sendJson(200, {
        success: true,
        markedRead: true,
        readIds,
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "NOTIFICATIONS_MARK_READ_FAILED",
        message: err?.message || "Failed to mark notifications as read.",
      });
    }
    return true;
  }

  // 9c. POST /api/notifications/read-all
  if (matchNotificationRoute(pathname, "/read-all") && method === "POST") {
    const actorUserId = ctx.auth?.user?.user_id || ctx.auth?.session?.operatorId;
    if (!actorUserId) {
      ctx.sendJson(401, {
        success: false,
        error: "USER_AUTH_REQUIRED",
        message: "Authenticated session required.",
      });
      return true;
    }

    let companyId: string;
    try {
      companyId = ctx.resolveTenantId
        ? ctx.resolveTenantId(ctx.url.searchParams.get("companyId"))
        : ctx.tenantId || "default_org";
    } catch (err: any) {
      const status = err?.message?.startsWith("FORBIDDEN") ? 403 : 400;
      ctx.sendJson(status, {
        success: false,
        error: err?.message || "FORBIDDEN_TENANT_ACCESS",
      });
      return true;
    }

    try {
      await ensureAuthProfileSchema();
      const notifications = await buildTenantNotifications(companyId, actorUserId);
      const readIds = notifications.map((n) => n.id);
      await markNotificationIdsRead(actorUserId, companyId, readIds);

      ctx.sendJson(200, {
        success: true,
        markedRead: true,
        count: readIds.length,
      });
    } catch (err: any) {
      ctx.sendJson(500, {
        success: false,
        error: "NOTIFICATIONS_READ_ALL_FAILED",
        message: err?.message || "Failed to mark all notifications as read.",
      });
    }
    return true;
  }

  return false;
};
