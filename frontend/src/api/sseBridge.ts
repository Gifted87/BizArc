/**
 * BizArc Live Server-Sent Events (SSE) Bridge
 * Streams real-time backend telemetry, invalidates TanStack Query caches,
 * and produces human-readable notifications with exponential backoff reconnect.
 */

import { useEffect, useRef, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

export type SseStatus = "connecting" | "connected" | "disconnected" | "error";

export interface SseNotification {
  id: string;
  type: string;
  title: string;
  detail: string;
  timestamp: string;
  tone: "info" | "auto" | "gate" | "danger";
}

const SSE_EVENTS = [
  "balance:mutated",
  "liability:mutated",
  "sprs:created",
  "sprs:approved",
  "sprs:rejected",
  "deposit:confirmed",
  "discovery:completed",
  "circuit_breaker:tripped",
  "circuit_breaker:disarmed",
  "ledger:appended",
  "state_machine:transition",
  "yield:swept",
  "yield:recalled",
  "agent:started",
  "agent:thinking",
  "agent:tool_call",
  "agent:tool_result",
  "agent:response",
  "agent:completed",
  "agent:error",
  "agent:telemetry",
] as const;

const MIN_BACKOFF_MS = 2000;
const MAX_BACKOFF_MS = 30000;

function getInvalidationKeys(eventType: string): string[][] {
  switch (eventType) {
    case "balance:mutated":
    case "deposit:confirmed":
      return [["treasury"], ["accounts"]];
    case "yield:swept":
    case "yield:recalled":
      return [["treasury"], ["accounts"], ["ledger"]];
    case "liability:mutated":
    case "discovery:completed":
      return [["liabilities"], ["treasury"]];
    case "sprs:created":
    case "sprs:approved":
    case "sprs:rejected":
      return [["sprs"], ["treasury"], ["governance"]];
    case "circuit_breaker:tripped":
    case "circuit_breaker:disarmed":
      return [["governance"], ["operations"], ["treasury"]];
    case "ledger:appended":
    case "state_machine:transition":
      return [["ledger"], ["operations"]];
    case "agent:started":
    case "agent:response":
    case "agent:completed":
    case "agent:error":
    case "agent:telemetry":
      return [["agents"]];
    default:
      return [["operations"]];
  }
}

function buildNotification(eventType: string, data: any): SseNotification | null {
  if (eventType === "agent:telemetry") {
    return null;
  }

  const p: any =
    data && typeof data === "object" && data.payload && typeof data.payload === "object"
      ? data.payload
      : data;

  const now = new Date().toISOString();
  const id = `sse-${eventType}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const amount = p?.amountUsdc ?? p?.amount ?? data?.amountUsdc ?? data?.amount;
  const account = p?.accountId ?? p?.accountName ?? data?.accountId ?? data?.accountName;
  const agentName = p?.agentName ?? data?.agentName;

  switch (eventType) {
    case "balance:mutated":
      return {
        id,
        type: eventType,
        title: "Balance Updated",
        detail: account
          ? `Account ${account} liquidity balance updated${amount ? ` (${amount} USDC)` : ""}.`
          : "Treasury account balances were updated.",
        timestamp: now,
        tone: "info",
      };
    case "liability:mutated":
      return {
        id,
        type: eventType,
        title: "Liability Updated",
        detail: p?.title
          ? `${p.title}${amount ? ` — ${amount} USDC` : ""}`
          : "A scheduled liability record was updated.",
        timestamp: now,
        tone: "info",
      };
    case "sprs:created":
      return {
        id,
        type: eventType,
        title: "Approval Gate Triggered (SPRS)",
        detail: p?.reason || `New permission request requires human signature${amount ? ` (${amount} USDC)` : ""}.`,
        timestamp: now,
        tone: "gate",
      };
    case "sprs:approved":
      return {
        id,
        type: eventType,
        title: "SPRS Approved",
        detail: p?.requestId
          ? `Request ${p.requestId} was signed and approved.`
          : "Permission request approved.",
        timestamp: now,
        tone: "auto",
      };
    case "sprs:rejected":
      return {
        id,
        type: eventType,
        title: "SPRS Rejected",
        detail: p?.reason || p?.memo || "Permission request was rejected.",
        timestamp: now,
        tone: "danger",
      };
    case "deposit:confirmed":
      return {
        id,
        type: eventType,
        title: "Deposit Confirmed",
        detail: amount
          ? `${amount} USDC credited${account ? ` to ${account}` : ""}.`
          : "Incoming treasury deposit confirmed.",
        timestamp: now,
        tone: "auto",
      };
    case "discovery:completed":
      return {
        id,
        type: eventType,
        title: "Liability Discovery Complete",
        detail: p?.count != null
          ? `Discovered ${p.count} item(s) across connected sources.`
          : "Autonomous liability radar scan completed.",
        timestamp: now,
        tone: "auto",
      };
    case "circuit_breaker:tripped":
      return {
        id,
        type: eventType,
        title: "Emergency Stop Tripped",
        detail: p?.reason || "All autonomous treasury operations have been halted.",
        timestamp: now,
        tone: "danger",
      };
    case "circuit_breaker:disarmed":
      return {
        id,
        type: eventType,
        title: "Circuit Breaker Disarmed",
        detail: "Autonomous treasury swarm operations have resumed.",
        timestamp: now,
        tone: "auto",
      };
    case "ledger:appended":
      return {
        id,
        type: eventType,
        title: "Ledger Entry Sealed",
        detail: p?.actionType
          ? `${p.actionType}${amount ? ` (${amount} USDC)` : ""} appended to hash chain.`
          : "New cryptographic voucher appended to journal.",
        timestamp: now,
        tone: "info",
      };
    case "state_machine:transition":
      return {
        id,
        type: eventType,
        title: "Workflow State Transition",
        detail: p?.toState
          ? `Transitioned to ${p.toState}.`
          : "Treasury state machine advanced.",
        timestamp: now,
        tone: "info",
      };
    case "yield:swept":
      return {
        id,
        type: eventType,
        title: "Yield Sweep Executed",
        detail: amount
          ? `Swept ${amount} USDC${account ? ` from ${account}` : ""} into USYC yield vault.`
          : "Idle surplus swept into tokenized yield.",
        timestamp: now,
        tone: "auto",
      };
    case "yield:recalled":
      return {
        id,
        type: eventType,
        title: "Yield Liquidity Recalled",
        detail: amount
          ? `Recalled ${amount} USDC${account ? ` to ${account}` : ""} from USYC vault.`
          : "Liquidity recalled from USYC yield vault.",
        timestamp: now,
        tone: "auto",
      };
    case "agent:started":
      return {
        id,
        type: eventType,
        title: "Agent Run Started",
        detail: agentName
          ? `${agentName} started execution.`
          : "Autonomous agent started a task.",
        timestamp: now,
        tone: "info",
      };
    case "agent:completed":
      return {
        id,
        type: eventType,
        title: "Agent Run Completed",
        detail: agentName
          ? `${agentName} completed its run.`
          : "Autonomous agent completed execution.",
        timestamp: now,
        tone: "auto",
      };
    case "agent:error":
      return {
        id,
        type: eventType,
        title: "Agent Error",
        detail: p?.error || p?.message || data?.error || data?.message || "An autonomous agent encountered an error.",
        timestamp: now,
        tone: "danger",
      };
    default:
      return null;
  }
}

export function startSseBridge(opts: {
  queryClient: QueryClient;
  token: string | null;
  companyId?: string | null;
  onStatus?: (status: SseStatus) => void;
  onNotification?: (n: SseNotification) => void;
  onEvent?: (event: { type: string; data: any }) => void;
}): () => void {
  const { queryClient, token, companyId, onStatus, onNotification, onEvent } = opts;

  if (!token) {
    onStatus?.("disconnected");
    return () => {};
  }

  let closed = false;
  let eventSource: EventSource | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let backoffMs = MIN_BACKOFF_MS;

  const handleIncoming = (eventType: string, rawData: string) => {
    let parsed: any = rawData;
    try {
      parsed = JSON.parse(rawData);
    } catch {
      // Keep raw string if not JSON
    }

    const effectiveType =
      eventType === "message" && parsed && typeof parsed === "object" && typeof parsed.type === "string"
        ? parsed.type
        : eventType;

    const keys = getInvalidationKeys(effectiveType);
    for (const queryKey of keys) {
      queryClient.invalidateQueries({ queryKey });
    }

    onEvent?.({ type: effectiveType, data: parsed });

    const notification = buildNotification(effectiveType, parsed);
    if (notification) {
      onNotification?.(notification);
    }
  };

  const connect = () => {
    if (closed) return;

    onStatus?.("connecting");
    const url = `/api/events?token=${encodeURIComponent(token)}${
      companyId ? `&companyId=${encodeURIComponent(companyId)}` : ""
    }`;

    const es = new EventSource(url);
    eventSource = es;

    es.onopen = () => {
      if (closed) return;
      backoffMs = MIN_BACKOFF_MS;
      onStatus?.("connected");
    };

    es.onmessage = (e: MessageEvent) => {
      if (closed) return;
      handleIncoming("message", e.data);
    };

    for (const evType of SSE_EVENTS) {
      es.addEventListener(evType, (e: Event) => {
        if (closed) return;
        const msgEvent = e as MessageEvent;
        handleIncoming(evType, msgEvent.data);
      });
    }

    es.onerror = () => {
      if (closed) return;
      onStatus?.("error");
      es.close();
      eventSource = null;

      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
      }

      const delay = backoffMs;
      backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, delay);
    };
  };

  connect();

  return () => {
    closed = true;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    onStatus?.("disconnected");
  };
}

export function useSseBridge(opts?: {
  token: string | null;
  companyId?: string | null;
  onNotification?: (n: SseNotification) => void;
  onEvent?: (event: { type: string; data: any }) => void;
}): { status: SseStatus; lastEventAt: string | null } {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<SseStatus>("disconnected");
  const [lastEventAt, setLastEventAt] = useState<string | null>(null);

  const onNotificationRef = useRef(opts?.onNotification);
  const onEventRef = useRef(opts?.onEvent);

  useEffect(() => {
    onNotificationRef.current = opts?.onNotification;
  }, [opts?.onNotification]);

  useEffect(() => {
    onEventRef.current = opts?.onEvent;
  }, [opts?.onEvent]);

  const token = opts?.token ?? null;
  const companyId = opts?.companyId ?? null;

  useEffect(() => {
    if (!token) {
      setStatus("disconnected");
      return;
    }

    const stop = startSseBridge({
      queryClient,
      token,
      companyId,
      onStatus: setStatus,
      onNotification: (n) => {
        onNotificationRef.current?.(n);
      },
      onEvent: (ev) => {
        setLastEventAt(new Date().toISOString());
        onEventRef.current?.(ev);
      },
    });

    return () => {
      stop();
    };
  }, [queryClient, token, companyId]);

  return { status, lastEventAt };
}
