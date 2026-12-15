import React from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, Layers, Sparkles } from "lucide-react";
import { Badge, Panel } from "../primitives";

export interface PlaceholderViewProps {
  section: string;
  title: string;
  route: string;
  phase?: string;
  description: string;
  capabilities?: string[];
}

export function PlaceholderView({
  section,
  title,
  route,
  phase = "Phase 1–5 Roadmap",
  description,
  capabilities = [],
}: PlaceholderViewProps) {
  return (
    <div style={{ display: "grid", gap: 20, maxWidth: 880 }}>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
        }}
      >
        <div style={{ display: "grid", gap: 6 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <Badge tone="info">{section}</Badge>
            <Badge tone="auto" hollow>
              {phase}
            </Badge>
            <span
              className="bz-hash"
              style={{
                fontSize: "var(--fs-0)",
                color: "var(--ink-3)",
                background: "var(--sunken)",
                padding: "2px 8px",
                borderRadius: "var(--r-ctl)",
              }}
            >
              {route}
            </span>
          </div>
          <h1
            style={{
              margin: 0,
              fontFamily: "var(--font-figure)",
              fontSize: "var(--fs-3)",
              fontWeight: 600,
              color: "var(--ink)",
              letterSpacing: "-0.02em",
            }}
          >
            {title}
          </h1>
        </div>

        <Link
          to="/"
          className="bz-btn"
          data-v="secondary"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            textDecoration: "none",
            padding: "8px 14px",
            fontSize: "var(--fs-0)",
          }}
        >
          <ArrowLeft size={14} />
          <span>Back to Overview</span>
        </Link>
      </div>

      <Panel
        title={
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <Layers size={16} />
            <span>Module Architecture & Upcoming Capabilities</span>
          </span>
        }
        action={<Badge tone="liquid">Shell Active · Live Route</Badge>}
      >
        <p
          style={{
            margin: "0 0 16px",
            fontSize: "var(--fs-1)",
            lineHeight: 1.6,
            color: "var(--ink-2)",
          }}
        >
          {description}
        </p>

        {capabilities.length > 0 && (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
              gap: 12,
              marginBottom: 18,
            }}
          >
            {capabilities.map((cap, idx) => (
              <div
                key={idx}
                style={{
                  padding: "12px 14px",
                  borderRadius: "var(--r-ctl)",
                  border: "1px solid var(--rule)",
                  backgroundColor: "var(--paper)",
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 8,
                  fontSize: "var(--fs-0)",
                  color: "var(--ink)",
                }}
              >
                <Sparkles size={14} style={{ color: "var(--liquid)", flexShrink: 0, marginTop: 2 }} />
                <span>{cap}</span>
              </div>
            ))}
          </div>
        )}

        <div
          style={{
            padding: "12px 14px",
            borderRadius: "var(--r-ctl)",
            backgroundColor: "var(--sunken)",
            border: "1px solid var(--rule)",
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            fontSize: "var(--fs-0)",
            color: "var(--ink-2)",
          }}
        >
          <span>
            This route is registered in BizArc's 39-route institutional shell, guarded by RBAC and
            linked to the live treasury context.
          </span>
          <Link
            to="/"
            style={{
              color: "var(--liquid)",
              fontWeight: 600,
              textDecoration: "none",
            }}
          >
            Return to Executive Overview →
          </Link>
        </div>
      </Panel>
    </div>
  );
}
