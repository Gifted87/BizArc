import type { DomainRouter, RouteContext } from "./types.js";
import { swarmLlmRoutes } from "./swarmLlmRoutes.js";
import { treasuryRouter } from "./treasuryRoutes.js";
import { onboardingRouter } from "./onboardingRoutes.js";
import { payablesRouter } from "./payablesRoutes.js";
import { governanceRoutes } from "./governanceRoutes.js";
import { contractsRoutes } from "./contractsRoutes.js";
import { auditRoutes } from "./auditRoutes.js";
import { railsRoutes } from "./railsRoutes.js";
import { integrationsRoutes } from "./integrationsRoutes.js";
import { swarmRoutes } from "./swarmRoutes.js";
import { opsRoutes } from "./opsRoutes.js";
import { authProfileRoutes } from "./authProfileRoutes.js";

export type { DomainRouter, DomainRouterRegistration, ResolveTenantIdFn, RouteContext } from "./types.js";

/**
 * Registry of modular domain routers (Phases 1-6).
 * Routers are evaluated in registration order for authenticated /api/* requests.
 */
export const domainRouters: DomainRouter[] = [
  authProfileRoutes,
  swarmLlmRoutes,
  swarmRoutes,
  opsRoutes,
  treasuryRouter,
  onboardingRouter,
  payablesRouter,
  governanceRoutes,
  contractsRoutes,
  auditRoutes,
  railsRoutes,
  integrationsRoutes,
];

/**
 * Registers a modular domain router if it has not already been registered.
 */
export function registerDomainRouter(router: DomainRouter): void {
  if (!domainRouters.includes(router)) {
    domainRouters.push(router);
  }
}

/**
 * Dispatches an authenticated request through all registered domain routers.
 * Returns true on the first router that handles the request, or false if none matched.
 */
export async function dispatchDomainRoutes(ctx: RouteContext): Promise<boolean> {
  for (const router of domainRouters) {
    const handled = await router(ctx);
    if (handled) {
      return true;
    }
  }
  return false;
}
