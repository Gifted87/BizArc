import type { DomainRouter, RouteContext } from "./types.js";
import {
  getRuntimeConfig,
  isSimulationAllowedForTenant,
  LlmSimulationForbiddenError,
  updateRuntimeConfig,
} from "../../llm/llmEngine.js";
import { assertSafeExternalUrl, SsrfBlockedError } from "../../security/ssrfGuard.js";

const BLOCKED_ROLES = new Set(["VIEWER", "AUDITOR", "AUDITOR_VIEWER", ""]);
const ALLOWED_MUTATION_ROLES = new Set([
  "OWNER",
  "CFO",
  "ADMIN",
  "MASTER_ADMIN",
]);
const VALID_MODES = new Set(["live", "simulated", "simulation"]);

async function safeParseBody<T extends Record<string, any>>(
  ctx: RouteContext
): Promise<T | null> {
  try {
    const parsed = await ctx.parseBody<T>();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      ctx.sendJson(400, {
        success: false,
        error: "BAD_REQUEST",
        message: "Request body must be a valid JSON object.",
      });
      return null;
    }
    return parsed;
  } catch (err: any) {
    ctx.sendJson(400, {
      success: false,
      error: "BAD_REQUEST",
      message: err?.message || "Malformed JSON request body.",
    });
    return null;
  }
}

export const swarmLlmRoutes: DomainRouter = async (ctx: RouteContext): Promise<boolean> => {
  const { pathname, method, auth, tenantId, sendJson } = ctx;

  if (pathname !== "/api/swarm/llm-config") {
    return false;
  }

  if (method === "GET") {
    const config = getRuntimeConfig(tenantId);
    sendJson(200, {
      success: true,
      live: config.mode === "live",
      simulated: config.mode !== "live",
      simulationAllowed: config.simulationAllowed,
      configured: config.configured,
      config,
    });
    return true;
  }

  if (method === "PUT") {
    const normalizedRole = (auth.role || "").trim().toUpperCase();
    if (BLOCKED_ROLES.has(normalizedRole) || !ALLOWED_MUTATION_ROLES.has(normalizedRole)) {
      sendJson(403, {
        success: false,
        error: "FORBIDDEN",
        message: "Insufficient role permissions to update swarm LLM configuration.",
      });
      return true;
    }

    const body = await safeParseBody<{
      mode?: unknown;
      provider?: unknown;
      model?: unknown;
      baseUrl?: unknown;
      apiKey?: unknown;
    }>(ctx);
    if (!body) {
      return true;
    }

    let normalizedMode: "live" | "simulated" | "simulation" | undefined;
    if (body.mode !== undefined) {
      if (typeof body.mode !== "string") {
        sendJson(400, {
          success: false,
          error: "INVALID_PARAM",
          message: "mode must be 'live' or 'simulated'.",
        });
        return true;
      }
      const cleaned = String(body.mode).trim().toLowerCase();
      if (!VALID_MODES.has(cleaned)) {
        sendJson(400, {
          success: false,
          error: "INVALID_PARAM",
          message: "mode must be 'live' or 'simulated'.",
        });
        return true;
      }
      normalizedMode = cleaned as "live" | "simulated" | "simulation";
    }

    if (body.provider !== undefined && typeof body.provider !== "string") {
      sendJson(400, { success: false, error: "INVALID_PARAM", message: "provider must be a string." });
      return true;
    }

    if (body.model !== undefined && typeof body.model !== "string") {
      sendJson(400, { success: false, error: "INVALID_PARAM", message: "model must be a string." });
      return true;
    }

    if (body.baseUrl !== undefined && typeof body.baseUrl !== "string") {
      sendJson(400, { success: false, error: "INVALID_PARAM", message: "baseUrl must be a string." });
      return true;
    }

    if (body.apiKey !== undefined && typeof body.apiKey !== "string") {
      sendJson(400, { success: false, error: "INVALID_PARAM", message: "apiKey must be a string." });
      return true;
    }

    if (typeof body.baseUrl === "string" && body.baseUrl.trim().length > 0) {
      try {
        await assertSafeExternalUrl(body.baseUrl.trim());
      } catch (err: any) {
        if (err instanceof SsrfBlockedError) {
          sendJson(400, {
            success: false,
            error: "INVALID_URL",
            message: err.message,
          });
          return true;
        }
        sendJson(400, {
          success: false,
          error: "INVALID_URL",
          message: err?.message || "Invalid baseUrl.",
        });
        return true;
      }
    }

    const wantsSimulation =
      normalizedMode === "simulated" ||
      normalizedMode === "simulation" ||
      (typeof body.provider === "string" && body.provider.trim().toLowerCase() === "simulation");

    if (wantsSimulation && !isSimulationAllowedForTenant(tenantId)) {
      sendJson(403, {
        success: false,
        error: "LLM_SIMULATION_FORBIDDEN",
        message:
          "Simulated LLM mode is restricted strictly to the seeded demo organization. Real organizations must run live LLM inference.",
      });
      return true;
    }

    let config;
    try {
      config = updateRuntimeConfig(
        {
          mode: normalizedMode,
          provider: body.provider as string | undefined,
          model: body.model as string | undefined,
          baseUrl: body.baseUrl as string | undefined,
          apiKey: body.apiKey as string | undefined,
        },
        tenantId
      );
    } catch (err: any) {
      if (err instanceof LlmSimulationForbiddenError || err?.code === "LLM_SIMULATION_FORBIDDEN") {
        sendJson(403, {
          success: false,
          error: "LLM_SIMULATION_FORBIDDEN",
          message: err.message,
        });
        return true;
      }
      sendJson(400, {
        success: false,
        error: "BAD_REQUEST",
        message: err?.message || "Invalid LLM configuration.",
      });
      return true;
    }

    sendJson(200, {
      success: true,
      live: config.mode === "live",
      simulated: config.mode !== "live",
      simulationAllowed: config.simulationAllowed,
      configured: config.configured,
      config,
    });
    return true;
  }

  return false;
};
