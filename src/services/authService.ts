import { UserRepo, SafeUserRecord, UserRecord } from "../database/repos/userRepo.js";
import { TenantRepo, TenantRecord } from "../database/repos/tenantRepo.js";
import { TenantMembershipRepo, TenantRole } from "../database/repos/tenantMembershipRepo.js";
import { UserSessionRepo, PopulatedSession } from "../database/repos/userSessionRepo.js";
import { CompanyProfileRepo } from "../database/repos/companyProfileRepo.js";
import { WizardSessionRepo } from "../database/repos/wizardSessionRepo.js";
import { PasswordHasher } from "../security/passwordHasher.js";
import { decryptSecret } from "../security/secretCipher.js";
import { verifyTotpCode } from "../security/totp.js";
import { DbClient } from "../database/dbClient.js";
import { AuthActionTokenRepo, AuthActionPurpose } from "../database/repos/authActionTokenRepo.js";
import { EmailService } from "./emailService.js";

export interface SignUpParams {
  email: string;
  password: string;
  fullName: string;
  companyName: string;
  slug?: string;
  country?: string;
}

export interface AuthResponse {
  user: SafeUserRecord;
  tenant: TenantRecord;
  sessionToken: string;
  role: TenantRole;
  permissions: string[];
  availableTenants?: Array<TenantRecord & { role: string }>;
}

export class AuthService {
  private static readonly RECOVERY_RESPONSE_FLOOR_MS = 350;

  private static async issueActionToken(
    userId: string,
    purpose: AuthActionPurpose,
    lifetimeMs: number
  ): Promise<string> {
    const rawToken = PasswordHasher.generateSecureToken(
      purpose === "VERIFY_EMAIL" ? "verify_email" : "password_reset",
      32
    );
    await AuthActionTokenRepo.issue({
      userId,
      purpose,
      tokenHash: PasswordHasher.hashToken(rawToken),
      expiresAt: new Date(Date.now() + lifetimeMs),
    });
    return rawToken;
  }

  private static async maintainRecoveryResponseFloor(startedAt: number): Promise<void> {
    const remaining = this.RECOVERY_RESPONSE_FLOOR_MS - (Date.now() - startedAt);
    if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
  }

  /**
   * Complete B2B Sign-Up Flow:
   * 1. Validates inputs
   * 2. Hashes password with scrypt
   * 3. Creates User
   * 4. Provisions primary Tenant
   * 5. Assigns OWNER role in TenantMembership
   * 6. Issues a hashed, single-use email verification token; no session is created yet.
   */
  public static async signUp(params: SignUpParams): Promise<{
    user: SafeUserRecord;
    tenant: TenantRecord;
    verificationRequired: true;
    verificationEmailSent: boolean;
  }> {
    const email = params.email?.toLowerCase().trim();
    if (!email || !email.includes("@")) {
      throw new Error("INVALID_EMAIL: A valid email address is required.");
    }
    if (typeof params.password !== "string" || params.password.length < 8 || params.password.length > 1024) {
      throw new Error("PASSWORD_TOO_SHORT: Password must be at least 8 characters.");
    }
    if (!params.fullName || params.fullName.trim().length === 0) {
      throw new Error("NAME_REQUIRED: Full name is required.");
    }
    if (!params.companyName || params.companyName.trim().length === 0) {
      throw new Error("COMPANY_NAME_REQUIRED: Company name is required.");
    }
    if (!EmailService.isConfigured()) {
      throw new Error(
        "EMAIL_DELIVERY_NOT_CONFIGURED: Configure Resend or SMTP credentials, EMAIL_FROM, and APP_BASE_URL before account signup."
      );
    }

    const existingUser = await UserRepo.getUserByEmail(email);
    if (existingUser) {
      throw new Error("EMAIL_ALREADY_EXISTS: An account with this email already exists.");
    }

    // Generate clean unique tenant slug
    const baseSlug = (params.slug || params.companyName)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "");
    
    let slug = baseSlug || "corp";
    const existingSlug = await TenantRepo.getTenantBySlug(slug);
    if (existingSlug) {
      slug = `${slug}-${Math.random().toString(36).substring(2, 6)}`;
    }

    // 1. Hash password securely
    const passwordHash = await PasswordHasher.hashPassword(params.password);

    // 2. Create User
    const user = await UserRepo.createUser({
      email,
      password_hash: passwordHash,
      full_name: params.fullName.trim(),
      email_verified: false,
      status: "PENDING_VERIFICATION",
    });

    // 3. Provision Tenant
    const tenant = await TenantRepo.createTenant({
      slug,
      name: params.companyName.trim(),
      legal_name: params.companyName.trim(),
      country: params.country || "US",
      status: "ACTIVE",
    });

    // 4. Assign OWNER role
    await TenantMembershipRepo.addMember({
      tenant_id: tenant.tenant_id,
      user_id: user.user_id,
      role: "OWNER",
      status: "ACTIVE",
    });

