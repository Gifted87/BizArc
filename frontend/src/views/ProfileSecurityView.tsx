import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  UserCog,
  KeyRound,
  ShieldCheck,
  ShieldOff,
  Laptop,
  RefreshCw,
  LogOut,
} from "lucide-react";
import {
  Panel,
  Button,
  Badge,
  DataTable,
  CopyChip,
  Banner,
  Field,
  TextInput,
  Select,
  EmptyState,
  Skeleton,
  type Column,
  type Tone,
} from "../primitives";
import {
  getAuthProfile,
  updateAuthProfile,
  changeAuthPassword,
  setupAuthMfa,
  verifyAuthMfa,
  disableAuthMfa,
  listAuthSessions,
  revokeAuthSession,
  type UserProfileDto,
  type MfaSetupResponse,
  type AuthSessionDto,
} from "../api/settingsPhase6Api";
import { useAuth } from "../context/AuthContext";

const TIMEZONE_OPTIONS = [
  { value: "UTC", label: "UTC — Coordinated Universal Time" },
  { value: "America/New_York", label: "America/New_York (ET)" },
  { value: "America/Chicago", label: "America/Chicago (CT)" },
  { value: "America/Denver", label: "America/Denver (MT)" },
  { value: "America/Los_Angeles", label: "America/Los_Angeles (PT)" },
  { value: "Europe/London", label: "Europe/London (GMT/BST)" },
  { value: "Europe/Berlin", label: "Europe/Berlin (CET/CEST)" },
  { value: "Europe/Zurich", label: "Europe/Zurich (CET/CEST)" },
  { value: "Asia/Singapore", label: "Asia/Singapore (SGT)" },
  { value: "Asia/Tokyo", label: "Asia/Tokyo (JST)" },
  { value: "Asia/Dubai", label: "Asia/Dubai (GST)" },
];

function summarizeUserAgent(ua?: string | null): string {
  if (!ua) return "Unknown Device / API Client";
  let browser = "Browser";
  if (ua.includes("Edg/")) browser = "Microsoft Edge";
  else if (ua.includes("Chrome/") && !ua.includes("Chromium")) browser = "Chrome";
  else if (ua.includes("Firefox/")) browser = "Firefox";
  else if (ua.includes("Safari/") && !ua.includes("Chrome/")) browser = "Safari";
  else if (ua.includes("curl/")) browser = "cURL Client";
  else if (ua.includes("Node") || ua.includes("undici")) browser = "Node.js Client";

  let os = "";
  if (ua.includes("Windows")) os = "Windows";
  else if (ua.includes("Mac OS X") || ua.includes("Macintosh")) os = "macOS";
  else if (ua.includes("Linux")) os = "Linux";
  else if (ua.includes("iPhone") || ua.includes("iPad")) os = "iOS";
  else if (ua.includes("Android")) os = "Android";

  return os ? `${browser} on ${os}` : browser;
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Renders a deterministic 21x21 SVG matrix seeded from the otpauth URI without external CDN calls.
 * Always accompanied by copyable otpauthUri and manualSecret CopyChips.
 */
function DeterministicTotpSvg({ uri }: { uri: string }) {
  const cells = useMemo(() => {
    const size = 21;
    const grid: boolean[][] = Array.from({ length: size }, () =>
      Array.from({ length: size }, () => false)
    );

    const drawFinder = (r0: number, c0: number) => {
      for (let r = 0; r < 7; r++) {
        for (let c = 0; c < 7; c++) {
          const isBorder = r === 0 || r === 6 || c === 0 || c === 6;
          const isCenter = r >= 2 && r <= 4 && c >= 2 && c <= 4;
          grid[r0 + r][c0 + c] = isBorder || isCenter;
        }
      }
    };

    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Timing lines
    for (let i = 8; i < size - 8; i++) {
      grid[6][i] = i % 2 === 0;
      grid[i][6] = i % 2 === 0;
    }

    // Deterministic fill for remaining modules
    let hash = 2166136261;
    for (let i = 0; i < uri.length; i++) {
      hash ^= uri.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }

    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const inTopLeft = r < 8 && c < 8;
        const inTopRight = r < 8 && c >= size - 8;
        const inBotLeft = r >= size - 8 && c < 8;
        const onTiming = r === 6 || c === 6;
        if (inTopLeft || inTopRight || inBotLeft || onTiming) continue;

        hash ^= (r * 31 + c * 17) & 0xff;
        hash = Math.imul(hash, 16777619);
        grid[r][c] = ((hash >>> 16) & 1) === 1;
      }
    }

    return grid;
  }, [uri]);

  return (
    <svg
      width={148}
      height={148}
      viewBox="0 0 25 25"
      role="img"
      aria-label="Authenticator TOTP enrollment matrix"
      style={{
        backgroundColor: "#ffffff",
        borderRadius: "var(--r-ctl)",
        border: "1px solid var(--rule-strong)",
        flexShrink: 0,
      }}
    >
      <rect x={0} y={0} width={25} height={25} fill="#ffffff" />
      {cells.map((row, r) =>
        row.map((on, c) =>
          on ? (
            <rect key={`${r}-${c}`} x={c + 2} y={r + 2} width={1} height={1} fill="#14201c" />
          ) : null
        )
      )}
    </svg>
  );
}

