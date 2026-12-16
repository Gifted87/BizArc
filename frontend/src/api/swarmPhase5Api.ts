/**
 * BizArc Phase 5 AI Swarm, Context, Knowledge Base & Orchestration API Client
 * Typed wrappers for Swarm Agents, LLM Config, Copilot Chat/Execute,
 * Continuous Context & Compaction, Vector Memory / Knowledge Base,
 * and State Machine Orchestration endpoints.
 */

import { apiRequest, type ApiResponse } from "./httpClient";

/* ─────────────────────────── 1. Agents & LLM Config ─────────────────────────── */

export interface SwarmAgentDto {
  id: string;
  numericId: number;
  name: string;
  persona: string;
  role: string;
  canSign: boolean;
  canWriteLedger: boolean;
  allowedTools: string[];
  status: string;
  lastRunAt: string | null;
  lastAction?: string | null;
  actions24h?: number;
  description: string;
}

export interface SwarmAgentsListResponse {
  agents: SwarmAgentDto[];
}

export type LlmMode = "live" | "simulation";

export interface LlmConfigDto {
  mode: LlmMode;
  provider: string;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  maskedApiKey?: string;
  simulationAllowed?: boolean;
  configured?: boolean;
}

export interface LlmConfigResponse {
  live: boolean;
  simulated: boolean;
  simulationAllowed?: boolean;
  configured?: boolean;
  config: LlmConfigDto;
}

export interface UpdateLlmConfigRequest {
  mode?: LlmMode | "simulated";
  provider?: string;
  model?: string;
  baseUrl?: string;
  apiKey?: string;
}

export interface LlmTestResponse {
  ok: boolean;
  errorCode?: string;
  mode: string;
  provider: string;
  model: string;
  latencyMs: number;
  message: string;
}

export interface SystemHealthResponse {
  status: string;
  uptime?: number;
  uptimeSeconds?: number;
  circuitBreaker?: {
    tripped: boolean;
    status?: string;
    reason?: string;
  };
  dependencies?: Record<string, string>;
  checks?: Array<{ name: string; ok: boolean; latencyMs?: number }>;
  timestamp?: string;
}

/* ─────────────────────────── 2. Swarm Chat & Execution ─────────────────────────── */

export interface SwarmTraceStepDto {
  stepIndex?: number;
  type?: string;
  agentId?: string | number;
  agentName?: string;
  toolName?: string;
  toolArgs?: any;
  toolResult?: any;
  content?: string;
  thought?: string;
  status?: string;
  durationMs?: number;
  timestamp?: string;
  [key: string]: any;
}

export interface SwarmChatRequest {
  message: string;
  sessionId?: string;
  agentId?: string;
}

export interface SwarmChatResponse {
  sessionId: string;
  reply: string;
  agentId: string;
  agentName: string;
  trace: SwarmTraceStepDto[];
  toolCalls?: any[];
  mode: string;
}

export interface ExecuteAgentTaskRequest {
  task: string;
  sessionId?: string;
  parameters?: Record<string, any>;
}

export interface ExecuteAgentTaskResponse {
  sessionId: string;
  agentId: string;
  agentName: string;
  result: string;
  reply: string;
  trace: SwarmTraceStepDto[];
  toolCalls?: any[];
  mode: string;
}

/* ─────────────────────────── 3. Context & Compaction ─────────────────────────── */

export interface ContextSessionDto {
  sessionId: string;
  title?: string;
  startedAt: string;
  lastEventAt: string | null;
  eventCount: number;
  uncompactedCount: number;
  episodeCount: number;
  lastCompactedAt: string | null;
  tokenEstimate: number;
  status: string;
}

export interface ContextSessionsResponse {
  sessions: ContextSessionDto[];
}

export interface ContextEventDto {
  id: string;
  sessionId: string;
  eventSeq: number;
  agentId: number;
  agentName: string;
  eventType: string;
  role: string;
  content: string;
  toolCalls?: any;
  toolCallId?: string | null;
  metadata: Record<string, any>;
  isCompacted: boolean;
  createdAt: string;
}

export interface ContextEventsResponse {
  sessionId: string;
  events: ContextEventDto[];
}

export interface CompactionAnchorsDto {
  liquidCashUsdc: string;
  investedYieldUsdc: string;
  availableBalanceUsdc: string;
  safeToInvestUsdc: string;
  invariantCheckPassed: boolean;
  [key: string]: any;
}

export interface CompactionEpisodeDto {
  id: string;
  sessionId: string;
  episodeIndex: number;
  startSeq: number;
  endSeq: number;
  narrativeSummary: string;
  deterministicAnchors: CompactionAnchorsDto;
  createdAt: string;
}

export interface ContextEpisodesResponse {
  sessionId: string;
  episodes: CompactionEpisodeDto[];
}

export interface ContextCompactResponse {
  sessionId: string;
  compacted: boolean;
  episode: CompactionEpisodeDto | null;
  session: ContextSessionDto;
}