    // 4b. Provision clean empty organization profile & onboarding session in PostgreSQL
    await CompanyProfileRepo.upsertProfile({
      company_id: tenant.tenant_id,
      company_name: tenant.name,
      business_description: "",
      connected_apps: [],
      discovered_cost_centers: [],
      inferred_policies: {
        mathematicalRules: {},
        declaredPolicies: {},
      },
      activation_status: "PENDING_ACTIVATION",
    });

    await WizardSessionRepo.createSession({
      sessionId: `wiz_${tenant.tenant_id.slice(0, 24)}_${Date.now()}`,
      companyId: tenant.tenant_id,
      entryPath: "MANUAL",
      totalSteps: 5,
      initialDraft: {
        step1_profile: {
          companyName: tenant.name,
          businessType: "OTHER",
          jurisdiction: tenant.country || "US",
          reportingCurrency: "USDC",
          adminEmail: user.email,
        },
      },
    });

    const verificationToken = await this.issueActionToken(
      user.user_id,
      "VERIFY_EMAIL",
      24 * 60 * 60 * 1000
    );
    let verificationEmailSent = true;
    try {
      await EmailService.sendVerification(user.email, verificationToken);
    } catch (err) {
      verificationEmailSent = false;
      console.error("[Auth] Signup verification email delivery failed:", (err as any)?.message || err);
    }

