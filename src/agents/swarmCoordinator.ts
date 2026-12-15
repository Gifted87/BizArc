import { ContinuousContextManager } from "../context/continuousContextManager.js";
import { ILlmEngine, createLlmEngine, getLlmRuntimeConfig } from "../llm/llmEngine.js";
import { VectorMemoryService } from "../memory/vectorMemoryService.js";
import { DynamicRecordsService } from "../records/dynamicRecordsService.js";
import { ToolRegistry } from "../tools/toolRegistry.js";
import {
  AgentEventCallback,
  AgentStreamEvent,
  AgentStreamEventType,
  BaseLlmAgent,
} from "./core/BaseLlmAgent.js";
import { DisbursalRouterLlmAgent } from "./disbursalRouterLlmAgent.js";
import { LedgerWitnessLlmAgent } from "./ledgerWitnessLlmAgent.js";
import { LiabilityRadarLlmAgent } from "./liabilityRadarLlmAgent.js";
import { OnboardingLlmAgent } from "./onboardingLlmAgent.js";
import { PolicyComplianceLlmAgent } from "./policyComplianceLlmAgent.js";
import { TreasurySentinelLlmAgent } from "./treasurySentinelLlmAgent.js";

export type { AgentEventCallback, AgentStreamEvent, AgentStreamEventType };

export class SwarmCoordinator {
  public readonly sessionId: string;
  public readonly llmEngine: ILlmEngine;
  public readonly vectorMemory: VectorMemoryService;
  public readonly contextManager: ContinuousContextManager;
  public readonly dynamicRecords: DynamicRecordsService;
  public readonly toolRegistry: ToolRegistry;

  // Swarm Agents
  public readonly onboardingAgent: OnboardingLlmAgent;
  public readonly sentinelAgent: TreasurySentinelLlmAgent;
  public readonly radarAgent: LiabilityRadarLlmAgent;
  public readonly routerAgent: DisbursalRouterLlmAgent;
  public readonly complianceAgent: PolicyComplianceLlmAgent;
  public readonly witnessAgent: LedgerWitnessLlmAgent;
  private onEvent?: AgentEventCallback;

  constructor(params?: {
    sessionId?: string;
    llmEngine?: ILlmEngine;
    compactionThreshold?: number;
    onEvent?: AgentEventCallback;
  }) {
    this.sessionId = params?.sessionId || `bizarc_swarm_${Date.now()}`;
    this.llmEngine = params?.llmEngine || createLlmEngine();
    this.vectorMemory = new VectorMemoryService(this.llmEngine);
    this.contextManager = new ContinuousContextManager(
      this.llmEngine,
      this.vectorMemory,
      params?.compactionThreshold || 8
    );
    this.dynamicRecords = new DynamicRecordsService();
    this.toolRegistry = new ToolRegistry(this.vectorMemory, this.dynamicRecords);
    this.onEvent = params?.onEvent;

    const agentDeps = {
      llmEngine: this.llmEngine,
      contextManager: this.contextManager,
      vectorMemory: this.vectorMemory,
      dynamicRecords: this.dynamicRecords,
      toolRegistry: this.toolRegistry,
      onEvent: this.onEvent,
    };

    this.onboardingAgent = new OnboardingLlmAgent(agentDeps);
    this.sentinelAgent = new TreasurySentinelLlmAgent(agentDeps);
    this.radarAgent = new LiabilityRadarLlmAgent(agentDeps);
    this.routerAgent = new DisbursalRouterLlmAgent(agentDeps);
    this.complianceAgent = new PolicyComplianceLlmAgent(agentDeps);
    this.witnessAgent = new LedgerWitnessLlmAgent(agentDeps);

    // Wire shared compliance agent into tool registry to eliminate circular disconnected instantiation
    this.toolRegistry.setComplianceAgent(this.complianceAgent);
  }

  /**
   * Registers or replaces the live event streaming callback and propagates it to all managed agents (#100-#105).
   */
  public setEventCallback(cb?: AgentEventCallback): void {
    this.onEvent = cb;
    for (const agent of this.getAllAgents()) {
      agent.setEventCallback(cb);
    }
  }

  public getAllAgents(): BaseLlmAgent[] {
    return [
      this.onboardingAgent,
      this.sentinelAgent,
      this.radarAgent,
      this.routerAgent,
      this.complianceAgent,
      this.witnessAgent,
    ];
  }

