import React, { useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { apiRequest } from "../api/httpClient";
import { Button, Field, TextInput, Banner } from "../primitives";

export function VerifyEmailView() {
  const [params] = useSearchParams();
  const location = useLocation();
  const token = params.get("token") || "";
  const [email, setEmail] = useState(params.get("email") || "");
  const [message, setMessage] = useState<string | null>(
    (location.state as { deliveryFailed?: boolean } | null)?.deliveryFailed
      ? "Your account was created, but the verification email could not be delivered. You can request another link below."
      : null
  );
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [verified, setVerified] = useState(false);

  async function verify() {
    setLoading(true);
    setError(null);
    const res = await apiRequest("/api/auth/verify-email", {
      method: "POST",
      skipAuth: true,
      body: JSON.stringify({ token }),
    });
    setLoading(false);
    if (res.success) {
      setVerified(true);
      setMessage(res.message || "Email verified. You can now sign in.");
    } else {
      setError(res.error || "This verification link is invalid or expired.");
    }
  }

  async function resend(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const res = await apiRequest("/api/auth/resend-verification", {
      method: "POST",
      skipAuth: true,
      body: JSON.stringify({ email: email.trim() }),
    });
    setLoading(false);
    if (res.success) setMessage(res.message || "If the address belongs to an unverified account, a link will be sent.");
    else setError(res.error || "Could not request a verification email.");
  }

  return (
    <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 20, background: "var(--paper)", color: "var(--ink)" }}>
      <section style={{ width: "100%", maxWidth: 440, padding: 28, display: "grid", gap: 18, background: "var(--surface)", border: "1px solid var(--rule)", borderRadius: "var(--r-panel)" }}>
        <div>
          <h1 style={{ margin: "0 0 8px" }}>Verify your email</h1>
          <p style={{ margin: 0, color: "var(--ink-2)" }}>BizArc needs to confirm you can receive email at this address before you sign in.</p>
        </div>
        {error && <Banner tone="danger">{error}</Banner>}
        {message && <Banner tone="info">{message}</Banner>}
        {token && !verified && <Button type="button" loading={loading} onClick={verify}>Verify email address</Button>}
        {!verified && (
          <form onSubmit={resend} style={{ display: "grid", gap: 12 }}>
            <Field label="Work email">
              {(id) => <TextInput id={id} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}
            </Field>
            <Button type="submit" variant="secondary" loading={loading}>Resend verification link</Button>
          </form>
        )}
        <Link to="/login" style={{ color: "var(--liquid)", fontWeight: 600 }}>Back to sign in</Link>
      </section>
    </main>
  );
}
