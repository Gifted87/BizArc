import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Bell, Check, CheckCheck, RefreshCw, ArrowUpRight } from "lucide-react";
import {
  Panel,
  Button,
  Badge,
  Banner,
  EmptyState,
  Skeleton,
  type Tone,
} from "../primitives";
import {
  listNotifications,
  markNotificationReadApi,
  markAllNotificationsReadApi,
  type NotificationItemDto,
  type NotificationCategory,
} from "../api/settingsPhase6Api";
import { useAuth } from "../context/AuthContext";
import { useTreasury } from "../context/TreasuryContext";

type FilterCategory = "ALL" | "APPROVALS" | "RADAR" | "ANOMALY" | "GOVERNANCE";

const FILTER_PILLS: Array<{ id: FilterCategory; label: string }> = [
  { id: "ALL", label: "All" },
  { id: "APPROVALS", label: "Approvals" },
  { id: "RADAR", label: "Radar" },
  { id: "ANOMALY", label: "Anomaly" },
  { id: "GOVERNANCE", label: "Governance" },
];

function mapTreasuryKindToCategory(kind: string, title: string, body: string): NotificationCategory {
  const haystack = `${kind} ${title} ${body}`.toUpperCase();
  if (haystack.includes("SPR") || haystack.includes("APPROVAL")) return "APPROVALS";
  if (
    haystack.includes("RADAR") ||
    haystack.includes("BILL") ||
    haystack.includes("DUE") ||
    haystack.includes("SHORTFALL") ||
    haystack.includes("INTAKE")
  ) {
    return "RADAR";
  }
  if (
    haystack.includes("ANOMALY") ||
    haystack.includes("ALERT") ||
    haystack.includes("TAMPER") ||
    haystack.includes("DISPUTE") ||
    haystack.includes("BREAKER") ||
    haystack.includes("ERROR")
  ) {
    return "ANOMALY";
  }
  if (
    haystack.includes("GOVERNANCE") ||
    haystack.includes("POLICY") ||
    haystack.includes("READINESS") ||
    haystack.includes("AUDIT") ||
    haystack.includes("CONTRACT")
  ) {
    return "GOVERNANCE";
  }
  return "GENERAL";
}

function defaultHrefForCategory(cat: NotificationCategory): string | undefined {
  switch (cat) {
    case "APPROVALS":
      return "/approvals";
    case "RADAR":
      return "/payables/radar";
    case "ANOMALY":
      return "/governance/readiness";
    case "GOVERNANCE":
      return "/audit/trail";
    default:
      return undefined;
  }
}