  /**
   * Resolves a managed agent (#100-#105) by numeric id ("100", "#100"), name, or alias.
   */
  public resolveAgent(agentIdOrKey: string): BaseLlmAgent | undefined {
    const normalized = String(agentIdOrKey || "")
      .trim()
      .toLowerCase()
      .replace(/^#/, "")
      .replace(/^agent[_-]?/, "");

    switch (normalized) {
      case "100":
      case "onboarding":
      case "onboardingagent":
      case "onboardingllmagent":
        return this.onboardingAgent;
      case "101":
      case "sentinel":
      case "treasurysentinel":
      case "treasurysentinelagent":
      case "treasurysentinelllmagent":
      case "yield":
        return this.sentinelAgent;
      case "102":
      case "radar":
      case "liabilityradar":
      case "liabilityradaragent":
      case "liabilityradarllmagent":
      case "invoice":
      case "ap":
        return this.radarAgent;
      case "103":
      case "router":
      case "disbursalrouter":
      case "disbursalrouteragent":
      case "disbursalrouterllmagent":
      case "disbursal":
      case "payment":
        return this.routerAgent;
      case "104":
      case "compliance":
      case "policycompliance":
      case "policycomplianceagent":
      case "policycompliancellmagent":
      case "policy":
      case "sprs":
        return this.complianceAgent;
      case "105":
      case "witness":
      case "ledgerwitness":
      case "ledgerwitnessagent":
      case "ledgerwitnessllmagent":
      case "ledger":
      case "gl":
      case "audit":
        return this.witnessAgent;
      default:
        return this.getAllAgents().find(
          (a) =>
            String(a.agentId) === normalized ||
            a.agentName.toLowerCase() === normalized
        );
    }
  }

  /**
   * Routes operator chat through the best-suited specialist agent in the swarm and returns a structured reply.
   */
  public async chat(
    sessionId: string,
    message: string,
    metadata?: { companyId?: string; operatorId?: string; role?: string }
  ): Promise<{
    reply: string;
    agentId: string;
    agentName: string;
    toolCalls?: any[];
    mode: string;
  }> {
    const targetAgent = this.selectAgentForMessage(message);
    const effectiveSessionId = sessionId || this.sessionId;
    const execResult = await targetAgent.executeTask(
      effectiveSessionId,
      message,
      metadata || {}
    );

    return {
      reply: execResult.finalResponse,
      agentId: String(execResult.agentId),
      agentName: execResult.agentName,
      toolCalls: execResult.toolCallsExecuted,
      mode: getLlmRuntimeConfig().mode,
    };
  }

  /**
   * Triggers a specific specialist agent (#100-#105) directly and streams live events via `onEvent`.
   */
  public async executeAgentTask(
    agentId: string,
    sessionId: string,
    task: string,
    metadata?: { companyId?: string; operatorId?: string; role?: string }
  ): Promise<{
    result: string;
    agentId: string;
    agentName: string;
    toolCalls?: any[];
    mode: string;
  }> {
    const targetAgent = this.resolveAgent(agentId);
    if (!targetAgent) {
      throw new Error(
        `Unknown agent '${agentId}'. Valid agents: #100 (OnboardingAgent), #101 (TreasurySentinelAgent), #102 (LiabilityRadarAgent), #103 (DisbursalRouterAgent), #104 (PolicyComplianceAgent), #105 (LedgerWitnessAgent).`
      );
    }

    const effectiveSessionId = sessionId || this.sessionId;
    const execResult = await targetAgent.executeTask(
      effectiveSessionId,
      task,
      metadata || {}
    );

    return {
      result: execResult.finalResponse,
      agentId: String(execResult.agentId),
      agentName: execResult.agentName,
      toolCalls: execResult.toolCallsExecuted,
      mode: getLlmRuntimeConfig().mode,
    };
  }

  private selectAgentForMessage(message: string): BaseLlmAgent {
    const lower = (message || "").toLowerCase();

    // Explicit agent ID mention (e.g. #100 .. #105)
    const explicitMatch = lower.match(/#(10[0-5])\b/);
    if (explicitMatch) {
      const explicitAgent = this.resolveAgent(explicitMatch[1]);
      if (explicitAgent) return explicitAgent;
    }

    if (
      lower.includes("onboard") ||
      lower.includes("provision") ||
      lower.includes("guardrail") ||
      lower.includes("genesis")
    ) {
      return this.onboardingAgent;
    }

    if (
      lower.includes("invoice") ||
      lower.includes("three-way") ||
      lower.includes("3-way") ||
      lower.includes("vendor") ||
      lower.includes("liability") ||
      lower.includes("bill")
    ) {
      return this.radarAgent;
    }

    if (
      lower.includes("disburse") ||
      lower.includes("waterfall") ||
      lower.includes("fiat") ||
      lower.includes("settle") ||
      lower.includes("payout") ||
      lower.includes("pay ")
    ) {
      return this.routerAgent;
    }

    if (
      lower.includes("compliance") ||
      lower.includes("policy") ||
      lower.includes("sprs") ||
      lower.includes("permit") ||
      lower.includes("intent") ||
      lower.includes("tier a") ||
      lower.includes("tier b")
    ) {
      return this.complianceAgent;
    }

    if (
      lower.includes("ledger") ||
      lower.includes("journal") ||
      lower.includes("witness") ||
      lower.includes("voucher") ||
      lower.includes("audit") ||
      lower.includes("general ledger")
    ) {
      return this.witnessAgent;
    }

    // Default coordinator/sentinel for treasury status, liquidity, sweeps, yield, and general queries
    return this.sentinelAgent;
  }


  /**
   * Initializes the swarm: seeds enterprise vector memory, verified vendors, and initial accounts.
   */
  public async initializeEnterpriseSwarm(companyId?: string): Promise<void> {
    const normalizedCompanyId =
      typeof companyId === "string" && companyId.trim() ? companyId.trim() : undefined;
    await this.vectorMemory.seedEnterpriseTruth(normalizedCompanyId);

    await this.contextManager.recordEvent({
      sessionId: this.sessionId,
      agentId: 100,
      agentName: "OnboardingAgent",
      eventType: "STATE_MUTATION",
      role: "system",
      content: "Swarm initialized with Enterprise Truth (Corporate Bylaws, MSAs, and ERP POs in pgvector).",
      metadata: {
        initializedAt: new Date().toISOString(),
        ...(normalizedCompanyId ? { companyId: normalizedCompanyId } : {}),
      },
    });
  }
}
