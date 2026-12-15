import { ContinuousContextManager } from "../../context/continuousContextManager.js";
import { ILlmEngine, createLlmEngine } from "../../llm/llmEngine.js";
import { LlmMessage, LlmToolCall, LlmToolDefinition } from "../../llm/types.js";
import { VectorMemoryService } from "../../memory/vectorMemoryService.js";
import { DynamicRecordsService } from "../../records/dynamicRecordsService.js";
import { ToolExecutionResult, ToolRegistry } from "../../tools/toolRegistry.js";

export type AgentStreamEventType =
  | "agent:thinking"
  | "agent:tool_call"
  | "agent:tool_result"
  | "agent:response"
  | "agent:error";

export interface AgentStreamEvent {
  type: AgentStreamEventType;
  agentId: string;
  agentName?: string;
  sessionId: string;
  companyId?: string;
  timestamp: string;
  payload: Record<string, any>;
}

export type AgentEventCallback = (event: AgentStreamEvent) => void;

export interface AgentExecutionResult {
  agentId: number;
  agentName: string;
  success: boolean;
  finalResponse: string;
  reasonBearingIntent: string;
  toolCallsExecuted: Array<{
    name: string;
    args: Record<string, any>;
    result: ToolExecutionResult;
  }>;
  sessionId: string;
}

export abstract class BaseLlmAgent {
  public readonly agentId: number;
  public readonly agentName: string;
  public readonly systemInstruction: string;
  protected allowedTools: string[];
  protected llmEngine: ILlmEngine;
  protected contextManager: ContinuousContextManager;
  protected vectorMemory: VectorMemoryService;
  protected dynamicRecords: DynamicRecordsService;
  protected toolRegistry: ToolRegistry;
  protected maxIterations: number;
  protected onEvent?: AgentEventCallback;

  constructor(params: {
    agentId: number;
    agentName: string;
    systemInstruction: string;
    allowedTools: string[];
    llmEngine?: ILlmEngine;
    contextManager?: ContinuousContextManager;
    vectorMemory?: VectorMemoryService;
    dynamicRecords?: DynamicRecordsService;
    toolRegistry?: ToolRegistry;
    maxIterations?: number;
    onEvent?: AgentEventCallback;
  }) {
    this.agentId = params.agentId;
    this.agentName = params.agentName;
    this.systemInstruction = params.systemInstruction;
    this.allowedTools = params.allowedTools;
    this.llmEngine = params.llmEngine || createLlmEngine();
    this.vectorMemory = params.vectorMemory || new VectorMemoryService(this.llmEngine);
    this.contextManager = params.contextManager || new ContinuousContextManager(this.llmEngine, this.vectorMemory);
    this.dynamicRecords = params.dynamicRecords || new DynamicRecordsService();
    this.toolRegistry = params.toolRegistry || new ToolRegistry(this.vectorMemory, this.dynamicRecords);
    this.maxIterations = params.maxIterations || 6;
    this.onEvent = params.onEvent;
  }

  public setEventCallback(callback?: AgentEventCallback): void {
    this.onEvent = callback;
  }

  protected emitStreamEvent(
    type: AgentStreamEventType,
    sessionId: string,
    payload: Record<string, any>,
    companyId?: string
  ): void {
    if (!this.onEvent) return;
    try {
      this.onEvent({
        type,
        agentId: String(this.agentId),
        agentName: this.agentName,
        sessionId,
        companyId,
        timestamp: new Date().toISOString(),
        payload,
      });
    } catch (err: any) {
      console.warn(`[BaseLlmAgent] Event callback error on ${type}:`, err?.message || err);
    }
  }

