import React, { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Sun, Moon, Building2, ArrowRight } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useTheme } from "../context/ThemeContext";
import { Button, Field, TextInput, Banner, Badge } from "../primitives";

export function SignupView() {
  const { signUp } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    setLoading(true);
    try {
      const res = await signUp({
        fullName: fullName.trim(),
        email: email.trim(),
        companyName: companyName.trim(),
        password,
      });
      if (!res.success) {
        setError(res.error || "Could not create workspace. Please verify your details and try again.");
        return;
      }
      navigate("/onboarding", { replace: true });
    } catch (err: any) {
      setError(err?.message || "Could not create workspace. Please verify your details and try again.");
    } finally {
      setLoading(false);
    }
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
          <span style={{ fontWeight: 700, fontSize: "var(--fs-1)", letterSpacing: "-0.02em" }}>
            BizArc Treasury
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <Badge tone="auto" hollow>
            Arc L1 Sovereign Vault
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
            maxWidth: 460,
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
              <Building2 size={15} />
              <span>Entity Provisioning</span>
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
              Provision Corporate Treasury
            </h1>
            <p style={{ margin: 0, fontSize: "var(--fs-0)", color: "var(--ink-2)" }}>
              Create your isolated tenant ledger, departmental USDC accounts, and USYC yield policy floors.
            </p>
          </div>

          {error && <Banner tone="danger">{error}</Banner>}

          <form onSubmit={handleSubmit} style={{ display: "grid", gap: 14 }}>
            <Field label="Full Name">
              {(id) => (
                <TextInput
                  id={id}
                  type="text"
                  required
                  placeholder="Amara Osei"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                />
              )}
            </Field>

            <Field label="Work Email">
              {(id) => (
                <TextInput
                  id={id}
                  type="email"
                  autoComplete="email"
                  required
                  placeholder="amara@company.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              )}
            </Field>

            <Field label="Company / Legal Entity Name">
              {(id) => (
                <TextInput
                  id={id}
                  type="text"
                  required
                  placeholder="Rivera Design Studio or Acme Labs Inc."
                  value={companyName}
                  onChange={(e) => setCompanyName(e.target.value)}
                />
              )}
            </Field>

            <Field label="Password" hint="Minimum 8 characters">
              {(id) => (
                <TextInput
                  id={id}
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  placeholder="Create a strong password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              )}
            </Field>

            <Button type="submit" variant="primary" loading={loading} style={{ width: "100%", padding: "10px 14px" }}>
              <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6 }}>
                <span>Create Treasury Workspace</span>
                <ArrowRight size={14} />
              </span>
            </Button>
          </form>

          <div style={{ textAlign: "center", fontSize: "var(--fs-0)", color: "var(--ink-2)" }}>
            Already have an account?{" "}
            <Link to="/login" style={{ color: "var(--liquid)", fontWeight: 600, textDecoration: "none" }}>
              Sign in →
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}
