import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Badge,
  Banner,
  Button,
  CopyChip,
  EmptyState,
  Field,
  Panel,
  Skeleton,
  Tabs,
  TextInput,
  type Tone,
} from "../primitives";
import {
  completeOAuthCallback,
  disconnectConnector,
  listConnectors,
  saveConnectorConfig,
  startOAuthConnect,
  testConnectorConnection,
  type ConnectorCategory,
  type ConnectorDto,
  type ConnectorStatus,
  type OAuthConnectResponse,
} from "../api/integrationsPhase4Api";
import { useAuth } from "../context/AuthContext";

type CategoryFilter = "ALL" | ConnectorCategory;

interface CardTestFeedback {
  ok: boolean;
  latencyMs: number;
  message: string;
  testedAt: string;
}

const CATEGORY_LABELS: Record<CategoryFilter, string> = {
  ALL: "All",
  PAYMENT_INFRA: "Payment Infra",
  BANKING_FIAT: "Banking & Fiat",
  ERP: "ERP Systems",
  NOTIFICATIONS: "Notifications",
  ONCHAIN_COMPLIANCE: "On-Chain & Compliance",
};

const CATEGORY_TONES: Record<ConnectorCategory, Tone> = {
  PAYMENT_INFRA: "liquid",
  BANKING_FIAT: "info",
  ERP: "invested",
  NOTIFICATIONS: "gate",
  ONCHAIN_COMPLIANCE: "auto",
};

const STATUS_TONES: Record<ConnectorStatus, Tone> = {
  CONNECTED: "auto",
  DISCONNECTED: "neutral",
  ERROR: "danger",
};

const OAUTH_CAPABLE_PROVIDERS = new Set(["GOOGLE_WORKSPACE", "MICROSOFT_365"]);