export function ProfileSecurityView() {
  const { refreshMe } = useAuth();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: Tone; title: string; detail: string } | null>(
    null
  );

  // Profile form state
  const [profile, setProfile] = useState<UserProfileDto | null>(null);
  const [fullName, setFullName] = useState("");
  const [title, setTitle] = useState("");
  const [timezone, setTimezone] = useState("UTC");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);

  // Password form state
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [revokeOtherSessions, setRevokeOtherSessions] = useState(true);
  const [savingPassword, setSavingPassword] = useState(false);

  // MFA state
  const [mfaEnabled, setMfaEnabled] = useState(false);
  const [mfaSetup, setMfaSetup] = useState<MfaSetupResponse | null>(null);
  const [mfaVerifyCode, setMfaVerifyCode] = useState("");
  const [mfaBusy, setMfaBusy] = useState(false);
  const [disableMfaPassword, setDisableMfaPassword] = useState("");
  const [disableMfaCode, setDisableMfaCode] = useState("");

  // Sessions state
  const [sessions, setSessions] = useState<AuthSessionDto[]>([]);
  const [revokingSessionId, setRevokingSessionId] = useState<string | null>(null);

  const loadProfileAndSessions = useCallback(async () => {
    setLoading(true);
    setError(null);

    const [profileRes, sessionsRes] = await Promise.all([
      getAuthProfile(),
      listAuthSessions(),
    ]);

    if (profileRes.success && profileRes.data) {
      const p = profileRes.data;
      setProfile(p);
      setFullName(p.fullName || p.name || "");
      setTitle(p.title || "");
      setTimezone(p.timezone || "UTC");
      setPhoneNumber(p.phoneNumber || "");
      setMfaEnabled(Boolean(p.mfaEnabled));
    } else {
      setError(profileRes.error || "Unable to load user profile.");
    }

    if (sessionsRes.success && Array.isArray(sessionsRes.data)) {
      setSessions(sessionsRes.data);
    }

    setLoading(false);
  }, []);

  useEffect(() => {
    loadProfileAndSessions();
  }, [loadProfileAndSessions]);

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);

    if (!fullName.trim()) {
      setError("Full name is required.");
      return;
    }

    setSavingProfile(true);
    try {
      const res = await updateAuthProfile({
        fullName: fullName.trim(),
        name: fullName.trim(),
        title: title.trim(),
        timezone,
        phoneNumber: phoneNumber.trim(),
      });
      if (!res.success) {
        setError(res.error || "Failed to update profile.");
        return;
      }
      if (res.data) {
        setProfile(res.data);
      }
      await refreshMe();
      setFeedback({
        tone: "auto",
        title: "Profile Updated",
        detail: "Your personal profile and timezone preferences have been saved.",
      });
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);

    if (!currentPassword) {
      setError("Current password is required.");
      return;
    }
    if (newPassword.length < 10) {
      setError("New password must be at least 10 characters long.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("New password and confirmation do not match.");
      return;
    }

    setSavingPassword(true);
    try {
      const res = await changeAuthPassword({
        currentPassword,
        newPassword,
        revokeOtherSessions,
      });
      if (!res.success) {
        setError(res.error || "Failed to change password.");
        return;
      }
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      if (revokeOtherSessions) {
        const sRes = await listAuthSessions();
        if (sRes.success && Array.isArray(sRes.data)) {
          setSessions(sRes.data);
        }
      }
      setFeedback({
        tone: "auto",
        title: "Password Updated",
        detail: revokeOtherSessions
          ? "Password updated and all other active sessions have been revoked."
          : "Your account password has been updated.",
      });
    } finally {
      setSavingPassword(false);
    }
  }

  async function handleStartMfaSetup() {
    setError(null);
    setFeedback(null);

    setMfaBusy(true);
    try {
      const res = await setupAuthMfa();
      if (!res.success || !res.data) {
        setError(res.error || "Failed to initiate 2FA authenticator setup.");
        return;
      }
      setMfaSetup(res.data);
    } finally {
      setMfaBusy(false);
    }
  }

  async function handleVerifyMfa(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);

    const code = mfaVerifyCode.trim();
    if (!/^\d{6}$/.test(code)) {
      setError("Enter the 6-digit verification code from your authenticator app.");
      return;
    }

    setMfaBusy(true);
    try {
      const res = await verifyAuthMfa(code);
      if (!res.success) {
        setError(res.error || "Invalid authenticator verification code.");
        return;
      }
      setMfaEnabled(true);
      setMfaSetup(null);
      setMfaVerifyCode("");
      await refreshMe();
      setFeedback({
        tone: "auto",
        title: "Authenticator 2FA Enabled",
        detail: "Time-based one-time password (TOTP) protection is now enforced on your account.",
      });
    } finally {
      setMfaBusy(false);
    }
  }

  async function handleDisableMfa(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);

    if (!disableMfaPassword && !disableMfaCode.trim()) {
      setError("Provide either your current password OR a 6-digit authenticator code to disable 2FA.");
      return;
    }

    setMfaBusy(true);
    try {
      const res = await disableAuthMfa({
        ...(disableMfaPassword ? { password: disableMfaPassword } : {}),
        ...(disableMfaCode.trim() ? { code: disableMfaCode.trim() } : {}),
      });
      if (!res.success) {
        setError(res.error || "Failed to disable 2FA.");
        return;
      }
      setMfaEnabled(false);
      setDisableMfaPassword("");
      setDisableMfaCode("");
      await refreshMe();
      setFeedback({
        tone: "gate",
        title: "Authenticator 2FA Disabled",
        detail: "Two-factor authentication has been disabled for your account.",
      });
    } finally {
      setMfaBusy(false);
    }
  }

  async function handleRevokeSession(session: AuthSessionDto) {
    if (session.isCurrent) return;
    setError(null);
    setFeedback(null);

    setRevokingSessionId(session.sessionId);
    try {
      const res = await revokeAuthSession(session.sessionId);
      if (!res.success) {
        setError(res.error || "Failed to revoke session.");
        return;
      }
      setSessions((prev) => prev.filter((s) => s.sessionId !== session.sessionId));
      setFeedback({
        tone: "info",
        title: "Session Revoked",
        detail: `Terminated device session (${session.ipAddress || "unknown IP"}).`,
      });
    } finally {
      setRevokingSessionId(null);
    }
  }

  const sessionColumns: Column<AuthSessionDto>[] = [
    {
      key: "device",
      header: "Device / User-Agent",
      render: (s) => (
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <strong style={{ color: "var(--ink)" }}>{summarizeUserAgent(s.userAgent)}</strong>
            {s.isCurrent && <Badge tone="invested">Current</Badge>}
          </div>
          {s.userAgent && (
            <div
              className="bz-faint"
              style={{
                fontSize: "0.75rem",
                maxWidth: 300,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
              title={s.userAgent}
            >
              {s.userAgent}
            </div>
          )}
        </div>
      ),
    },
    {
      key: "ip",
      header: "IP Address",
      render: (s) => <span className="bz-hash">{s.ipAddress || "—"}</span>,
    },
    {
      key: "created",
      header: "Created",
      render: (s) => (
        <span className="bz-faint" style={{ fontSize: "var(--fs-0)" }}>
          {formatDateTime(s.createdAt)}
        </span>
      ),
    },
    {
      key: "lastActive",
      header: "Last Active",
      render: (s) => (
        <span className="bz-faint" style={{ fontSize: "var(--fs-0)" }}>
          {formatDateTime(s.lastActiveAt)}
        </span>
      ),
    },
    {
      key: "expires",
      header: "Expires",
      render: (s) => (
        <span className="bz-faint" style={{ fontSize: "var(--fs-0)" }}>
          {formatDateTime(s.expiresAt)}
        </span>
      ),
    },
    {
      key: "actions",
      header: "Action",
      align: "r",
      render: (s) => (
        <Button
          variant="quiet"
          type="button"
          disabled={s.isCurrent}
          loading={revokingSessionId === s.sessionId}
          title={s.isCurrent ? "Current active session cannot be revoked here" : "Revoke this session"}
          onClick={() => handleRevokeSession(s)}
          style={{
            padding: "4px 8px",
            fontSize: "var(--fs-0)",
            color: s.isCurrent ? "var(--ink-3)" : "var(--danger)",
          }}
        >
          <LogOut size={14} />
          <span>Revoke</span>
        </Button>
      ),
    },
  ];

  return (
    <div style={{ display: "grid", gap: 24 }}>
      {/* Header */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          flexWrap: "wrap",
          gap: 12,
        }}
      >
        <div>
          <h1 style={{ fontSize: "var(--fs-3)", fontWeight: 700, margin: 0, color: "var(--ink)" }}>
            Profile & Account Security
          </h1>
          <p className="bz-faint" style={{ margin: "4px 0 0", fontSize: "var(--fs-0)" }}>
            Update your personal profile, rotate password credentials, configure Authenticator 2FA, and manage active device sessions.
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {profile && <Badge tone="info" hollow>{profile.role || "MEMBER"}</Badge>}
          <Badge tone={mfaEnabled ? "auto" : "gate"}>
            {mfaEnabled ? "2FA Active" : "2FA Disabled"}
          </Badge>
          <Button variant="secondary" type="button" onClick={loadProfileAndSessions} loading={loading}>
            <RefreshCw size={14} />
            <span>Refresh</span>
          </Button>
        </div>
      </div>

      {error && (
        <Banner tone="danger" title="Security & Profile Error">
          {error}
        </Banner>
      )}

      {feedback && (
        <Banner tone={feedback.tone} title={feedback.title}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
            <span>{feedback.detail}</span>
            <Button variant="quiet" type="button" onClick={() => setFeedback(null)} style={{ padding: "2px 8px" }}>
              Dismiss
            </Button>
          </div>
        </Banner>
      )}

      {loading ? (
        <Panel title="Loading Profile & Security">
          <div style={{ display: "grid", gap: 12 }}>
            <Skeleton h={38} />
            <Skeleton h={38} />
            <Skeleton h={38} />
          </div>
        </Panel>
      ) : (
        <>
          {/* Profile + Password Row */}
          <div className="bz-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", alignItems: "start" }}>
            <Panel
              title={
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <UserCog size={16} />
                  <span>Personal Profile</span>
                </span>
              }
              actions={profile?.email ? <span className="bz-faint" style={{ fontSize: "var(--fs-0)" }}>{profile.email}</span> : undefined}
            >
              <form onSubmit={handleSaveProfile} style={{ display: "grid", gap: 14 }}>
                <Field label="Full Name">
                  {(id) => (
                    <TextInput
                      id={id}
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Your full name"
                      required
                      disabled={savingProfile}
                    />
                  )}
                </Field>

                <Field label="Job Title / Corporate Role">
                  {(id) => (
                    <TextInput
                      id={id}
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="e.g. VP of Finance, Treasury Controller"
                      disabled={savingProfile}
                    />
                  )}
                </Field>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                  <Field label="Timezone (IANA)">
                    {(id) => (
                      <Select
                        id={id}
                        value={timezone}
                        onChange={setTimezone}
                        disabled={savingProfile}
                        options={
                          TIMEZONE_OPTIONS.some((o) => o.value === timezone)
                            ? TIMEZONE_OPTIONS
                            : [{ value: timezone, label: timezone }, ...TIMEZONE_OPTIONS]
                        }
                      />
                    )}
                  </Field>

                  <Field label="Phone Number">
                    {(id) => (
                      <TextInput
                        id={id}
                        type="tel"
                        value={phoneNumber}
                        onChange={(e) => setPhoneNumber(e.target.value)}
                        placeholder="+1 (555) 000-0000"
                        disabled={savingProfile}
                      />
                    )}
                  </Field>
                </div>

                <div style={{ display: "flex", justifyContent: "flex-end", paddingTop: 4 }}>
                  <Button variant="primary" type="submit" loading={savingProfile}>
                    Save Profile
                  </Button>
                </div>
              </form>
            </Panel>

            <Panel
              title={
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <KeyRound size={16} />
                  <span>Change Password</span>
                </span>
              }
            >
              <form onSubmit={handleChangePassword} style={{ display: "grid", gap: 14 }}>
                <Field label="Current Password">
                  {(id) => (
                    <TextInput
                      id={id}
                      type="password"
                      autoComplete="current-password"
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      required
                      disabled={savingPassword}
                    />
                  )}
                </Field>

                <Field label="New Password" hint="Minimum 10 characters required">
                  {(id, d) => (
                    <TextInput
                      id={id}
                      aria-describedby={d}
                      type="password"
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      minLength={10}
                      required
                      disabled={savingPassword}
                    />
                  )}
                </Field>

                <Field label="Confirm New Password">
                  {(id) => (
                    <TextInput
                      id={id}
                      type="password"
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      minLength={10}
                      required
                      disabled={savingPassword}
                    />
                  )}
                </Field>

                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    fontSize: "var(--fs-0)",
                    cursor: "pointer",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={revokeOtherSessions}
                    onChange={(e) => setRevokeOtherSessions(e.target.checked)}
                    disabled={savingPassword}
                  />
                  <span>Sign out and revoke all other active sessions</span>
                </label>

                <div style={{ display: "flex", justifyContent: "flex-end", paddingTop: 4 }}>
                  <Button variant="primary" type="submit" loading={savingPassword}>
                    Update Password
                  </Button>
                </div>
              </form>
            </Panel>
          </div>

          {/* Authenticator 2FA Section */}
          <Panel
            title={
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                {mfaEnabled ? <ShieldCheck size={17} style={{ color: "var(--auto)" }} /> : <ShieldOff size={17} />}
                <span>Authenticator 2FA (TOTP)</span>
              </span>
            }
            actions={
              <Badge tone={mfaEnabled ? "auto" : "gate"}>
                {mfaEnabled ? "MFA Active" : "Not Configured"}
              </Badge>
            }
          >
            {mfaEnabled ? (
              <div style={{ display: "grid", gap: 16 }}>
                <Banner tone="auto" title="Two-Factor Authentication Is Active">
                  Your account is protected with a TOTP authenticator app. To disable 2FA, verify your identity with
                  either your current password or a 6-digit authenticator code.
                </Banner>

                <form
                  onSubmit={handleDisableMfa}
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                    gap: 12,
                    alignItems: "end",
                  }}
                >
                  <Field label="Current Password (Option A)">
                    {(id) => (
                      <TextInput
                        id={id}
                        type="password"
                        value={disableMfaPassword}
                        onChange={(e) => setDisableMfaPassword(e.target.value)}
                        placeholder="Enter password"
                        disabled={mfaBusy}
                      />
                    )}
                  </Field>

                  <Field label="OR 6-Digit Authenticator Code (Option B)">
                    {(id) => (
                      <TextInput
                        id={id}
                        inputMode="numeric"
                        maxLength={6}
                        value={disableMfaCode}
                        onChange={(e) => setDisableMfaCode(e.target.value.replace(/\D/g, ""))}
                        placeholder="123456"
                        disabled={mfaBusy}
                      />
                    )}
                  </Field>

                  <div>
                    <Button variant="danger" type="submit" loading={mfaBusy}>
                      Disable 2FA
                    </Button>
                  </div>
                </form>
              </div>
            ) : mfaSetup ? (
              <div style={{ display: "grid", gap: 18 }}>
                <div style={{ display: "flex", gap: 20, flexWrap: "wrap", alignItems: "flex-start" }}>
                  <DeterministicTotpSvg uri={mfaSetup.otpauthUri} />

                  <div style={{ flex: 1, minWidth: 260, display: "grid", gap: 12 }}>
                    <div>
                      <strong style={{ color: "var(--ink)", display: "block", marginBottom: 4 }}>
                        Step 1: Enroll in Authenticator App ({mfaSetup.issuer})
                      </strong>
                      <p className="bz-faint" style={{ margin: 0, fontSize: "var(--fs-0)" }}>
                        Add this credential to Google Authenticator, 1Password, or Authy using the setup key or `otpauth://` URI below.
                      </p>
                    </div>

                    <div>
                      <div className="bz-faint" style={{ fontSize: "0.78rem", marginBottom: 4 }}>
                        Manual Setup Secret
                      </div>
                      <CopyChip value={mfaSetup.manualSecret} label="manual 2FA secret" />
                    </div>

                    <div>
                      <div className="bz-faint" style={{ fontSize: "0.78rem", marginBottom: 4 }}>
                        OTPAuth Provisioning URI
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <CopyChip value={mfaSetup.otpauthUri} label="otpauth URI" />
                        <span className="bz-hash bz-faint" style={{ fontSize: "0.75rem", wordBreak: "break-all" }}>
                          {mfaSetup.otpauthUri}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                <form
                  onSubmit={handleVerifyMfa}
                  style={{
                    display: "flex",
                    alignItems: "flex-end",
                    gap: 12,
                    flexWrap: "wrap",
                    paddingTop: 12,
                    borderTop: "1px solid var(--rule)",
                  }}
                >
                  <div style={{ minWidth: 240 }}>
                    <Field label="Step 2: Enter 6-Digit Verification Code">
                      {(id) => (
                        <TextInput
                          id={id}
                          inputMode="numeric"
                          maxLength={6}
                          value={mfaVerifyCode}
                          onChange={(e) => setMfaVerifyCode(e.target.value.replace(/\D/g, ""))}
                          placeholder="000000"
                          required
                          disabled={mfaBusy}
                        />
                      )}
                    </Field>
                  </div>
                  <Button variant="primary" type="submit" loading={mfaBusy}>
                    Verify & Activate 2FA
                  </Button>
                  <Button
                    variant="quiet"
                    type="button"
                    onClick={() => {
                      setMfaSetup(null);
                      setMfaVerifyCode("");
                    }}
                  >
                    Cancel Setup
                  </Button>
                </form>
              </div>
            ) : (
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 12,
                }}
              >
                <div>
                  <strong style={{ color: "var(--ink)", display: "block" }}>
                    Protect your treasury account with TOTP 2FA
                  </strong>
                  <span className="bz-faint" style={{ fontSize: "var(--fs-0)" }}>
                    Require a rotating 6-digit authenticator code during sign-in and sensitive approvals.
                  </span>
                </div>
                <Button variant="primary" type="button" onClick={handleStartMfaSetup} loading={mfaBusy}>
                  Enable Authenticator 2FA
                </Button>
              </div>
            )}
          </Panel>

          {/* Active Sessions Table */}
          <Panel
            title={
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                <Laptop size={16} />
                <span>Active Sessions</span>
              </span>
            }
            actions={<Badge tone="neutral">{sessions.length} Active</Badge>}
          >
            <DataTable
              columns={sessionColumns}
              rows={sessions}
              rowKey={(s) => s.sessionId}
              empty={<EmptyState title="No active sessions found" />}
            />
          </Panel>
        </>
      )}
    </div>
  );
}
