import type { IncomingMessage, ServerResponse } from "node:http";
import type { AuthContext, SystemHttpServer } from "../systemHttpServer.js";
import type { TreasuryDaemon } from "../../daemon/treasuryDaemon.js";
import type { SwarmCoordinator } from "../../agents/swarmCoordinator.js";
import type { TreasuryStateMachineOrchestrator } from "../../orchestration/treasuryStateMachineOrchestrator.js";
import type { AccountManagementService } from "../../services/accountManagementService.js";
import type { AccountFundingService } from "../../services/accountFundingService.js";

export type ResolveTenantIdFn = (requestedCompanyId?: string | null) => string;

export interface RouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  pathname: string;
  method: string;
  url: URL;
  auth: AuthContext;
  tenantId: string;
  server: SystemHttpServer;
  daemon?: TreasuryDaemon;
  swarm?: SwarmCoordinator;
  orchestrator?: TreasuryStateMachineOrchestrator;
  accountManagementService?: AccountManagementService;
  accountFundingService?: AccountFundingService;
  parseBody: <T = any>() => Promise<T>;
  sendJson: (statusCode: number, data: any) => void;
  resolveTenantId?: ResolveTenantIdFn;
}

export type DomainRouter = (ctx: RouteContext) => Promise<boolean>;

export interface DomainRouterRegistration {
  name: string;
  router: DomainRouter;
}
