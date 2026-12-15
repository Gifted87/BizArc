import React, { useState } from "react";
import { Button, Banner, Field, TextInput, Badge } from "../primitives";
import { useAuth } from "../context/AuthContext";
import { apiRequest } from "../api/httpClient";
import { arcTestnet } from "../context/WagmiConfig";

export function AuthModal({ onClose }: { onClose: () => void }) {
  const { user, tenant, role, isAuthenticated, login, loginWithWallet, logout } = useAuth();
  const [authMethod, setAuthMethod] = useState<"EMAIL" | "SIWE">("EMAIL");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaCode, setMfaCode] = useState("");
  const [pendingWalletAuth, setPendingWalletAuth] = useState<{
    address: string;
    signature: string;
    message: string;
  } | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSigning, setIsSigning] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const resetMfaState = () => {
    setMfaRequired(false);
    setMfaCode("");
    setPendingWalletAuth(null);
  };

  const handleEmailLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatusMsg(null);
    const sanitizedCode = mfaCode.replace(/\D/g, "").slice(0, 6);
    if (mfaRequired && sanitizedCode.length !== 6) {
      setError("Please enter the 6-digit verification code from your authenticator app.");
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await login(email.trim(), password, mfaRequired ? sanitizedCode : undefined);
      const indicatesMfa =
        res.mfaRequired === true ||
        (typeof res.error === "string" && res.error.toUpperCase().includes("MFA_REQUIRED"));

      if (indicatesMfa) {
        if (!mfaRequired) {
          setMfaRequired(true);
          setMfaCode("");
          setError(null);
        } else {
          setError(
            res.error && !res.error.toUpperCase().includes("MFA_REQUIRED")
              ? res.error
              : "Please enter a valid 6-digit authenticator code."
          );
        }
        return;
      }

      if (!res.success) {
        setError(res.error || "Invalid credentials. Please check your email and password.");
        return;
      }
      resetMfaState();
      setStatusMsg("Authenticated session established.");
      onClose();
    } catch (err: any) {
      setError(err?.message || "Authentication failed.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSiweSign = async () => {
    setError(null);
    setStatusMsg(null);
    setIsSigning(true);
    try {
      const ethereum = (window as any).ethereum;
      if (!ethereum) {
        setError("No Web3 browser wallet detected (MetaMask, Rabby, or Coinbase Wallet).");
        return;
      }

      const accounts: string[] = await ethereum.request({ method: "eth_requestAccounts" });
      const walletAddress = accounts?.[0];
      if (!walletAddress) {
        setError("No wallet account authorized. Please unlock your wallet and try again.");
        return;
      }

      let nonceRes = await apiRequest<{ nonce?: string; message?: string }>("/api/auth/wallet/nonce", {
        method: "POST",
        skipAuth: true,
        body: JSON.stringify({ address: walletAddress }),
      });
      if (!nonceRes.success) {
        nonceRes = await apiRequest<{ nonce?: string; message?: string }>(
          `/api/auth/wallet/nonce?address=${encodeURIComponent(walletAddress)}`,
          { skipAuth: true }
        );
      }

      if (!nonceRes.success) {
        setError(nonceRes.error || "Failed to fetch SIWE authentication nonce from server.");
        return;
      }

      const nonce = nonceRes.data?.nonce ?? nonceRes.nonce;
      const serverMessage = nonceRes.data?.message ?? nonceRes.message;
      if (!nonce && !serverMessage) {
        setError("Server returned an invalid SIWE challenge without a nonce or message.");
        return;
      }

      const domain = window.location.host || "bizarc.treasury";
      const uri = window.location.origin || "http://localhost:5173";
      const issuedAt = new Date().toISOString();
      const message =
        serverMessage ||
        [
          `${domain} wants you to sign in with your Ethereum account:`,
          walletAddress,
          "",
          "Sign in to BizArc Autonomous Corporate Treasury on Arc L1.",
          "",
          `URI: ${uri}`,
          `Version: 1`,
          `Chain ID: ${arcTestnet.id}`,
          `Nonce: ${nonce}`,
          `Issued At: ${issuedAt}`,
        ].join("\n");

      const signature: string = await ethereum.request({
        method: "personal_sign",
        params: [message, walletAddress],
      });

      const verifyRes = await loginWithWallet(walletAddress, signature, message);
      const indicatesMfa =
        verifyRes.mfaRequired === true ||
        (typeof verifyRes.error === "string" && verifyRes.error.toUpperCase().includes("MFA_REQUIRED"));
      if (indicatesMfa) {
        setPendingWalletAuth({ address: walletAddress, signature, message });
        setMfaRequired(true);
        setMfaCode("");
        setError(null);
        return;
      }

      if (!verifyRes.success) {
        setError(verifyRes.error || "Wallet signature verification failed.");
        return;
      }

      resetMfaState();
      setStatusMsg(`Authenticated with wallet ${walletAddress.slice(0, 10)}...`);
      onClose();
    } catch (err: any) {
      setError(err?.shortMessage || err?.message || "Wallet signing failed or was cancelled.");
    } finally {
      setIsSigning(false);
    }
  };

  const handleSiweMfaVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingWalletAuth) return;
    setError(null);
    setStatusMsg(null);

    const sanitizedCode = mfaCode.replace(/\D/g, "").slice(0, 6);
    if (sanitizedCode.length !== 6) {
      setError("Please enter the 6-digit verification code from your authenticator app.");
      return;
    }

    setIsSigning(true);
    try {
      const verifyRes = await loginWithWallet(
        pendingWalletAuth.address,
        pendingWalletAuth.signature,
        pendingWalletAuth.message,
        sanitizedCode
      );
      if (!verifyRes.success) {
        setError(
          verifyRes.error && !verifyRes.error.toUpperCase().includes("MFA_REQUIRED")
            ? verifyRes.error
            : "Invalid or expired 6-digit authenticator code."
        );
        return;
      }
      const walletAddr = pendingWalletAuth.address;
      resetMfaState();
      setStatusMsg(`Authenticated with wallet ${walletAddr.slice(0, 10)}...`);
      onClose();
    } catch (err: any) {
      setError(err?.message || "MFA verification failed.");
    } finally {
      setIsSigning(false);
    }
  };

  const handleLogout = async () => {
    setError(null);
    setStatusMsg(null);
    setIsLoggingOut(true);
    try {
      await logout();
      onClose();
    } catch (err: any) {
      setError(err?.message || "Failed to sign out.");
    } finally {
      setIsLoggingOut(false);
    }
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        backgroundColor: "rgba(0,0,0,0.5)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 100,
      }}
      onClick={onClose}
    >
      <div
        style={{
          backgroundColor: "var(--surface)",
          borderRadius: "var(--r-panel)",
          padding: 24,
          maxWidth: 460,
          width: "100%",
          boxShadow: "0 20px 40px rgba(0,0,0,0.2)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
          <h3 style={{ margin: 0, fontSize: "var(--fs-2)" }}>Sign In / Session Auth</h3>
          <Badge tone="liquid">{isAuthenticated ? role || "MEMBER" : "GUEST"}</Badge>
        </div>

        {isAuthenticated && user && (
          <div
            style={{
              marginBottom: 16,
              padding: 12,
              borderRadius: "var(--r-ctl)",
              backgroundColor: "var(--paper)",
              border: "1px solid var(--rule)",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 12,
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: "0.88rem", color: "var(--ink)" }}>
                {user.fullName || user.name || user.email}
              </div>
              <div className="bz-faint" style={{ fontSize: "0.78rem" }}>
                {user.email}
                {tenant?.name ? ` · ${tenant.name}` : ""}
              </div>
            </div>
            <Button
              variant="secondary"
              loading={isLoggingOut}
              onClick={handleLogout}
              style={{ fontSize: "0.8rem", padding: "6px 10px", flexShrink: 0 }}
            >
              Sign Out
            </Button>
          </div>
        )}

        {error && (
          <div style={{ marginBottom: 16 }}>
            <Banner tone="danger">{error}</Banner>
          </div>
        )}

        {statusMsg && (
          <div style={{ marginBottom: 16 }}>
            <Banner tone="auto">{statusMsg}</Banner>
          </div>
        )}

        <div style={{ display: "flex", gap: 8, marginBottom: 20 }}>
          <Button
            variant={authMethod === "EMAIL" ? "primary" : "secondary"}
            onClick={() => {
              setAuthMethod("EMAIL");
              setError(null);
              resetMfaState();
            }}
            style={{ fontSize: "0.8rem", flex: 1 }}
          >
            Email & Password
          </Button>
          <Button
            variant={authMethod === "SIWE" ? "primary" : "secondary"}
            onClick={() => {
              setAuthMethod("SIWE");
              setError(null);
              resetMfaState();
            }}
            style={{ fontSize: "0.8rem", flex: 1 }}
          >
            Web3 SIWE
          </Button>
        </div>

        {authMethod === "EMAIL" && (
          <form onSubmit={handleEmailLogin} style={{ display: "grid", gap: 14 }}>
            {mfaRequired && !error && (
              <Banner tone="info">
                Two-factor authentication is enabled on this account. Enter your 6-digit TOTP code to complete sign-in.
              </Banner>
            )}
            <Field label="Corporate Email Address">
              {(id) => (
                <TextInput
                  id={id}
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (mfaRequired) resetMfaState();
                  }}
                  placeholder="cfo@company.com"
                  required
                />
              )}
            </Field>
            <Field label="Password">
              {(id) => (
                <TextInput
                  id={id}
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (mfaRequired) resetMfaState();
                  }}
                  placeholder="••••••••••••"
                  required
                />
              )}
            </Field>
            {mfaRequired && (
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
            )}
            <Button variant="primary" type="submit" loading={isSubmitting}>
              {mfaRequired ? "Verify & Sign In" : "Sign In"}
            </Button>
          </form>
        )}

        {authMethod === "SIWE" && (
          <div style={{ display: "grid", gap: 16 }}>
            <p className="bz-faint" style={{ fontSize: "0.85rem", margin: 0 }}>
              Sign In With Ethereum (EIP-4361). Authenticate against Arc L1 with cryptographic message signatures.
            </p>
            <div style={{ padding: 12, backgroundColor: "var(--sunken)", borderRadius: 6, fontSize: "0.8rem" }}>
              <div><strong>Network:</strong> Arc Testnet (Chain ID: {arcTestnet.id})</div>
              <div><strong>Gas Floor:</strong> Native USDC gas</div>
            </div>
            {mfaRequired && pendingWalletAuth ? (
              <form onSubmit={handleSiweMfaVerify} style={{ display: "grid", gap: 12 }}>
                <Banner tone="info">
                  Signature verified for {pendingWalletAuth.address.slice(0, 8)}... Enter your 6-digit TOTP code to finish sign-in.
                </Banner>
                <Field label="Authenticator Code (TOTP)">
                  {(id) => (
                    <TextInput
                      id={id}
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
                  <Button variant="primary" type="submit" loading={isSigning} style={{ flex: 1 }}>
                    Verify Code & Sign In
                  </Button>
                  <Button
                    variant="secondary"
                    type="button"
                    onClick={() => {
                      resetMfaState();
                      setError(null);
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            ) : (
              <Button variant="primary" onClick={handleSiweSign} loading={isSigning}>
                {isSigning ? "Requesting Signature..." : "Sign In With Web3 Wallet"}
              </Button>
            )}
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 20 }}>
          <Button variant="quiet" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </div>
  );
}
