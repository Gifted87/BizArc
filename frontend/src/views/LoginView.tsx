import React, { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAccount, useConnect, useSignMessage } from "wagmi";
import { injected } from "wagmi/connectors";
import { Sun, Moon, Wallet, ShieldCheck, ArrowRight, Sparkles, Lock, Eye, EyeOff } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useTheme } from "../context/ThemeContext";
import { apiRequest } from "../api/httpClient";
import { arcTestnet } from "../context/WagmiConfig";
import { Button, Field, TextInput, Banner, Badge } from "../primitives";

export function LoginView() {
  const { login, loginWithWallet, setDemoMode } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const { address, isConnected } = useAccount();
  const { connectAsync } = useConnect();
  const { signMessageAsync } = useSignMessage();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaCode, setMfaCode] = useState("");
  const [pendingWalletAuth, setPendingWalletAuth] = useState<{
    address: string;
    signature: string;
    message: string;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [walletLoading, setWalletLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const from = (location.state as { from?: { pathname?: string } } | null)?.from?.pathname || "/";

  function resetMfaChallenge() {
    setMfaRequired(false);
    setMfaCode("");
    setPendingWalletAuth(null);
    setError(null);
  }

  async function handleEmailLogin(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const sanitizedCode = mfaCode.replace(/\D/g, "").slice(0, 6);
    if (mfaRequired && sanitizedCode.length !== 6) {
      setError("Please enter the 6-digit verification code from your authenticator app.");
      return;
    }

    setLoading(true);
    try {
      const res = await login(
        email.trim(),
        password,
        mfaRequired ? sanitizedCode : undefined
      );
      const indicatesMfa =
        res.mfaRequired === true ||
        (typeof res.error === "string" && res.error.toUpperCase().includes("MFA_REQUIRED"));

      if (indicatesMfa) {
        if (!mfaRequired) {
          setMfaRequired(true);
          setMfaCode("");
          setError(null);
        } else {
          setError("Please enter a valid 6-digit authenticator code.");
        }
        return;
      }

      if (!res.success) {
        setError(res.error || "Invalid credentials. Please check your email and password.");
        return;
      }
      navigate(from, { replace: true });
    } catch (err: any) {
      setError(err?.message || "Invalid credentials. Please check your email and password.");
    } finally {
      setLoading(false);
    }
  }

  async function handleSiweLogin() {
    setError(null);
    setWalletLoading(true);
    try {
      let activeAddress = address;
      if (!isConnected || !activeAddress) {
        const res = await connectAsync({ connector: injected() });
        activeAddress = res.accounts[0];
      }
      if (!activeAddress) {
        throw new Error("No wallet address detected. Please unlock MetaMask or an injected Arc wallet.");
      }

      // Fetch SIWE nonce from backend (POST primary, GET fallback)
      let nonceRes = await apiRequest<{ nonce?: string; message?: string }>("/api/auth/wallet/nonce", {
        method: "POST",
        skipAuth: true,
        body: JSON.stringify({ address: activeAddress }),
      });
      if (!nonceRes.success) {
        nonceRes = await apiRequest<{ nonce?: string; message?: string }>(
          `/api/auth/wallet/nonce?address=${encodeURIComponent(activeAddress)}`,
          { skipAuth: true }
        );
      }
      if (!nonceRes.success) {
        setError(nonceRes.error || "Failed to obtain SIWE authentication challenge from server.");
        return;
      }

      const noncePayload: { nonce?: string; message?: string } = {
        nonce: nonceRes.data?.nonce ?? nonceRes.nonce,
        message: nonceRes.data?.message ?? nonceRes.message,
      };

      if (!noncePayload.nonce && !noncePayload.message) {
        setError("Server returned an invalid SIWE challenge without a nonce or message.");
        return;
      }

      const domain = window.location.host || "bizarc.treasury";
      const uri = window.location.origin || "http://localhost:5173";
      const issuedAt = new Date().toISOString();

      const siweMessage =
        noncePayload.message ||
        [
          `${domain} wants you to sign in with your Ethereum account:`,
          activeAddress,
          "",
          "Sign in to BizArc Autonomous Corporate Treasury on Arc L1.",
          "",
          `URI: ${uri}`,
          `Version: 1`,
          `Chain ID: ${arcTestnet.id}`,
          `Nonce: ${noncePayload.nonce}`,
          `Issued At: ${issuedAt}`,
        ].join("\n");

      const signature = await signMessageAsync({ message: siweMessage });
      const authRes = await loginWithWallet(activeAddress, signature, siweMessage);
      const indicatesMfa =
        authRes.mfaRequired === true ||
        (typeof authRes.error === "string" && authRes.error.toUpperCase().includes("MFA_REQUIRED"));
      if (indicatesMfa) {
        setPendingWalletAuth({ address: activeAddress, signature, message: siweMessage });
        setMfaRequired(true);
        setMfaCode("");
        setError(null);
        return;
      }
      if (!authRes.success) {
        setError(authRes.error || "Wallet signature verification failed.");
        return;
      }
      navigate(from, { replace: true });
    } catch (err: any) {
      setError(err?.shortMessage || err?.message || "Wallet sign-in cancelled or failed.");
    } finally {
      setWalletLoading(false);
    }
  }

  async function handleSiweMfaSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!pendingWalletAuth) return;
    setError(null);
    const sanitizedCode = mfaCode.replace(/\D/g, "").slice(0, 6);
    if (sanitizedCode.length !== 6) {
      setError("Please enter the 6-digit verification code from your authenticator app.");
      return;
    }

    setWalletLoading(true);
    try {
      const authRes = await loginWithWallet(
        pendingWalletAuth.address,
        pendingWalletAuth.signature,
        pendingWalletAuth.message,
        sanitizedCode
      );
      if (!authRes.success) {
        setError(
          authRes.error && !authRes.error.toUpperCase().includes("MFA_REQUIRED")
            ? authRes.error
            : "Please enter a valid 6-digit authenticator code."
        );
        return;
      }
      resetMfaChallenge();
      navigate(from, { replace: true });
    } catch (err: any) {
      setError(err?.message || "Wallet MFA verification failed.");
    } finally {
      setWalletLoading(false);
    }
  }

  function handleFillDemo() {
    setEmail("amara@halcyon.ai");
    setPassword("BizArc2026!");
    setMfaRequired(false);
    setMfaCode("");
    setError(null);
  }

  return (
    <div
      className="bz"
      data-theme={theme}
      style={{
        minHeight: "100vh",
        backgroundColor: "var(--paper)",
        color: "var(--ink)",
        display: "flex",
        flexDirection: "column",
      }}
    >
      {/* Top Bar */}
      <header
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "16px 24px",
          borderBottom: "1px solid var(--rule)",
          backgroundColor: "var(--surface)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div
            style={{
              width: 28,
              height: 28,
              borderRadius: 6,
              backgroundColor: "var(--ink)",
              color: "var(--paper)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontFamily: "var(--font-figure)",
              fontWeight: 700,
              fontSize: "1.05rem",
            }}
          >
            B
          </div>
          <div>
            <div style={{ fontWeight: 700, fontSize: "var(--fs-1)", letterSpacing: "-0.02em" }}>
              BizArc Treasury
            </div>
            <div style={{ fontSize: "0.75rem", color: "var(--ink-3)" }}>
              Autonomous Corporate Treasury · Arc L1
            </div>
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <Badge tone="liquid" hollow>
            Arc Testnet · 5042002
          </Badge>
          <button
            type="button"
            onClick={toggleTheme}
            className="bz-btn"
            data-v="quiet"
            style={{ padding: "6px 10px", display: "inline-flex", alignItems: "center", gap: 6 }}
            aria-label="Toggle color theme"
          >
            {theme === "light" ? <Moon size={15} /> : <Sun size={15} />}
            <span>{theme === "light" ? "Dark" : "Light"}</span>
          </button>
        </div>
      </header>

      {/* Center Auth Card */}
      <main
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "32px 16px",
        }}
      >
        <div
          style={{
            width: "100%",
            maxWidth: 440,
            backgroundColor: "var(--surface)",
            border: "1px solid var(--rule)",
            borderRadius: "var(--r-panel)",
            padding: 28,
            display: "grid",
            gap: 20,
            boxShadow: "0 12px 32px rgba(0, 0, 0, 0.06)",
          }}
        >
          <div style={{ display: "grid", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, color: "var(--liquid)", fontSize: "var(--fs-0)", fontWeight: 600 }}>
              <ShieldCheck size={15} />
              <span>Institutional Access</span>
            </div>
            <h1
              style={{
                margin: 0,
                fontFamily: "var(--font-figure)",
                fontSize: "var(--fs-3)",
                fontWeight: 600,
                letterSpacing: "-0.02em",
                color: "var(--ink)",
              }}
            >
              Sign in to BizArc
            </h1>
            <p style={{ margin: 0, fontSize: "var(--fs-0)", color: "var(--ink-2)" }}>
              Authenticate with your corporate credentials or sign a SIWE challenge with your Arc L1 hardware wallet.
            </p>
          </div>

          {error && <Banner tone="danger">{error}</Banner>}

          {mfaRequired && !error && (
            <Banner tone="info">
              Two-factor authentication is enabled on this account. Enter your 6-digit TOTP code to complete sign-in.
            </Banner>
          )}

          <form onSubmit={handleEmailLogin} style={{ display: "grid", gap: 14 }}>
            <Field label="Work Email">
              {(id) => (
                <TextInput
                  id={id}
                  type="email"
                  autoComplete="email"
                  required
                  placeholder="amara@halcyon.ai"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (mfaRequired) resetMfaChallenge();
                  }}
                />
              )}
            </Field>

            <Field label="Password">
              {(id) => (
                <div style={{ position: "relative" }}>
                  <TextInput
                    id={id}
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    required
                    placeholder="••••••••••••"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (mfaRequired) resetMfaChallenge();
                    }}
                    style={{ paddingRight: 44 }}
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    aria-pressed={showPassword}
                    onClick={() => setShowPassword((visible) => !visible)}
                    style={{ position: "absolute", right: 8, top: "50%", transform: "translateY(-50%)", display: "grid", placeItems: "center", padding: 6, border: 0, background: "transparent", color: "var(--ink-2)", cursor: "pointer" }}
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              )}
            </Field>

            {!mfaRequired && (
              <div style={{ display: "flex", justifyContent: "flex-end", marginTop: -8 }}>
                <Link to={`/forgot-password?email=${encodeURIComponent(email.trim())}`} style={{ color: "var(--liquid)", fontSize: "0.8rem", fontWeight: 600 }}>
                  Forgot password?
                </Link>
              </div>
            )}

            {mfaRequired && !pendingWalletAuth && (
              <div style={{ display: "grid", gap: 8 }}>
                <Field
                  label="Authenticator Code (TOTP)"
                  hint="Enter the 6-digit verification code from your authenticator app."
                >
                  {(id, describedBy) => (
                    <TextInput
                      id={id}
                      aria-describedby={describedBy}
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      pattern="[0-9]{6}"
                      maxLength={6}
                      autoFocus
                      required
                      placeholder="000000"
                      value={mfaCode}
                      onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                      style={{
                        fontFamily: "var(--font-hash)",
                        letterSpacing: "0.2em",
                        fontWeight: 600,
                      }}
                    />
                  )}
                </Field>
                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <button
                    type="button"
                    onClick={resetMfaChallenge}
                    className="bz-btn"
                    data-v="quiet"
                    style={{ padding: "2px 6px", fontSize: "0.75rem" }}
                  >
                    Use a different email or password
                  </button>
                </div>
              </div>
            )}

            <Button type="submit" variant="primary" loading={loading} style={{ width: "100%", padding: "10px 14px" }}>
              <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6 }}>
                <Lock size={14} />
                <span>{mfaRequired ? "Verify & Sign In" : "Sign In"}</span>
              </span>
            </Button>
          </form>

          {error?.includes("EMAIL_NOT_VERIFIED") && (
            <Link to={`/verify-email?email=${encodeURIComponent(email.trim())}`} style={{ color: "var(--liquid)", fontWeight: 600, textAlign: "center" }}>
              Resend verification email
            </Link>
          )}

          {/* Divider */}
          <div style={{ display: "flex", alignItems: "center", gap: 12, color: "var(--ink-3)", fontSize: "0.75rem" }}>
            <div style={{ flex: 1, height: 1, backgroundColor: "var(--rule)" }} />
            <span>OR AUTHENTICATE ON-CHAIN</span>
            <div style={{ flex: 1, height: 1, backgroundColor: "var(--rule)" }} />
          </div>

          {/* Web3 SIWE Button or Wallet TOTP Step */}
          {mfaRequired && pendingWalletAuth ? (
            <form onSubmit={handleSiweMfaSubmit} style={{ display: "grid", gap: 12 }}>
              <Field
                label="Wallet 2FA Code (TOTP)"
                hint={`Enter the 6-digit authenticator code for ${pendingWalletAuth.address.slice(0, 8)}...`}
              >
                {(id, describedBy) => (
                  <TextInput
                    id={id}
                    aria-describedby={describedBy}
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    autoFocus
                    required
                    placeholder="000000"
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    style={{
                      fontFamily: "var(--font-hash)",
                      letterSpacing: "0.2em",
                      fontWeight: 600,
                    }}
                  />
                )}
              </Field>
              <div style={{ display: "flex", gap: 8 }}>
                <Button type="submit" variant="primary" loading={walletLoading} style={{ flex: 1 }}>
                  Verify & Sign In With Wallet
                </Button>
                <Button type="button" variant="secondary" onClick={resetMfaChallenge}>
                  Cancel
                </Button>
              </div>
            </form>
          ) : (
            <Button
              type="button"
              variant="secondary"
              loading={walletLoading}
              onClick={handleSiweLogin}
              style={{ width: "100%", padding: "10px 14px" }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8 }}>
                <Wallet size={15} />
                <span>
                  {isConnected && address
                    ? `Sign In With Arc Wallet (${address.slice(0, 6)}…${address.slice(-4)})`
                    : "Sign In With Ethereum / Arc Wallet"}
                </span>
              </span>
            </Button>
          )}

          {/* Demo Helper Box */}
          <div
            style={{
              padding: 12,
              borderRadius: "var(--r-ctl)",
              backgroundColor: "var(--paper)",
              border: "1px solid var(--rule)",
              display: "grid",
              gap: 8,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span style={{ fontSize: "var(--fs-0)", fontWeight: 600, color: "var(--ink)", display: "inline-flex", alignItems: "center", gap: 6 }}>
                <Sparkles size={14} style={{ color: "var(--invested)" }} />
                <span>Halcyon Robotics Demo</span>
              </span>
              <button
                type="button"
                onClick={handleFillDemo}
                className="bz-btn"
                data-v="quiet"
                style={{ padding: "3px 8px", fontSize: "0.75rem" }}
              >
                Fill Demo Credentials
              </button>
            </div>
            <div style={{ fontSize: "0.75rem", color: "var(--ink-3)" }}>
              Seeded PostgreSQL Demo CFO: <span className="bz-hash">amara@halcyon.ai</span>
            </div>
          </div>

          {/* Footer link */}
          <div style={{ textAlign: "center", fontSize: "var(--fs-0)", color: "var(--ink-2)" }}>
            New organization?{" "}
            <Link to="/signup" style={{ color: "var(--liquid)", fontWeight: 600, textDecoration: "none" }}>
              Create corporate treasury →
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}