  /**
   * Executes an autonomous cognitive ReAct deliberation loop.
   */
  public async executeTask(
    sessionId: string,
    taskDescription: string,
    initialMetadata: Record<string, any> = {}
  ): Promise<AgentExecutionResult> {
    const companyId =
      typeof initialMetadata?.companyId === "string" && initialMetadata.companyId.trim()
        ? initialMetadata.companyId.trim()
        : typeof initialMetadata?.company_id === "string" && initialMetadata.company_id.trim()
        ? initialMetadata.company_id.trim()
        : undefined;

    // 1. Record task initiation in continuous shared blackboard
    await this.contextManager.recordEvent({
      sessionId,
      agentId: this.agentId,
      agentName: this.agentName,
      eventType: "TASK_INITIATED",
      role: "user",
      content: taskDescription,
      metadata: initialMetadata,
    });

    const enrichedTask = initialMetadata
      ? `${taskDescription}\nContext Payload: ${JSON.stringify(initialMetadata)}`
      : taskDescription;

    // 2. Assemble multi-tier context (Hot blackboard + Compacted anchors + Vector retrieval)
    const assembledContext = await this.contextManager.assembleAgentContext(
      sessionId,
      this.agentId,
      this.agentName,
      this.systemInstruction,
      enrichedTask,
      companyId
    );

    const messages: LlmMessage[] = [...assembledContext.messages];
    const toolDefs: LlmToolDefinition[] = this.toolRegistry.getToolDefinitions(this.allowedTools);

    const executedTools: Array<{
      name: string;
      args: Record<string, any>;
      result: ToolExecutionResult;
    }> = [];

    let iteration = 0;
    let finalResponse = "";
    let reasonBearingIntent = "";

    try {
      while (iteration < this.maxIterations) {
        iteration++;

        this.emitStreamEvent(
          "agent:thinking",
          sessionId,
          {
            iteration,
            task: taskDescription,
            status: "deliberating",
          },
          companyId
        );

        // Dispatch to Model-Agnostic LLM Engine
        const response = await this.llmEngine.chatCompletion(messages, toolDefs);

        if (response.content) {
          reasonBearingIntent += (reasonBearingIntent ? "\n" : "") + response.content;
        }

        // Check for tool calls
        if (response.tool_calls && response.tool_calls.length > 0) {
          if (response.content) {
            this.emitStreamEvent(
              "agent:thinking",
              sessionId,
              {
                iteration,
                thought: response.content,
                plannedTools: response.tool_calls.map((t) => t.function.name),
              },
              companyId
            );
          }

          // Record assistant's reasoning and tool dispatch in messages and continuous context
          messages.push({
            role: "assistant",
            content: response.content || "Calling tools for task execution.",
            tool_calls: response.tool_calls,
          });

          await this.contextManager.recordEvent({
            sessionId,
            agentId: this.agentId,
            agentName: this.agentName,
            eventType: "TOOL_CALLED",
            role: "assistant",
            content: response.content || `Invoking ${response.tool_calls.map((t) => t.function.name).join(", ")}`,
            toolCalls: response.tool_calls,
            metadata: companyId ? { companyId } : undefined,
          });

          // Execute each tool call
          for (const toolCall of response.tool_calls) {
            const toolName = toolCall.function.name;
            let toolArgs: Record<string, any> = {};
            try {
              toolArgs = JSON.parse(toolCall.function.arguments);
            } catch (e) {
              toolArgs = {};
            }

            this.emitStreamEvent(
              "agent:tool_call",
              sessionId,
              {
                iteration,
                toolCallId: toolCall.id,
                toolName,
                args: toolArgs,
              },
              companyId
            );

            const toolResult = await this.toolRegistry.executeTool(toolName, toolArgs, companyId);
            executedTools.push({ name: toolName, args: toolArgs, result: toolResult });

            this.emitStreamEvent(
              "agent:tool_result",
              sessionId,
              {
                iteration,
                toolCallId: toolCall.id,
                toolName,
                success: toolResult.success,
                data: toolResult.data,
                error: toolResult.error,
              },
              companyId
            );

            // Publish tool result to blackboard
            await this.contextManager.recordEvent({
              sessionId,
              agentId: this.agentId,
              agentName: this.agentName,
              eventType: "TOOL_RESULT",
              role: "tool",
              content: JSON.stringify(toolResult),
              toolCallId: toolCall.id,
              metadata: {
                toolName,
                success: toolResult.success,
                ...(companyId ? { companyId } : {}),
              },
            });

            // Append tool result into LLM conversation history
            messages.push({
              role: "tool",
              tool_call_id: toolCall.id,
              name: toolName,
              content: JSON.stringify(toolResult),
            });
          }

          // Loop continues so LLM can synthesize after seeing tool outputs
        } else {
          // Stop iteration - LLM reached final decision
          finalResponse = response.content || "Task completed successfully.";
          await this.contextManager.recordEvent({
            sessionId,
            agentId: this.agentId,
            agentName: this.agentName,
            eventType: "AGENT_REASONING",
            role: "assistant",
            content: finalResponse,
            metadata: {
              iteration,
              totalToolsExecuted: executedTools.length,
              ...(companyId ? { companyId } : {}),
            },
          });
          break;
        }
      }

      if (!finalResponse && iteration >= this.maxIterations) {
        finalResponse = "Reached maximum deliberation iterations. Task executed within safety bounds.";
      }

      const overallSuccess = executedTools.every((t) => t.result.success);

      this.emitStreamEvent(
        "agent:response",
        sessionId,
        {
          iteration,
          finalResponse,
          success: overallSuccess,
          totalToolsExecuted: executedTools.length,
        },
        companyId
      );

      return {
        agentId: this.agentId,
        agentName: this.agentName,
        success: overallSuccess,
        finalResponse,
        reasonBearingIntent,
        toolCallsExecuted: executedTools,
        sessionId,
      };
    } catch (err: any) {
      this.emitStreamEvent(
        "agent:error",
        sessionId,
        {
          iteration,
          error: err?.message || String(err),
        },
        companyId
      );
      throw err;
    }
  }
}
