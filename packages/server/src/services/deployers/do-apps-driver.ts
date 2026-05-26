import { eq } from "drizzle-orm";
import { db, schema } from "@/db/index.js";
import { resolveInfraConfig } from "@/services/secrets/helpers.js";
import { parseInfraConfig } from "@/services/infra-config.js";
import { introspectGitRepo } from "@/services/git-introspect.js";
import { DeployError } from "@/services/deploy-error.js";
import {
  doAppsDeploy,
  doAppsDestroy,
  doAppsLogs,
  doAppsRestart,
} from "./do-apps-deploy.js";
import type {
  DeployContext,
  DeployResult,
  DeploymentDriver,
  DeploymentOpContext,
  DestroyContext,
  LogsContext,
} from "./driver.js";

/**
 * DigitalOcean App Platform — PaaS, GitHub-repo-backed. Caller must
 * supply gitUrl (explicitly or via source_path auto-convert at the
 * route layer downstream).
 */
export const doAppsDriver: DeploymentDriver = {
  async deploy(ctx: DeployContext): Promise<DeployResult> {
    const { infra } = ctx;
    let { input } = ctx;
    if (!input.gitUrl && input.sourcePath) {
      const info = introspectGitRepo(input.sourcePath);
      if (info.kind !== "ok") {
        throw new DeployError(`Cannot deploy to DO Apps: ${info.message}`);
      }
      input = { ...input, gitUrl: info.remote, gitBranch: input.gitBranch ?? info.branch };
    }
    if (!input.gitUrl) {
      throw new DeployError("DO Apps requires gitUrl or a pushed source_path");
    }
    const resolved = await resolveInfraConfig(
      infra.userId,
      infra.id,
      parseInfraConfig(infra.config),
    );
    const out = await doAppsDeploy(infra, resolved, {
      userId: input.userId,
      infraId: input.infraId,
      name: input.name,
      gitUrl: input.gitUrl,
      gitBranch: input.gitBranch,
      envVars: input.envVars,
      existingDeployId: input.existingDeployId,
    });
    return { id: out.id, url: out.url };
  },

  async getLogs(ctx: LogsContext): Promise<string> {
    const { infra, deployment, lines } = ctx;
    if (!deployment.containerId) throw new Error("No DO Apps ID stored");
    const resolved = await resolveInfraConfig(
      infra.userId,
      infra.id,
      parseInfraConfig(infra.config),
    );
    return doAppsLogs(resolved, deployment.containerId, lines);
  },

  async restart(ctx: DeploymentOpContext): Promise<void> {
    const { infra, deployment } = ctx;
    if (!deployment.containerId) throw new Error("No DO Apps ID stored");
    const resolved = await resolveInfraConfig(
      infra.userId,
      infra.id,
      parseInfraConfig(infra.config),
    );
    await doAppsRestart(resolved, deployment.containerId);
    db.update(schema.deployments)
      .set({ status: "deploying", statusDetail: "Redeploying via DO...", updatedAt: new Date() })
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
        await doAppsDestroy(resolved, deployment.containerId);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "unknown";
        console.warn(`[deploy] digitalocean-apps destroy failed for ${deployId}: ${msg}`);
      }
    }
    db.update(schema.deployments)
      .set({ status: "destroyed", statusDetail: null, updatedAt: new Date() })
      .where(eq(schema.deployments.id, deployId))
      .run();
  },
};