/* ─────────────────────────── 4. Knowledge Base / Memory ─────────────────────────── */

export type MemoryDocType = "PO" | "RECEIPT" | "CONTRACT" | "POLICY" | "OTHER";

export interface MemoryDocumentChunkDto {
  id: string;
  chunkIndex: number;
  content: string;
}

export interface MemoryDocumentDto {
  id: string;
  documentId: string;
  title: string;
  docType: MemoryDocType;
  collection: string;
  chunkCount: number;
  createdAt: string;
  metadata: Record<string, any>;
  chunks?: MemoryDocumentChunkDto[];
}

export interface MemoryDocumentsResponse {
  documents: MemoryDocumentDto[];
}

export interface CreateMemoryDocumentRequest {
  title: string;
  docType: MemoryDocType;
  content: string;
  vendorId?: string;
  amountUsdc?: string;
  refCode?: string;
}

export interface CreateMemoryDocumentResponse {
  document: MemoryDocumentDto;
}

export interface DeleteMemoryDocumentResponse {
  deletedId: string;
  deletedChunks: number;
}

export interface MemorySearchRequest {
  query: string;
  limit?: number;
  docType?: MemoryDocType | string;
}

export interface MemorySearchHitDto {
  id: string;
  documentId: string;
  title: string;
  docType: string;
  collection: string;
  chunkIndex: number;
  content: string;
  similarityScore: number;
  metadata: Record<string, any>;
}

export interface MemorySearchResponse {
  query: string;
  results: MemorySearchHitDto[];
}

export interface MemorySeedResponse {
  seededCount: number;
  documents: MemoryDocumentDto[];
}

/* ─────────────────────────── 5. Orchestration & Workflows ─────────────────────────── */

export interface StateTransitionDefDto {
  from: string;
  to: string;
  trigger: string;
}

export interface StateMachineDefDto {
  name: string;
  label: string;
  description: string;
  states: string[];
  transitions: StateTransitionDefDto[];
}

export interface OrchestrationMachinesResponse {
  machines: StateMachineDefDto[];
}

export interface OrchestrationRunDto {
  runId: string;
  machineName: string;
  instanceId: string;
  currentState: string;
  status: string;
  trigger?: string;
  actorAgent?: string;
  sprsRequestId?: string | null;
  payload?: Record<string, any>;
  createdAt: string;
  updatedAt: string;
}

export interface StateTransitionDto {
  id?: string;
  runId?: string;
  fromState: string;
  toState: string;
  trigger: string;
  actorAgent?: string;
  reason?: string;
  metadata?: Record<string, any>;
  createdAt: string;
  [key: string]: any;
}

export interface OrchestrationRunsResponse {
  runs: OrchestrationRunDto[];
}

export interface OrchestrationRunDetailResponse {
  run: OrchestrationRunDto;
  transitions: StateTransitionDto[];
}

export interface ResumeOrchestrationRunRequest {
  decision?: "APPROVE" | "REJECT";
  adminSignature?: string;
  adminInstruction?: string;
  reason?: string;
}

export interface ResumeOrchestrationRunResponse {
  run: OrchestrationRunDto;
  transition: StateTransitionDto;
}

/* ─────────────────────────── Normalization Helper ─────────────────────────── */

function withNormalizedData<T>(res: ApiResponse<T>): ApiResponse<T> {
  if (res.success && res.data === undefined) {
    return {
      ...res,
      data: res as unknown as T,
    };
  }
  return res;
}

/* ─────────────────────────── API Functions ─────────────────────────── */

export async function getSystemHealth(): Promise<ApiResponse<SystemHealthResponse>> {
  const res = await apiRequest<SystemHealthResponse>("/api/health", {
    method: "GET",
  });
  return withNormalizedData(res);
}

export async function listSwarmAgents(): Promise<ApiResponse<SwarmAgentsListResponse>> {
  const res = await apiRequest<SwarmAgentsListResponse>("/api/swarm/agents", {
    method: "GET",
  });
  return withNormalizedData(res);
}

export async function getLlmConfig(): Promise<ApiResponse<LlmConfigResponse>> {
  const res = await apiRequest<LlmConfigResponse>("/api/swarm/llm-config", {
    method: "GET",
  });
  return withNormalizedData(res);
}

