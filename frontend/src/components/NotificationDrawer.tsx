import React, { useEffect } from "react";
import { X, Bell, CheckCheck } from "lucide-react";
import { useTreasury } from "../context/TreasuryContext";
import { Badge, Button } from "../primitives";

export interface NotificationDrawerProps {
  isOpen: boolean;
  onClose: () => void;
}

export function NotificationDrawer({ isOpen, onClose }: NotificationDrawerProps) {
  const {
    notifications,
    unreadCount,
    markNotificationRead,
    markAllNotificationsRead,
  } = useTreasury();

  useEffect(() => {
    if (!isOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const computedUnread =
    typeof unreadCount === "number"
      ? unreadCount
      : notifications.filter((n) => !n.read).length;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Notifications"
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 90,
        backgroundColor: "rgba(10, 16, 13, 0.45)",
        display: "flex",
        justifyContent: "flex-end",
      }}
    >
      <aside
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "100%",
          maxWidth: 420,
          height: "100vh",
          backgroundColor: "var(--surface)",
          borderLeft: "1px solid var(--rule-strong)",
          boxShadow: "-12px 0 32px rgba(0, 0, 0, 0.18)",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {/* Header */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "16px 20px",
            borderBottom: "1px solid var(--rule)",
            backgroundColor: "var(--paper)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Bell size={16} style={{ color: "var(--ink)" }} />
            <strong style={{ fontSize: "var(--fs-1)", color: "var(--ink)" }}>
              Notifications & Alerts
            </strong>
            {computedUnread > 0 && <Badge tone="danger">{computedUnread}</Badge>}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {computedUnread > 0 && (
              <Button
                variant="quiet"
                type="button"
                onClick={() => markAllNotificationsRead?.()}
                style={{ padding: "4px 8px", fontSize: "0.78rem", display: "inline-flex", alignItems: "center", gap: 4 }}
              >
                <CheckCheck size={14} />
                <span>Mark all read</span>
              </Button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close notifications"
              style={{
                background: "none",
                border: "none",
                color: "var(--ink-3)",
                cursor: "pointer",
                padding: 4,
                display: "inline-flex",
              }}
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Notification List */}
        <div style={{ flex: 1, overflowY: "auto", padding: 14, display: "grid", gap: 10, alignContent: "start" }}>
          {notifications.length === 0 ? (
            <div style={{ padding: 32, textAlign: "center", color: "var(--ink-3)", fontSize: "var(--fs-0)" }}>
              No treasury alerts or swarm notifications yet.
            </div>
          ) : (
            notifications.map((n) => {
              const toneVar = n.tone ? `var(--${n.tone})` : "var(--info)";
              return (
                <div
                  key={n.id}
                  onClick={() => markNotificationRead(n.id)}
                  style={{
                    padding: "12px 14px",
                    borderRadius: "var(--r-ctl)",
                    backgroundColor: n.read ? "transparent" : "var(--sunken)",
                    border: "1px solid var(--rule)",
                    borderLeft: `3px solid ${toneVar}`,
                    cursor: "pointer",
                    display: "grid",
                    gap: 4,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                      {!n.read && (
                        <span
                          style={{
                            width: 7,
                            height: 7,
                            borderRadius: "50%",
                            backgroundColor: toneVar,
                            flexShrink: 0,
                          }}
                        />
                      )}
                      <strong
                        style={{
                          fontSize: "var(--fs-0)",
                          color: "var(--ink)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {n.title}
                      </strong>
                    </div>
                    <span style={{ fontSize: "0.72rem", color: "var(--ink-3)", flexShrink: 0 }}>
                      {n.createdAt
                        ? new Date(n.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
                        : ""}
                    </span>
                  </div>
                  <p style={{ margin: 0, fontSize: "0.8rem", color: "var(--ink-2)", lineHeight: 1.45 }}>
                    {n.body}
                  </p>
                </div>
              );
            })
          )}
        </div>
      </aside>
    </div>
  );
}
