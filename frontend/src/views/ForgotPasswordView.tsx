import React, { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { apiRequest } from "../api/httpClient";
import { Button, Field, TextInput, Banner } from "../primitives";

export function ForgotPasswordView() {
  const [params] = useSearchParams();
  const [email, setEmail] = useState(params.get("email") || "");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const res = await apiRequest("/api/auth/forgot-password", {
      method: "POST",
      skipAuth: true,
      body: JSON.stringify({ email: email.trim() }),
    });
    setLoading(false);
    if (res.success) setMessage(res.message || "If an account exists for that address, reset instructions will be sent.");
    else setError(res.error || "Could not request a password reset.");
  }

  return (
    <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 20, background: "var(--paper)", color: "var(--ink)" }}>
      <section style={{ width: "100%", maxWidth: 440, padding: 28, display: "grid", gap: 18, background: "var(--surface)", border: "1px solid var(--rule)", borderRadius: "var(--r-panel)" }}>
        <div><h1 style={{ margin: "0 0 8px" }}>Forgot password?</h1><p style={{ margin: 0, color: "var(--ink-2)" }}>Enter your work email and we’ll send password reset instructions if an account matches.</p></div>
        {error && <Banner tone="danger">{error}</Banner>}
        {message && <Banner tone="info">{message}</Banner>}
        <form onSubmit={submit} style={{ display: "grid", gap: 14 }}>
          <Field label="Work email">{(id) => <TextInput id={id} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
          <Button type="submit" loading={loading}>Send reset link</Button>
        </form>
        <Link to="/login" style={{ color: "var(--liquid)", fontWeight: 600 }}>Back to sign in</Link>
      </section>
    </main>
  );
}
