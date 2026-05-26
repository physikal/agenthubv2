import type { InfrastructureConfig, Deployment } from "../../db/schema.js";
import type { AgentSessionContext } from "../../middleware/auth.js";

/**
 * Inputs the top-level `deploy()` collects before dispatching to a driver.
 * Mirrors the original `DeployInput` shape — drivers read only the fields
 * relevant to their provider.
 */
export interface DeployInput {
  userId: string;
  infraId: string;
  name: string;
  domain?: string | undefined;
  internalOnly?: boolean | undefined;
  sourcePath?: string | undefined;
  composeConfig?: string | undefined;
  composePath?: string | undefined;
  gitUrl?: string | undefined;
  gitBranch?: string | undefined;
  envVars?: Record<string, string> | undefined;
  database?: "none" | "sqlite" | "postgres" | undefined;
  dnsName?: string | undefined;
  existingDeployId?: string | undefined;
  existingHostPort?: number | undefined;
}

export interface DeployResult {
  id: string;
  url: string | null;
}

/** Context shared by every driver `deploy()` call. */
export interface DeployContext {
  infra: InfrastructureConfig;
  input: DeployInput;
  agentSession: AgentSessionContext | undefined;
}

/** Context for the per-deployment ops (logs / restart / destroy). */
export interface DeploymentOpContext {
  infra: InfrastructureConfig;
  deployment: Deployment;
}

export interface LogsContext extends DeploymentOpContext {
  lines: number;
}

/**
 * Destroy carries the authenticated caller's id separately from
 * `deployment.userId`. The SSH/compose path looks up the caller's own
 * Cloudflare integration (not the deployment owner's) for DNS teardown —
 * preserved verbatim from the original `destroyDeployment(deployId, userId)`.
 */
export interface DestroyContext extends DeploymentOpContext {
  callerUserId: string;
}

/**
 * One provider's deploy lifecycle. Each method owns the verbatim logic the
 * matching `if (infra.provider === ...)` branch in deployer.ts used to hold.
 * The top-level functions resolve a driver by `infra.provider` (falling back
 * to the SSH/compose driver for unknown providers) and call into it after the
 * shared prologue (row loads + auth checks).
 */
export interface DeploymentDriver {
  /**
   * Note: `deploy` may mutate `ctx.input` (e.g. auto-derive gitUrl from a
   * source path) exactly as the original branches did.
   */
  deploy(ctx: DeployContext): Promise<DeployResult>;
  getLogs(ctx: LogsContext): Promise<string>;
  restart(ctx: DeploymentOpContext): Promise<void>;
  destroy(ctx: DestroyContext): Promise<void>;
}