function buildOAuthAuthorizationUrl(
  providerId: string,
  clientId: string,
  callbackUrl: string,
  state: string
): string {
  const isGoogle = providerId === "GOOGLE_WORKSPACE";
  const baseUrl = isGoogle
    ? "https://accounts.google.com/o/oauth2/v2/auth"
    : "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";
  const scope = isGoogle
    ? "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/drive.readonly"
    : "Mail.Read Files.Read.All offline_access";
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: callbackUrl,
    response_type: "code",
    scope,
    state,
    access_type: "offline",
    prompt: "consent",
  });
  return `${baseUrl}?${params.toString()}`;
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function IntegrationsView() {
  const { role, demoMode } = useAuth();
  const upperRole = (role || "").trim().toUpperCase();
  const isReadOnlyRole =
    !demoMode &&
    (!upperRole ||
      upperRole === "VIEWER" ||
      upperRole === "AUDITOR" ||
      upperRole === "AUDITOR_VIEWER");
  const isAdminRole =
    demoMode || ["OWNER", "ADMIN", "CFO", "MASTER_ADMIN"].includes(upperRole);

  const [connectors, setConnectors] = useState<ConnectorDto[]>([]);
  const [connectedCount, setConnectedCount] = useState<number>(0);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedCategory, setSelectedCategory] = useState<CategoryFilter>("ALL");
  const [searchQuery, setSearchQuery] = useState<string>("");

  const [banner, setBanner] = useState<{ tone: Tone; title?: string; message: string } | null>(null);
  const [testingProviderId, setTestingProviderId] = useState<string | null>(null);
  const [disconnectingProviderId, setDisconnectingProviderId] = useState<string | null>(null);
  const [cardFeedback, setCardFeedback] = useState<Record<string, CardTestFeedback>>({});

  // Configuration Drawer / Modal state
  const [activeConnector, setActiveConnector] = useState<ConnectorDto | null>(null);
  const [formValues, setFormValues] = useState<Record<string, string>>({});
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, boolean>>({});
  const [isSavingConfig, setIsSavingConfig] = useState<boolean>(false);
  const [isTestingModal, setIsTestingModal] = useState<boolean>(false);
  const [modalFeedback, setModalFeedback] = useState<{ tone: Tone; message: string } | null>(null);

  // OAuth 2.0 Drawer state
  const [oauthSession, setOauthSession] = useState<OAuthConnectResponse | null>(null);
  const [oauthCode, setOauthCode] = useState<string>("");
  const [isStartingOAuth, setIsStartingOAuth] = useState<boolean>(false);
  const [isExchangingOAuth, setIsExchangingOAuth] = useState<boolean>(false);
  const [isRefreshingOAuthStatus, setIsRefreshingOAuthStatus] = useState<boolean>(false);
  const [oauthFeedback, setOauthFeedback] = useState<{ tone: Tone; message: string } | null>(null);

  const syncConnectorCounts = useCallback((list: ConnectorDto[]) => {
    setConnectedCount(list.filter((c) => c.status === "CONNECTED").length);
    setTotalCount(list.length);
  }, []);

  const fetchConnectors = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    const res = await listConnectors();
    if (res.success && res.data && Array.isArray(res.data.connectors)) {
      const connectorsList = res.data.connectors;
      setConnectors(connectorsList);
      setConnectedCount(
        typeof res.data.connectedCount === "number"
          ? res.data.connectedCount
          : connectorsList.filter((c) => c.status === "CONNECTED").length
      );
      setTotalCount(
        typeof res.data.totalCount === "number" ? res.data.totalCount : connectorsList.length
      );
      setActiveConnector((prev) =>
        prev ? connectorsList.find((c) => c.providerId === prev.providerId) ?? prev : null
      );
    } else {
      setConnectors([]);
      setConnectedCount(0);
      setTotalCount(0);
      setLoadError(res.error || "Failed to load connectors from server.");
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void fetchConnectors();
  }, [fetchConnectors]);

  const applyUpdatedConnector = useCallback(
    (updated: ConnectorDto) => {
      setConnectors((prev) => {
        const next = prev.map((item) => (item.providerId === updated.providerId ? updated : item));
        syncConnectorCounts(next);
        return next;
      });
      setActiveConnector((prev) => (prev && prev.providerId === updated.providerId ? updated : prev));
    },
    [syncConnectorCounts]
  );

  const openConfigModal = (connector: ConnectorDto) => {
    const initial: Record<string, string> = {};
    for (const field of connector.fields) {
      // Never prefill secret values with masked strings; prefill non-secret fields if present
      if (!field.secret && connector.maskedConfig[field.key]) {
        initial[field.key] = connector.maskedConfig[field.key];
      } else {
        initial[field.key] = "";
      }
    }
    setFormValues(initial);
    setRevealedSecrets({});
    setModalFeedback(null);
    setOauthSession(null);
    setOauthCode("");
    setOauthFeedback(null);
    setActiveConnector(connector);
  };

  const closeConfigModal = () => {
    if (isSavingConfig || isTestingModal || isStartingOAuth || isExchangingOAuth) return;
    setActiveConnector(null);
    setFormValues({});
    setRevealedSecrets({});
    setModalFeedback(null);
    setOauthSession(null);
    setOauthCode("");
    setOauthFeedback(null);
  };

  const buildPayloadConfig = (): Record<string, string> => {
    const config: Record<string, string> = {};
    for (const [key, val] of Object.entries(formValues)) {
      const trimmed = val.trim();
      if (trimmed.length > 0) {
        config[key] = trimmed;
      }
    }
    return config;
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeConnector || isReadOnlyRole) return;

    const config = buildPayloadConfig();
    const missingRequired = activeConnector.fields.filter((f) => {
      if (!f.required) return false;
      const hasNewValue = Boolean(config[f.key]);
      const hasExistingValue = Boolean(activeConnector.maskedConfig[f.key]);
      return !hasNewValue && !hasExistingValue;
    });

    if (missingRequired.length > 0) {
      setModalFeedback({
        tone: "danger",
        message: `Please provide required field(s): ${missingRequired.map((f) => f.label).join(", ")}`,
      });
      return;
    }

    setIsSavingConfig(true);
    setModalFeedback(null);

    const res = await saveConnectorConfig(activeConnector.providerId, config);
    if (res.success && res.data) {
      applyUpdatedConnector(res.data);
      setBanner({
        tone: "auto",
        title: `${res.data.name} saved`,
        message: "Credentials encrypted at rest with AES-256-GCM and connector status updated.",
      });
      setIsSavingConfig(false);
      setActiveConnector(null);
      setFormValues({});
      setRevealedSecrets({});
    } else {
      setModalFeedback({
        tone: "danger",
        message: res.error || "Failed to save connector configuration.",
      });
      setIsSavingConfig(false);
    }
  };

  const handleTestCard = async (connector: ConnectorDto) => {
    if (isReadOnlyRole) return;
    setTestingProviderId(connector.providerId);
    const res = await testConnectorConnection(connector.providerId);
    if (res.success && res.data) {
      const result = res.data;
      if (result.connector) {
        applyUpdatedConnector(result.connector);
      }
      setCardFeedback((prev) => ({
        ...prev,
        [connector.providerId]: {
          ok: result.ok,
          latencyMs: result.latencyMs,
          message: result.message,
          testedAt: result.testedAt,
        },
      }));
      setBanner({
        tone: result.ok ? "auto" : "danger",
        title: `${connector.name} connection test ${result.ok ? "passed" : "failed"}`,
        message: `${result.message} (${result.latencyMs}ms)`,
      });
    } else {
      setBanner({
        tone: "danger",
        title: `${connector.name} test error`,
        message: res.error || "Unable to complete connection test.",
      });
    }
    setTestingProviderId(null);
  };

  const handleTestInModal = async () => {
    if (!activeConnector || isReadOnlyRole) return;
    setIsTestingModal(true);
    setModalFeedback(null);
    const config = buildPayloadConfig();
    const res = await testConnectorConnection(
      activeConnector.providerId,
      Object.keys(config).length > 0 ? config : undefined
    );
    if (res.success && res.data) {
      const result = res.data;
      if (result.connector) {
        applyUpdatedConnector(result.connector);
      }
      setCardFeedback((prev) => ({
        ...prev,
        [activeConnector.providerId]: {
          ok: result.ok,
          latencyMs: result.latencyMs,
          message: result.message,
          testedAt: result.testedAt,
        },
      }));
      setModalFeedback({
        tone: result.ok ? "auto" : "danger",
        message: `${result.ok ? "PASS" : "FAIL"} (${result.latencyMs}ms) — ${result.message}`,
      });
    } else {
      setModalFeedback({
        tone: "danger",
        message: res.error || "Connection test failed.",
      });
    }
    setIsTestingModal(false);
  };

  const handleDisconnect = async (connector: ConnectorDto) => {
    if (isReadOnlyRole || !isAdminRole) return;
    setDisconnectingProviderId(connector.providerId);
    const res = await disconnectConnector(connector.providerId);
    if (res.success) {
      setConnectors((prev) => {
        const next = prev.map((c) =>
          c.providerId === connector.providerId
            ? {
                ...c,
                status: "DISCONNECTED" as const,
                maskedConfig: {},
                connectedAt: null,
              }
            : c
        );
        syncConnectorCounts(next);
        return next;
      });
      setCardFeedback((prev) => {
        const copy = { ...prev };
        delete copy[connector.providerId];
        return copy;
      });
      setBanner({
        tone: "info",
        title: `${connector.name} disconnected`,
        message: "Stored credentials have been revoked and removed from active sync.",
      });
    } else {
      setBanner({
        tone: "danger",
        title: `Failed to disconnect ${connector.name}`,
        message: res.error || "Could not disconnect provider.",
      });
    }
    setDisconnectingProviderId(null);
  };

  const handleStartOAuth = async () => {
    if (!activeConnector || isReadOnlyRole) return;
    setIsStartingOAuth(true);
    setOauthFeedback(null);

    const res = await startOAuthConnect(activeConnector.providerId);
    if (res.success && res.data) {
      setOauthSession(res.data);
      setOauthFeedback({
        tone: "info",
        message: `Signed OAuth state generated for ${activeConnector.name} (expires in ${res.data.expiresInSeconds}s).`,
      });
    } else {
      setOauthFeedback({
        tone: "danger",
        message: res.error || "Failed to initialize OAuth 2.0 connection.",
      });
    }
    setIsStartingOAuth(false);
  };

  const handleOpenConsentWindow = () => {
    if (!activeConnector || !oauthSession || isReadOnlyRole) return;
    const clientId = (formValues.clientId || "").trim();
    if (!clientId) {
      setOauthFeedback({
        tone: "gate",
        message:
          "Enter an OAuth Client ID in Advanced / Manual Credentials below to open the consent popup, or paste an authorization code from a server-managed flow.",
      });
      return;
    }
    const authUrl = buildOAuthAuthorizationUrl(
      activeConnector.providerId,
      clientId,
      oauthSession.callbackUrl,
      oauthSession.state
    );
    window.open(authUrl, "_blank", "noopener,noreferrer,width=560,height=680");
  };

  const handleCompleteOAuthExchange = async () => {
    if (!activeConnector || !oauthSession || isReadOnlyRole) return;
    const trimmedCode = oauthCode.trim();
    if (!trimmedCode) {
      setOauthFeedback({
        tone: "danger",
        message: "Please enter the authorization code from the provider callback.",
      });
      return;
    }

    setIsExchangingOAuth(true);
    setOauthFeedback(null);

    const res = await completeOAuthCallback({
      provider: activeConnector.providerId,
      state: oauthSession.state,
      code: trimmedCode,
      redirectUri: oauthSession.callbackUrl,
    });

    if (res.success) {
      const successMsg =
        res.data?.message || `OAuth tokens exchanged and encrypted for ${activeConnector.name}.`;
      await fetchConnectors();
      setOauthCode("");
      setOauthFeedback({ tone: "auto", message: successMsg });
      setModalFeedback({ tone: "auto", message: successMsg });
      setBanner({
        tone: "auto",
        title: `${activeConnector.name} OAuth connected`,
        message: successMsg,
      });
    } else {
      setOauthFeedback({
        tone: "danger",
        message: res.error || "OAuth authorization code exchange failed.",
      });
    }
    setIsExchangingOAuth(false);
  };

  const handleRefreshOAuthStatus = async () => {
    setIsRefreshingOAuthStatus(true);
    await fetchConnectors();
    setOauthFeedback({
      tone: "info",
      message: "Connector status refreshed from server.",
    });
    setIsRefreshingOAuthStatus(false);
  };

  const categoryTabs = useMemo(() => {
    const categories: CategoryFilter[] = [
      "ALL",
      "PAYMENT_INFRA",
      "BANKING_FIAT",
      "ERP",
      "NOTIFICATIONS",
      "ONCHAIN_COMPLIANCE",
    ];
    return categories.map((cat) => ({
      id: cat,
      label: CATEGORY_LABELS[cat],
      count:
        cat === "ALL"
          ? connectors.length
          : connectors.filter((c) => c.category === cat).length,
    }));
  }, [connectors]);

  const filteredConnectors = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return connectors.filter((c) => {
      if (selectedCategory !== "ALL" && c.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.providerId.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q) ||
        CATEGORY_LABELS[c.category].toLowerCase().includes(q)
      );
    });
  }, [connectors, selectedCategory, searchQuery]);

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {/* Header */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          alignItems: "flex-end",
          gap: 16,
        }}
      >
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <h1 style={{ fontSize: "var(--fs-3)", fontWeight: 700, margin: 0, color: "var(--ink)" }}>
              Connector Studio
            </h1>
            <Badge tone={connectedCount > 0 ? "auto" : "neutral"}>
              {connectedCount} / {totalCount} Connected
            </Badge>
          </div>
          <p className="bz-faint" style={{ margin: "4px 0 0", fontSize: "var(--fs-0)" }}>
            Configure payment rails, corporate banking feeds, ERP ledgers, notifications, and on-chain compliance providers.
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <TextInput
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search connectors..."
            aria-label="Search connectors"
            style={{ width: 240 }}
          />
          <Button variant="secondary" onClick={() => void fetchConnectors()} loading={loading}>
            Refresh
          </Button>
        </div>
      </div>

      {/* Read-only Role Banner */}
      {isReadOnlyRole && (
        <Banner tone="info" title="Read-Only Access">
          Signed in with role <strong>{upperRole || "VIEWER"}</strong>. Connector configuration updates, OAuth flows, connection tests, and disconnects are disabled.
        </Banner>
      )}

      {/* Feedback Banner */}
      {banner && (
        <Banner tone={banner.tone} title={banner.title}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
            <span>{banner.message}</span>
            <Button variant="quiet" onClick={() => setBanner(null)} style={{ padding: "2px 8px" }}>
              Dismiss
            </Button>
          </div>
        </Banner>
      )}

      {/* Load Error State */}
      {loadError && (
        <Banner tone="danger" title="Unable to load connectors">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
            <span>{loadError}</span>
            <Button variant="secondary" onClick={() => void fetchConnectors()}>
              Retry
            </Button>
          </div>
        </Banner>
      )}

      {/* Category Filter Tabs */}
      <Tabs tabs={categoryTabs} value={selectedCategory} onChange={setSelectedCategory} />

      {/* Content Area: Loading / Empty / Connector Cards Grid */}
      {loading ? (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(330px, 1fr))",
            gap: 16,
          }}
        >
          {Array.from({ length: 6 }).map((_, idx) => (
            <Panel key={idx}>
              <div style={{ display: "grid", gap: 10 }}>
                <Skeleton w="60%" h={20} />
                <Skeleton w="40%" h={14} />
                <Skeleton w="100%" h={36} />
                <Skeleton w="80%" h={14} />
                <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                  <Skeleton w={90} h={30} />
                  <Skeleton w={120} h={30} />
                </div>
              </div>
            </Panel>
          ))}
        </div>
      ) : filteredConnectors.length === 0 ? (
        <Panel>
          <EmptyState
            title={connectors.length === 0 ? "No connectors available" : "No matching connectors"}
            action={
              connectors.length > 0 ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setSelectedCategory("ALL");
                    setSearchQuery("");
                  }}
                >
                  Reset Filters
                </Button>
              ) : (
                <Button variant="secondary" onClick={() => void fetchConnectors()}>
                  Reload Connectors
                </Button>
              )
            }
          >
            <p className="bz-faint" style={{ margin: "6px 0 0", fontSize: "var(--fs-0)" }}>
              {connectors.length === 0
                ? "The backend did not return any registered connectors."
                : "Try clearing your search query or switching to the All category tab."}
            </p>
          </EmptyState>
        </Panel>
      ) : (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(340px, 1fr))",
            gap: 16,
          }}
        >
          {filteredConnectors.map((connector) => {
            const maskedEntries = Object.entries(connector.maskedConfig || {}).filter(
              ([, v]) => typeof v === "string" && v.length > 0
            );
            const liveFeedback = cardFeedback[connector.providerId];
            const effectiveTestStatus = liveFeedback
              ? liveFeedback.ok
                ? "PASS"
                : "FAIL"
              : connector.lastTestStatus;
            const effectiveLatency = liveFeedback ? liveFeedback.latencyMs : connector.lastTestLatencyMs;
            const effectiveTestedAt = liveFeedback ? liveFeedback.testedAt : connector.lastTestedAt;
            const effectiveTestMessage = liveFeedback ? liveFeedback.message : connector.lastTestMessage;

            const isTesting = testingProviderId === connector.providerId;
            const isDisconnecting = disconnectingProviderId === connector.providerId;

            return (
              <section
                key={connector.providerId}
                className="bz-panel"
                style={{
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                }}
              >
                <div className="bz-body" style={{ display: "grid", gap: 12 }}>
                  {/* Card Top Row */}
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                    <div style={{ minWidth: 0 }}>
                      <h3
                        style={{
                          margin: 0,
                          fontSize: "var(--fs-1)",
                          fontWeight: 600,
                          color: "var(--ink)",
                        }}
                      >
                        {connector.name}
                      </h3>
                      <div
                        style={{
                          fontFamily: "var(--font-hash)",
                          fontSize: "0.75rem",
                          color: "var(--ink-3)",
                          marginTop: 2,
                        }}
                      >
                        {connector.providerId}
                      </div>
                    </div>
                    <Badge tone={STATUS_TONES[connector.status]}>{connector.status}</Badge>
                  </div>

                  {/* Category Badge */}
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <Badge tone={CATEGORY_TONES[connector.category]} hollow>
                      {CATEGORY_LABELS[connector.category]}
                    </Badge>
                    {OAUTH_CAPABLE_PROVIDERS.has(connector.providerId) && (
                      <Badge tone="info" hollow>
                        OAuth 2.0
                      </Badge>
                    )}
                    {connector.connectedAt && (
                      <span style={{ fontSize: "0.75rem", color: "var(--ink-3)" }}>
                        Connected {formatDateTime(connector.connectedAt)}
                      </span>
                    )}
                  </div>

                  {/* Description */}
                  <p style={{ margin: 0, fontSize: "var(--fs-0)", color: "var(--ink-2)", lineHeight: 1.45 }}>
                    {connector.description}
                  </p>

                  {/* Masked Config Summary */}
                  <div
                    style={{
                      background: "var(--sunken)",
                      border: "1px solid var(--rule)",
                      borderRadius: "var(--r-ctl)",
                      padding: "8px 10px",
                      display: "grid",
                      gap: 4,
                    }}
                  >
                    <div
                      style={{
                        fontSize: "0.72rem",
                        fontWeight: 600,
                        textTransform: "uppercase",
                        letterSpacing: "0.04em",
                        color: "var(--ink-3)",
                      }}
                    >
                      Configured Fields ({maskedEntries.length}/{connector.fields.length})
                    </div>
                    {maskedEntries.length === 0 ? (
                      <span style={{ fontSize: "0.8rem", color: "var(--ink-3)" }}>
                        No credentials configured yet
                      </span>
                    ) : (
                      maskedEntries.slice(0, 3).map(([k, v]) => (
                        <div
                          key={k}
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            gap: 8,
                            fontSize: "0.78rem",
                          }}
                        >
                          <span style={{ color: "var(--ink-2)" }}>{k}</span>
                          <span
                            style={{
                              fontFamily: "var(--font-hash)",
                              color: "var(--ink)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                              maxWidth: 165,
                            }}
                            title={v}
                          >
                            {v}
                          </span>
                        </div>
                      ))
                    )}
                    {maskedEntries.length > 3 && (
                      <span style={{ fontSize: "0.75rem", color: "var(--ink-3)" }}>
                        +{maskedEntries.length - 3} more field(s)
                      </span>
                    )}
                  </div>

                  {/* Last Tested Telemetry */}
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                      flexWrap: "wrap",
                      fontSize: "0.78rem",
                      color: "var(--ink-3)",
                    }}
                  >
                    <span>Last tested: {formatDateTime(effectiveTestedAt)}</span>
                    {effectiveTestStatus && (
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <Badge tone={effectiveTestStatus === "PASS" ? "auto" : "danger"}>
                          {effectiveTestStatus}
                          {effectiveLatency !== null && effectiveLatency !== undefined
                            ? ` · ${effectiveLatency}ms`
                            : ""}
                        </Badge>
                      </div>
                    )}
                  </div>

                  {effectiveTestMessage && (
                    <div
                      style={{
                        fontSize: "0.78rem",
                        padding: "6px 8px",
                        borderRadius: "var(--r-ctl)",
                        background:
                          effectiveTestStatus === "FAIL" ? "var(--danger-bg)" : "var(--auto-bg)",
                        color: effectiveTestStatus === "FAIL" ? "var(--danger)" : "var(--auto)",
                      }}
                    >
                      {effectiveTestMessage}
                    </div>
                  )}

                  {/* Card Actions */}
                  <div
                    style={{
                      display: "flex",
                      gap: 8,
                      flexWrap: "wrap",
                      paddingTop: 8,
                      borderTop: "1px solid var(--rule)",
                    }}
                  >
                    <Button variant="primary" onClick={() => openConfigModal(connector)}>
                      {isReadOnlyRole ? "Inspect" : "Configure"}
                    </Button>
                    <Button
                      variant="secondary"
                      loading={isTesting}
                      disabled={isReadOnlyRole}
                      onClick={() => void handleTestCard(connector)}
                    >
                      Test Connection
                    </Button>
                    {connector.status !== "DISCONNECTED" && (
                      <Button
                        variant="danger"
                        loading={isDisconnecting}
                        disabled={!isAdminRole || isReadOnlyRole}
                        title={
                          !isAdminRole || isReadOnlyRole
                            ? "Requires OWNER, ADMIN, CFO, or MASTER_ADMIN role"
                            : undefined
                        }
                        onClick={() => void handleDisconnect(connector)}
                      >
                        Disconnect
                      </Button>
                    )}
                  </div>
                </div>
              </section>
            );
          })}
        </div>
      )}

      {/* Configuration Drawer / Modal */}
      {activeConnector && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="connector-config-title"
          style={{
            position: "fixed",
            inset: 0,
            background: "var(--backdrop)",
            display: "flex",
            justifyContent: "flex-end",
            zIndex: 1000,
          }}
          onClick={closeConfigModal}
        >
          <div
            style={{
              width: "100%",
              maxWidth: 520,
              height: "100%",
              background: "var(--surface)",
              borderLeft: "1px solid var(--rule)",
              boxShadow: "var(--shadow-lg)",
              display: "flex",
              flexDirection: "column",
              overflowY: "auto",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div
              style={{
                padding: "20px 24px",
                borderBottom: "1px solid var(--rule)",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "flex-start",
                gap: 12,
              }}
            >
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <h2
                    id="connector-config-title"
                    style={{ margin: 0, fontSize: "var(--fs-2)", fontWeight: 700, color: "var(--ink)" }}
                  >
                    {activeConnector.name}
                  </h2>
                  <Badge tone={STATUS_TONES[activeConnector.status]}>{activeConnector.status}</Badge>
                  {OAUTH_CAPABLE_PROVIDERS.has(activeConnector.providerId) && (
                    <Badge tone="info" hollow>
                      OAuth 2.0
                    </Badge>
                  )}
                </div>
                <div
                  style={{
                    fontFamily: "var(--font-hash)",
                    fontSize: "0.78rem",
                    color: "var(--ink-3)",
                    marginTop: 4,
                  }}
                >
                  {activeConnector.providerId} · {CATEGORY_LABELS[activeConnector.category]}
                </div>
              </div>
              <Button
                variant="quiet"
                onClick={closeConfigModal}
                disabled={isSavingConfig || isTestingModal || isStartingOAuth || isExchangingOAuth}
              >
                Close
              </Button>
            </div>

            {/* Modal Body */}
            <form
              onSubmit={handleSaveConfig}
              style={{ padding: "20px 24px", display: "grid", gap: 16, flex: 1, alignContent: "start" }}
            >
              <p style={{ margin: 0, fontSize: "var(--fs-0)", color: "var(--ink-2)" }}>
                {activeConnector.description}
              </p>

              <Banner tone="info" title="Encrypted at Rest (AES-256-GCM)">
                Secret keys and OAuth tokens are encrypted using AES-256-GCM before storage. Leave a secret field blank to keep its existing encrypted value.
              </Banner>

              {modalFeedback && <Banner tone={modalFeedback.tone}>{modalFeedback.message}</Banner>}

              {OAUTH_CAPABLE_PROVIDERS.has(activeConnector.providerId) && (
                <div
                  style={{
                    background: "var(--sunken)",
                    border: "1px solid var(--rule)",
                    borderRadius: "var(--r-panel)",
                    padding: 16,
                    display: "grid",
                    gap: 12,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                      flexWrap: "wrap",
                    }}
                  >
                    <strong style={{ fontSize: "var(--fs-1)", color: "var(--ink)" }}>
                      Connect via OAuth 2.0
                    </strong>
                    <Badge tone="info">OAuth 2.0 Flow</Badge>
                  </div>

                  <p style={{ margin: 0, fontSize: "0.82rem", color: "var(--ink-2)", lineHeight: 1.45 }}>
                    Authorize {activeConnector.name} using a signed OAuth state nonce and exchange the authorization code for AES-256-GCM encrypted tokens.
                  </p>

                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <Button
                      type="button"
                      variant="primary"
                      loading={isStartingOAuth}
                      disabled={isReadOnlyRole || isExchangingOAuth}
                      onClick={() => void handleStartOAuth()}
                    >
                      Connect via OAuth
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      loading={isRefreshingOAuthStatus}
                      disabled={isStartingOAuth || isExchangingOAuth}
                      onClick={() => void handleRefreshOAuthStatus()}
                    >
                      Refresh Connector Status
                    </Button>
                  </div>

                  {oauthFeedback && <Banner tone={oauthFeedback.tone}>{oauthFeedback.message}</Banner>}

                  {oauthSession && (
                    <div
                      style={{
                        display: "grid",
                        gap: 12,
                        paddingTop: 10,
                        borderTop: "1px solid var(--rule)",
                      }}
                    >
                      <div style={{ display: "grid", gap: 6 }}>
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: 8,
                            fontSize: "0.78rem",
                            color: "var(--ink-3)",
                          }}
                        >
                          <span>Signed OAuth State Nonce</span>
                          <Badge tone="neutral">TTL: {oauthSession.expiresInSeconds}s</Badge>
                        </div>
                        <CopyChip value={oauthSession.state} label="OAuth state" />
                      </div>

                      <div style={{ display: "grid", gap: 6 }}>
                        <span style={{ fontSize: "0.78rem", color: "var(--ink-3)" }}>
                          Registered Callback URL
                        </span>
                        <CopyChip value={oauthSession.callbackUrl} label="OAuth callback URL" />
                      </div>

                      <div style={{ display: "grid", gap: 6 }}>
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                          <Button
                            type="button"
                            variant="secondary"
                            disabled={isReadOnlyRole || !(formValues.clientId || "").trim()}
                            onClick={handleOpenConsentWindow}
                          >
                            Open Provider Consent Window
                          </Button>
                        </div>
                        <span style={{ fontSize: "0.76rem", color: "var(--ink-3)", lineHeight: 1.4 }}>
                          {(formValues.clientId || "").trim()
                            ? `Opens ${activeConnector.name} consent in a popup window with redirect_uri set to the registered callback URL.`
                            : "Client ID is not filled in Advanced / Manual Credentials below (or is server-managed). Enter a Client ID below to launch the popup, or paste an authorization code from your consent redirect."}
                        </span>
                      </div>

                      <div
                        style={{
                          display: "grid",
                          gap: 10,
                          paddingTop: 10,
                          borderTop: "1px solid var(--rule)",
                        }}
                      >
                        <strong style={{ fontSize: "0.84rem", color: "var(--ink)" }}>
                          Exchange Authorization Code
                        </strong>
                        <Field
                          label="Authorization Code"
                          hint="Paste the 'code' query parameter returned to the callback URL."
                        >
                          {(id, describedBy) => (
                            <TextInput
                              id={id}
                              aria-describedby={describedBy}
                              value={oauthCode}
                              onChange={(e) => setOauthCode(e.target.value)}
                              placeholder="Enter authorization code..."
                              disabled={isReadOnlyRole || isExchangingOAuth}
                            />
                          )}
                        </Field>
                        <div style={{ display: "flex", gap: 8 }}>
                          <Button
                            type="button"
                            variant="primary"
                            loading={isExchangingOAuth}
                            disabled={isReadOnlyRole || !oauthCode.trim()}
                            onClick={() => void handleCompleteOAuthExchange()}
                          >
                            Complete OAuth Exchange
                          </Button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {OAUTH_CAPABLE_PROVIDERS.has(activeConnector.providerId) && (
                <div
                  style={{
                    fontSize: "0.78rem",
                    fontWeight: 600,
                    textTransform: "uppercase",
                    letterSpacing: "0.04em",
                    color: "var(--ink-3)",
                    paddingTop: 4,
                  }}
                >
                  Advanced / Manual Credentials
                </div>
              )}

              {activeConnector.fields.length === 0 ? (
                <EmptyState title="No configurable fields">
                  <p className="bz-faint" style={{ margin: "4px 0 0", fontSize: "var(--fs-0)" }}>
                    This connector does not require manual credential fields.
                  </p>
                </EmptyState>
              ) : (
                activeConnector.fields.map((field) => {
                  const existingMasked = activeConnector.maskedConfig[field.key];
                  const isRevealed = Boolean(revealedSecrets[field.key]);
                  const labelText = field.required ? `${field.label} *` : field.label;
                  const hintText = field.secret
                    ? existingMasked
                      ? `Stored (AES-256-GCM): ${existingMasked} — enter a new value to rotate.`
                      : "Stored encrypted with AES-256-GCM."
                    : existingMasked
                    ? `Current value: ${existingMasked}`
                    : undefined;

                  return (
                    <Field key={field.key} label={labelText} hint={hintText}>
                      {(id, describedBy) => (
                        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                          <TextInput
                            id={id}
                            aria-describedby={describedBy}
                            type={field.secret && !isRevealed ? "password" : "text"}
                            value={formValues[field.key] ?? ""}
                            onChange={(e) =>
                              setFormValues((prev) => ({
                                ...prev,
                                [field.key]: e.target.value,
                              }))
                            }
                            placeholder={
                              field.secret && existingMasked
                                ? existingMasked
                                : field.placeholder || `Enter ${field.label}`
                            }
                            required={field.required && !existingMasked}
                            disabled={isReadOnlyRole}
                            style={{ flex: 1 }}
                          />
                          {field.secret && (
                            <Button
                              type="button"
                              variant="quiet"
                              onClick={() =>
                                setRevealedSecrets((prev) => ({
                                  ...prev,
                                  [field.key]: !prev[field.key],
                                }))
                              }
                            >
                              {isRevealed ? "Hide" : "Show"}
                            </Button>
                          )}
                        </div>
                      )}
                    </Field>
                  );
                })
              )}

              {/* Modal Footer Actions */}
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 10,
                  flexWrap: "wrap",
                  paddingTop: 16,
                  marginTop: 8,
                  borderTop: "1px solid var(--rule)",
                }}
              >
                <Button
                  type="button"
                  variant="secondary"
                  loading={isTestingModal}
                  disabled={isReadOnlyRole || isSavingConfig}
                  onClick={() => void handleTestInModal()}
                >
                  Test Connection
                </Button>

                <div style={{ display: "flex", gap: 10 }}>
                  <Button
                    type="button"
                    variant="quiet"
                    onClick={closeConfigModal}
                    disabled={isSavingConfig || isTestingModal || isStartingOAuth || isExchangingOAuth}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    loading={isSavingConfig}
                    disabled={isReadOnlyRole || isTestingModal}
                  >
                    Save Configuration
                  </Button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default IntegrationsView;