function formatTimestamp(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function NotificationsCenterView() {
  const navigate = useNavigate();
  const { demoMode } = useAuth();
  const {
    notifications: ctxNotifications,
    markNotificationRead,
    markAllNotificationsRead,
    refreshData,
  } = useTreasury();

  const [items, setItems] = useState<NotificationItemDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<FilterCategory>("ALL");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    setError(null);

    if (demoMode) {
      const mapped: NotificationItemDto[] = ctxNotifications.map((n) => {
        const cat = mapTreasuryKindToCategory(n.kind, n.title, n.body);
        return {
          id: n.id,
          kind: n.kind,
          category: cat,
          severity: n.tone === "danger" ? "HIGH" : "INFO",
          tone: n.tone,
          title: n.title,
          body: n.body,
          message: n.body,
          createdAt: n.createdAt,
          read: n.read,
          href: n.href || defaultHrefForCategory(cat),
        };
      });
      setItems(mapped);
      setLoading(false);
      return;
    }

    const res = await listNotifications();
    if (res.success && res.data) {
      setItems(res.data.notifications);
    } else {
      setError(res.error || "Failed to load notifications.");
    }
    setLoading(false);
  }, [demoMode, ctxNotifications]);

  useEffect(() => {
    loadNotifications();
  }, [loadNotifications]);

  const unreadCount = useMemo(
    () => items.filter((n) => !n.read).length,
    [items]
  );

  const countsByCategory = useMemo(() => {
    const map: Record<FilterCategory, number> = {
      ALL: items.length,
      APPROVALS: 0,
      RADAR: 0,
      ANOMALY: 0,
      GOVERNANCE: 0,
    };
    for (const item of items) {
      if (item.category === "APPROVALS") map.APPROVALS += 1;
      else if (item.category === "RADAR") map.RADAR += 1;
      else if (item.category === "ANOMALY") map.ANOMALY += 1;
      else if (item.category === "GOVERNANCE") map.GOVERNANCE += 1;
    }
    return map;
  }, [items]);

  const filteredItems = useMemo(() => {
    return items.filter((item) => {
      if (unreadOnly && item.read) return false;
      if (categoryFilter !== "ALL" && item.category !== categoryFilter) return false;
      return true;
    });
  }, [items, unreadOnly, categoryFilter]);

  async function handleMarkRead(item: NotificationItemDto) {
    if (item.read) return;
    setItems((prev) => prev.map((n) => (n.id === item.id ? { ...n, read: true } : n)));
    markNotificationRead(item.id);

    if (!demoMode) {
      const res = await markNotificationReadApi(item.id);
      if (!res.success) {
        setError(res.error || "Failed to mark notification as read.");
      }
    }
  }

  async function handleMarkAllRead() {
    if (unreadCount === 0) return;
    setItems((prev) => prev.map((n) => ({ ...n, read: true })));
    markAllNotificationsRead();

    if (!demoMode) {
      setMarkingAll(true);
      try {
        const res = await markAllNotificationsReadApi();
        if (!res.success) {
          setError(res.error || "Failed to mark all notifications as read.");
          return;
        }
        await refreshData();
      } finally {
        setMarkingAll(false);
      }
    }
  }

  async function handleItemClick(item: NotificationItemDto) {
    await handleMarkRead(item);
    if (item.href) {
      navigate(item.href);
    }
  }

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
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <h1 style={{ fontSize: "var(--fs-3)", fontWeight: 700, margin: 0, color: "var(--ink)" }}>
              Notifications Center
            </h1>
            <Badge tone={unreadCount > 0 ? "danger" : "auto"}>
              {unreadCount} Unread
            </Badge>
          </div>
          <p className="bz-faint" style={{ margin: "4px 0 0", fontSize: "var(--fs-0)" }}>
            Centralized feed of SPRS human gates, 48h pre-flight radar warnings, anomaly detections, and governance events.
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <Button variant="secondary" type="button" onClick={loadNotifications} loading={loading}>
            <RefreshCw size={14} />
            <span>Refresh</span>
          </Button>
          <Button
            variant="primary"
            type="button"
            disabled={unreadCount === 0}
            loading={markingAll}
            onClick={handleMarkAllRead}
          >
            <CheckCheck size={15} />
            <span>Mark All Read</span>
          </Button>
        </div>
      </div>

      {error && (
        <Banner tone="danger" title="Notifications Error">
          {error}
        </Banner>
      )}

      {/* Filter Pills + Unread / All Toggle */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 12,
        }}
      >
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }} role="group" aria-label="Notification category filters">
          {FILTER_PILLS.map((pill) => {
            const active = categoryFilter === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                onClick={() => setCategoryFilter(pill.id)}
                className="bz-btn"
                data-v={active ? "primary" : "secondary"}
                style={{ padding: "6px 12px", fontSize: "var(--fs-0)" }}
              >
                <span>{pill.label}</span>
                <span
                  style={{
                    fontSize: "0.75rem",
                    opacity: 0.8,
                  }}
                >
                  ({countsByCategory[pill.id]})
                </span>
              </button>
            );
          })}
        </div>

        <div
          style={{
            display: "inline-flex",
            border: "1px solid var(--rule-strong)",
            borderRadius: "var(--r-ctl)",
            overflow: "hidden",
          }}
        >
          <button
            type="button"
            onClick={() => setUnreadOnly(false)}
            style={{
              padding: "6px 12px",
              border: 0,
              cursor: "pointer",
              fontSize: "var(--fs-0)",
              fontWeight: 600,
              backgroundColor: !unreadOnly ? "var(--ink)" : "var(--surface)",
              color: !unreadOnly ? "var(--paper)" : "var(--ink-2)",
            }}
          >
            All ({items.length})
          </button>
          <button
            type="button"
            onClick={() => setUnreadOnly(true)}
            style={{
              padding: "6px 12px",
              border: 0,
              borderLeft: "1px solid var(--rule-strong)",
              cursor: "pointer",
              fontSize: "var(--fs-0)",
              fontWeight: 600,
              backgroundColor: unreadOnly ? "var(--ink)" : "var(--surface)",
              color: unreadOnly ? "var(--paper)" : "var(--ink-2)",
            }}
          >
            Unread ({unreadCount})
          </button>
        </div>
      </div>

      {/* Feed Panel */}
      <Panel
        title={
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <Bell size={16} />
            <span>Alert & Event Feed</span>
          </span>
        }
        actions={
          <Badge tone="neutral">
            Showing {filteredItems.length} of {items.length}
          </Badge>
        }
      >
        {loading ? (
          <div style={{ display: "grid", gap: 10 }}>
            <Skeleton h={64} />
            <Skeleton h={64} />
            <Skeleton h={64} />
          </div>
        ) : filteredItems.length === 0 ? (
          <EmptyState title={unreadOnly ? "No unread notifications" : "No notifications in this category"}>
            <span style={{ fontSize: "var(--fs-0)" }}>
              {unreadOnly
                ? "You are all caught up across treasury alerts and approvals."
                : "Try switching category filters or refreshing the feed."}
            </span>
          </EmptyState>
        ) : (
          <div style={{ display: "grid", gap: 10 }}>
            {filteredItems.map((item) => {
              const toneVar = item.tone ? `var(--${item.tone})` : "var(--info)";
              const badgeTone: Tone = item.tone || "info";
              return (
                <div
                  key={item.id}
                  role={item.href ? "button" : undefined}
                  tabIndex={item.href ? 0 : undefined}
                  onClick={() => handleItemClick(item)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      handleItemClick(item);
                    }
                  }}
                  style={{
                    padding: "12px 14px",
                    borderRadius: "var(--r-ctl)",
                    border: "1px solid var(--rule)",
                    borderLeft: `4px solid ${toneVar}`,
                    backgroundColor: item.read ? "var(--surface)" : "var(--sunken)",
                    cursor: item.href ? "pointer" : "default",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "flex-start",
                    gap: 16,
                    flexWrap: "wrap",
                  }}
                >
                  <div style={{ flex: 1, minWidth: 240, display: "grid", gap: 4 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      {!item.read && (
                        <span
                          aria-label="Unread"
                          style={{
                            width: 8,
                            height: 8,
                            borderRadius: "50%",
                            backgroundColor: toneVar,
                            flexShrink: 0,
                          }}
                        />
                      )}
                      <strong style={{ color: "var(--ink)", fontSize: "var(--fs-1)" }}>
                        {item.title}
                      </strong>
                      <Badge tone={badgeTone} hollow>
                        {item.category}
                      </Badge>
                    </div>

                    <p style={{ margin: 0, color: "var(--ink-2)", fontSize: "var(--fs-0)", lineHeight: 1.45 }}>
                      {item.body || item.message}
                    </p>

                    <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 2 }}>
                      <span className="bz-faint" style={{ fontSize: "0.78rem" }}>
                        {formatTimestamp(item.createdAt)}
                      </span>
                      {item.href && (
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                            fontSize: "0.78rem",
                            color: "var(--info)",
                            fontWeight: 600,
                          }}
                        >
                          <span>Open {item.href}</span>
                          <ArrowUpRight size={13} />
                        </span>
                      )}
                    </div>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    {!item.read ? (
                      <Button
                        variant="secondary"
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleMarkRead(item);
                        }}
                        style={{ padding: "5px 10px", fontSize: "var(--fs-0)" }}
                      >
                        <Check size={14} />
                        <span>Mark Read</span>
                      </Button>
                    ) : (
                      <Badge tone="neutral" hollow>
                        Read
                      </Badge>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Panel>
    </div>
  );
}