    return {
      user: UserRepo.toSafeUser(user),
      tenant,
      verificationRequired: true,
      verificationEmailSent,
    };
  }

  /**
   * B2B Login Flow:
   * 1. Looks up user by email
   * 2. Verifies password hash
   * 3. Resolves accessible tenant memberships
   * 4. Issues persistent session token bound to default tenant
   */
  public static async login(params: {
    email: string;
    password: string;
    mfaCode?: string;
    userAgent?: string;
    ipAddress?: string;
  }): Promise<AuthResponse> {
    const email = params.email?.toLowerCase().trim();
    if (!email || !params.password) {
      throw new Error("INVALID_CREDENTIALS: Email and password are required.");
    }

    const user = await UserRepo.getUserByEmail(email);
    if (!user) {
      throw new Error("INVALID_CREDENTIALS: Invalid email or password.");
    }

    const isPasswordValid = await PasswordHasher.verifyPassword(params.password, user.password_hash);
    if (!isPasswordValid) {
      throw new Error("INVALID_CREDENTIALS: Invalid email or password.");
    }

    if (!user.email_verified || user.status === "PENDING_VERIFICATION") {
      throw new Error(
        "EMAIL_NOT_VERIFIED: Verify your email address before signing in. You can request a new verification link."
      );
    }

    if (user.status !== "ACTIVE") {
      throw new Error(`ACCOUNT_DISABLED: User account is ${user.status.toLowerCase()}. Contact support.`);
    }

    if (user.mfa_enabled && user.mfa_secret) {
      const mfaCode = params.mfaCode?.trim();
      if (!mfaCode) {
        throw new Error("MFA_REQUIRED: Enter the 6-digit authenticator code to complete sign-in.");
      }

      const secret = user.mfa_secret.startsWith("enc:")
        ? decryptSecret(user.mfa_secret)
        : user.mfa_secret;
      if (!verifyTotpCode(secret, mfaCode)) {
        throw new Error("INVALID_MFA_CODE: Invalid or expired 2FA code.");
      }
    }

    // Resolve user's accessible tenants
    const availableTenants = await TenantRepo.listTenantsForUser(user.user_id);
    if (availableTenants.length === 0) {
      throw new Error("NO_TENANT_ACCESS: You do not belong to any active organization.");
    }

    // Default to the first available organization (prioritizing OWNER or CFO)
    const activeTenantSummary =
      availableTenants.find((t) => t.role === "OWNER") ||
      availableTenants.find((t) => t.role === "CFO") ||
      availableTenants[0];

    const tenant = await TenantRepo.getTenantById(activeTenantSummary.tenant_id);
    if (!tenant) {
      throw new Error("TENANT_NOT_FOUND: Active organization could not be loaded.");
    }

    const role = activeTenantSummary.role as TenantRole;
    const permissions = TenantMembershipRepo.getPermissionsForRole(role);

    // Create session
    const rawSessionToken = PasswordHasher.generateSecureToken("session_user", 32);
    const tokenHash = PasswordHasher.hashToken(rawSessionToken);
    const expiresAt = new Date(Date.now() + 30 * 86400 * 1000);

    await UserSessionRepo.createSession({
      user_id: user.user_id,
      active_tenant_id: tenant.tenant_id,
      token_hash: tokenHash,
      user_agent: params.userAgent,
      ip_address: params.ipAddress,
      expires_at: expiresAt,
    });

    const safeUser = UserRepo.toSafeUser(user);

    return {
      user: safeUser,
      tenant,
      sessionToken: rawSessionToken,
      role,
      permissions,
      availableTenants,
    };
  }

  /**
   * Validates a session token against the persistent database store.
   */
  public static async validateSession(sessionToken: string): Promise<PopulatedSession | null> {
    if (!sessionToken || sessionToken.length < 16) return null;
    const tokenHash = PasswordHasher.hashToken(sessionToken);
    const populated = await UserSessionRepo.getPopulatedSessionByTokenHash(tokenHash);
    if (populated) {
      // Touch session activity timestamp
      UserSessionRepo.touchSession(populated.session.session_id);
    }
    return populated;
  }

  /**
   * Switches the active workspace on an existing session token.
   */
  public static async switchTenant(
    sessionToken: string,
    targetTenantId: string
  ): Promise<AuthResponse> {
    const currentSession = await this.validateSession(sessionToken);
    if (!currentSession) {
      throw new Error("UNAUTHORIZED: Invalid or expired session.");
    }

    const membership = await TenantMembershipRepo.getMembership(targetTenantId, currentSession.user.user_id);
    if (!membership || membership.status !== "ACTIVE") {
      throw new Error("FORBIDDEN: You do not have access to this organization.");
    }

    const targetTenant = await TenantRepo.getTenantById(targetTenantId);
    if (!targetTenant || targetTenant.status === "SUSPENDED") {
      throw new Error("TENANT_UNAVAILABLE: Organization is inactive or suspended.");
    }

    await UserSessionRepo.updateActiveTenant(currentSession.session.session_id, targetTenantId);

    const availableTenants = await TenantRepo.listTenantsForUser(currentSession.user.user_id);
    const permissions = TenantMembershipRepo.getPermissionsForRole(membership.role);

    return {
      user: currentSession.user,
      tenant: targetTenant,
      sessionToken,
      role: membership.role,
      permissions,
      availableTenants,
    };
  }

  /**
   * Revokes a session token from the database.
   */
  public static async logout(sessionToken: string): Promise<boolean> {
    if (!sessionToken) return false;
    const tokenHash = PasswordHasher.hashToken(sessionToken);
    return UserSessionRepo.revokeSession(tokenHash);
  }

  public static async verifyEmail(rawToken: string): Promise<boolean> {
    if (!rawToken || rawToken.length > 256) return false;
    return DbClient.withTransaction(async (client) => {
      const userId = await AuthActionTokenRepo.consumeWithinTransaction(
        client,
        PasswordHasher.hashToken(rawToken),
        "VERIFY_EMAIL"
      );
      if (!userId) return false;
      const result = await client.query(
        `UPDATE users
         SET email_verified = TRUE,
             email_verified_at = COALESCE(email_verified_at, NOW()),
             status = CASE WHEN status = 'PENDING_VERIFICATION' THEN 'ACTIVE' ELSE status END,
             updated_at = NOW()
         WHERE user_id = $1;`,
        [userId]
      );
      return (result.rowCount ?? 0) > 0;
    });
  }

  public static async resendVerification(emailInput: string): Promise<void> {
    const startedAt = Date.now();
    try {
      const email = emailInput?.trim().toLowerCase();
      if (email && email.length <= 255) {
        const user = await UserRepo.getUserByEmail(email);
        if (user && !user.email_verified && user.status === "PENDING_VERIFICATION") {
          const token = await this.issueActionToken(user.user_id, "VERIFY_EMAIL", 24 * 60 * 60 * 1000);
          void EmailService.sendVerification(user.email, token).catch((err) =>
            console.error("[Auth] Verification email delivery failed:", err?.message || err)
          );
        }
      }
    } finally {
      await this.maintainRecoveryResponseFloor(startedAt);
    }
  }

  public static async requestPasswordReset(emailInput: string): Promise<void> {
    const startedAt = Date.now();
    try {
      const email = emailInput?.trim().toLowerCase();
      if (email && email.length <= 255) {
        const user = await UserRepo.getUserByEmail(email);
        if (user && user.status !== "DEACTIVATED") {
          const token = await this.issueActionToken(user.user_id, "PASSWORD_RESET", 60 * 60 * 1000);
          void EmailService.sendPasswordReset(user.email, token).catch((err) =>
            console.error("[Auth] Password reset email delivery failed:", err?.message || err)
          );
        }
      }
    } finally {
      await this.maintainRecoveryResponseFloor(startedAt);
    }
  }

  public static async resetPassword(rawToken: string, newPassword: string): Promise<boolean> {
    if (typeof rawToken !== "string" || !rawToken || rawToken.length > 256) return false;
    if (typeof newPassword !== "string" || newPassword.length < 8 || newPassword.length > 1024) {
      throw new Error("PASSWORD_TOO_SHORT: Password must be at least 8 characters.");
    }
    const newPasswordHash = await PasswordHasher.hashPassword(newPassword);
    return DbClient.withTransaction(async (client) => {
      const userId = await AuthActionTokenRepo.consumeWithinTransaction(
        client,
        PasswordHasher.hashToken(rawToken),
        "PASSWORD_RESET"
      );
      if (!userId) return false;
      const updated = await client.query(
        `UPDATE users SET password_hash = $1, updated_at = NOW() WHERE user_id = $2;`,
        [newPasswordHash, userId]
      );
      if ((updated.rowCount ?? 0) === 0) return false;
      await client.query(`DELETE FROM user_sessions WHERE user_id = $1;`, [userId]);
      return true;
    });
  }
}
