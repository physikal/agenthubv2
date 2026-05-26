import { eq } from "drizzle-orm";
import { db, schema } from "@/db/index.js";
import { resolveInfraConfig } from "@/services/secrets/helpers.js";
import { parseInfraConfig } from "@/services/infra-config.js";
import { introspectGitRepo } from "@/services/git-introspect.js";
import { DeployError } from "@/services/deploy-error.js";
import {
  dokployDeploy,
  dokployLogs,
  dokployRestart,
  dokployDestroy,
  type DokployDeployInput,
} from "./dokploy-deploy.js";
import type {
  DeployContext,
  DeployResult,
  DeploymentDriver,
  DeploymentOpContext,
  DestroyContext,
  LogsContext,
} from "./driver.js";

/**
 * Dokploy provider — API-driven, no SSH + no hostingNodeIp needed.
 */
export const dokployDriver: DeploymentDriver = {
  async deploy(ctx: DeployContext): Promise<DeployResult> {
    const { infra, input } = ctx;
    const resolved = await resolveInfraConfig(
      infra.userId,
      infra.id,
      parseInfraConfig(infra.config),
    );
    const out: DokployDeployInput = {
      userId: input.userId,
      infraId: input.infraId,
      name: input.name,
    };
    if (input.domain !== undefined) out.domain = input.domain;
    if (input.composeConfig !== undefined) out.composeConfig = input.composeConfig;
    if (input.composePath !== undefined) out.composePath = input.composePath;
    if (input.envVars !== undefined) out.envVars = input.envVars;
    if (input.existingDeployId !== undefined) out.existingDeployId = input.existingDeployId;

    // Dokploy deploys via git-pull. If the caller passed `gitUrl` directly,
    // use it. Otherwise, derive it from the repo at `sourcePath` — Dokploy
    // has no way to receive local source, so the repo must be pushed.
    if (input.gitUrl !== undefined) {
      out.gitUrl = input.gitUrl;
      if (input.gitBranch !== undefined) out.gitBranch = input.gitBranch;
    } else if (input.sourcePath !== undefined) {
      const info = introspectGitRepo(input.sourcePath);
      if (info.kind !== "ok") {
        throw new DeployError(`Cannot deploy to Dokploy: ${info.message}`);
      }
      out.gitUrl = info.remote;
      out.gitBranch = input.gitBranch ?? info.branch;
    }

    return dokployDeploy(infra, resolved, out);
  },

  async getLogs(ctx: LogsContext): Promise<string> {
    const { infra, deployment, lines } = ctx;
    if (!deployment.containerId) throw new Error("No Dokploy composeId stored");
    const resolved = await resolveInfraConfig(
      infra.userId,
      infra.id,
      parseInfraConfig(infra.config),
    );
    return dokployLogs(resolved, deployment.containerId, lines);
  },

  async restart(ctx: DeploymentOpContext): Promise<void> {
    const { infra, deployment } = ctx;
    if (!deployment.containerId) throw new Error("No Dokploy composeId stored");
    const resolved = await resolveInfraConfig(
      infra.userId,
      infra.id,
      parseInfraConfig(infra.config),
    );
    await dokployRestart(resolved, deployment.containerId);
    db.update(schema.deployments)
      .set({ status: "running", statusDetail: null, updatedAt: new Date() })
      .where(eq(schema.deployments.id, deployment.id))
      .run();
  },

  async destroy(ctx: DestroyContext): Promise<void> {
    const { infra, deployment } = ctx;
    const deployId = deployment.id;
    if (deployment.containerId) {
      try {
        const resolved = await resolveInfraConfig(
          infra.userId,
          infra.id,
          parseInfraConfig(infra.config),
        );
        await dokployDestroy(resolved, deployment.containerId, {
          userId: deployment.userId,
          domain: deployment.domain,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "unknown";
        console.warn(`[deploy] dokploy destroy failed for ${deployId}: ${msg}`);
      }
    }
    db.update(schema.deployments)
      .set({ status: "destroyed", statusDetail: null, updatedAt: new Date() })
      .where(eq(schema.deployments.id, deployId))
      .run();
  },
};