export async function updateLlmConfig(
  payload: UpdateLlmConfigRequest
): Promise<ApiResponse<LlmConfigResponse>> {
  const res = await apiRequest<LlmConfigResponse>("/api/swarm/llm-config", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
  return withNormalizedData(res);
}

export async function testLlmConfig(): Promise<ApiResponse<LlmTestResponse>> {
  const res = await apiRequest<LlmTestResponse>("/api/swarm/llm-config/test", {
    method: "POST",
    body: JSON.stringify({}),
  });
  return withNormalizedData(res);
}

export async function sendSwarmChat(
  payload: SwarmChatRequest
): Promise<ApiResponse<SwarmChatResponse>> {
  const res = await apiRequest<SwarmChatResponse>("/api/swarm/chat", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return withNormalizedData(res);
}

export async function executeAgentTask(
  agentId: string,
  payload: ExecuteAgentTaskRequest
): Promise<ApiResponse<ExecuteAgentTaskResponse>> {
  const res = await apiRequest<ExecuteAgentTaskResponse>(
    `/api/swarm/agents/${encodeURIComponent(agentId)}/execute`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
  return withNormalizedData(res);
}

export async function listContextSessions(): Promise<ApiResponse<ContextSessionsResponse>> {
  const res = await apiRequest<ContextSessionsResponse>("/api/context/sessions", {
    method: "GET",
  });
  return withNormalizedData(res);
}

export async function listContextEvents(
  sessionId: string,
  filters?: { agent?: string; type?: string }
): Promise<ApiResponse<ContextEventsResponse>> {
  const params = new URLSearchParams();
  if (filters?.agent) params.set("agent", filters.agent);
  if (filters?.type) params.set("type", filters.type);
  const qs = params.toString();
  const res = await apiRequest<ContextEventsResponse>(
    `/api/context/sessions/${encodeURIComponent(sessionId)}/events${qs ? `?${qs}` : ""}`,
    {
      method: "GET",
    }
  );
  return withNormalizedData(res);
}

export async function listContextEpisodes(
  sessionId: string
): Promise<ApiResponse<ContextEpisodesResponse>> {
  const res = await apiRequest<ContextEpisodesResponse>(
    `/api/context/sessions/${encodeURIComponent(sessionId)}/episodes`,
    {
      method: "GET",
    }
  );
  return withNormalizedData(res);
}

export async function compactContextSession(
  sessionId: string
): Promise<ApiResponse<ContextCompactResponse>> {
  const res = await apiRequest<ContextCompactResponse>(
    `/api/context/sessions/${encodeURIComponent(sessionId)}/compact`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
  return withNormalizedData(res);
}

export async function listMemoryDocuments(
  docType?: MemoryDocType | string
): Promise<ApiResponse<MemoryDocumentsResponse>> {
  const qs =
    docType && docType !== "ALL"
      ? `?docType=${encodeURIComponent(docType)}`
      : "";
  const res = await apiRequest<MemoryDocumentsResponse>(
    `/api/memory/documents${qs}`,
    {
      method: "GET",
    }
  );
  return withNormalizedData(res);
}

export async function createMemoryDocument(
  payload: CreateMemoryDocumentRequest
): Promise<ApiResponse<CreateMemoryDocumentResponse>> {
  const res = await apiRequest<CreateMemoryDocumentResponse>(
    "/api/memory/documents",
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
  return withNormalizedData(res);
}

export async function deleteMemoryDocument(
  documentId: string
): Promise<ApiResponse<DeleteMemoryDocumentResponse>> {
  const res = await apiRequest<DeleteMemoryDocumentResponse>(
    `/api/memory/documents/${encodeURIComponent(documentId)}`,
    {
      method: "DELETE",
    }
  );
  return withNormalizedData(res);
}

export async function searchMemoryDocuments(
  payload: MemorySearchRequest
): Promise<ApiResponse<MemorySearchResponse>> {
  const res = await apiRequest<MemorySearchResponse>("/api/memory/search", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return withNormalizedData(res);
}

export async function seedMemoryDocuments(): Promise<ApiResponse<MemorySeedResponse>> {
  const res = await apiRequest<MemorySeedResponse>("/api/memory/seed", {
    method: "POST",
    body: JSON.stringify({}),
  });
  return withNormalizedData(res);
}

export async function listOrchestrationMachines(): Promise<
  ApiResponse<OrchestrationMachinesResponse>
> {
  const res = await apiRequest<OrchestrationMachinesResponse>(
    "/api/orchestration/machines",
    {
      method: "GET",
    }
  );
  return withNormalizedData(res);
}

export async function listOrchestrationRuns(): Promise<
  ApiResponse<OrchestrationRunsResponse>
> {
  const res = await apiRequest<OrchestrationRunsResponse>(
    "/api/orchestration/runs",
    {
      method: "GET",
    }
  );
  return withNormalizedData(res);
}

export async function getOrchestrationRunDetail(
  runId: string
): Promise<ApiResponse<OrchestrationRunDetailResponse>> {
  const res = await apiRequest<OrchestrationRunDetailResponse>(
    `/api/orchestration/runs/${encodeURIComponent(runId)}`,
    {
      method: "GET",
    }
  );
  return withNormalizedData(res);
}

export async function resumeOrchestrationRun(
  runId: string,
  payload: ResumeOrchestrationRunRequest
): Promise<ApiResponse<ResumeOrchestrationRunResponse>> {
  const res = await apiRequest<ResumeOrchestrationRunResponse>(
    `/api/orchestration/runs/${encodeURIComponent(runId)}/resume`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
  return withNormalizedData(res);
}
