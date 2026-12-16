import React, { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { apiRequest } from "../api/httpClient";
import { Button, Field, TextInput, Banner } from "../primitives";

export function ResetPasswordView() {
  const [params] = useSearchParams();
  const token = params.get("token") || "";
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(token ? null : "The password reset link is missing its token.");
  const [loading, setLoading] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < 8) return setError("Password must be at least 8 characters.");
    if (password !== confirmPassword) return setError("Passwords do not match.");
    setLoading(true);
    const res = await apiRequest("/api/auth/reset-password", {
      method: "POST",
      skipAuth: true,
      body: JSON.stringify({ token, password }),
    });
    setLoading(false);
    if (res.success) setMessage(res.message || "Password updated. Sign in with your new password.");
    else setError(res.error || "This reset link is invalid or expired.");
  }

  return (
    <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 20, background: "var(--paper)", color: "var(--ink)" }}>
      <section style={{ width: "100%", maxWidth: 440, padding: 28, display: "grid", gap: 18, background: "var(--surface)", border: "1px solid var(--rule)", borderRadius: "var(--r-panel)" }}>
        <div><h1 style={{ margin: "0 0 8px" }}>Set a new password</h1><p style={{ margin: 0, color: "var(--ink-2)" }}>Choose a new password for your BizArc account.</p></div>
        {error && <Banner tone="danger">{error}</Banner>}
        {message && <Banner tone="info">{message}</Banner>}
        {!message && <form onSubmit={submit} style={{ display: "grid", gap: 14 }}>
          <Field label="New password" hint="At least 8 characters">{(id) => <TextInput id={id} type="password" autoComplete="new-password" minLength={8} required value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
          <Field label="Confirm new password">{(id) => <TextInput id={id} type="password" autoComplete="new-password" minLength={8} required value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} />}</Field>
          <Button type="submit" loading={loading} disabled={!token}>Update password</Button>
        </form>}
        <Link to="/login" style={{ color: "var(--liquid)", fontWeight: 600 }}>Back to sign in</Link>
      </section>
    </main>
  );
}
