import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import { db, schema } from "../../db/index.js";
import {
  localDockerDeploy,
  localDockerDestroy,
  localDockerLogs,
} from "./local-deploy.js";
import type {
  DeployContext,
  DeployResult,
  DeploymentDriver,
  DeploymentOpContext,
  DestroyContext,
  LogsContext,
} from "./driver.js";

const execFileAsync = promisify(execFile);

/**
 * Local Docker provider — builds + runs on AgentHub's own daemon via
 * the server container's docker socket. No SSH, no NFS.
 */
export const localDockerDriver: DeploymentDriver = {
  async deploy(ctx: DeployContext): Promise<DeployResult> {
    const { infra, input, agentSession } = ctx;
    const result = await localDockerDeploy(
      infra,
      {
        userId: input.userId,
        infraId: input.infraId,
        name: input.name,
        sourcePath: input.sourcePath,
        composeConfig: input.composeConfig,
        envVars: input.envVars,
        existingDeployId: input.existingDeployId,
      },
      agentSession,
    );
    return { id: result.id, url: result.url };
  },

  async getLogs(ctx: LogsContext): Promise<string> {
    const { deployment, lines } = ctx;
    if (!deployment.containerId) throw new Error("No local compose project stored");
    if (deployment.status === "failed") {
      return `[Build Error]\n${deployment.statusDetail ?? "Unknown failure"}`;
    }
    return localDockerLogs(deployment.containerId, lines);
  },

  async restart(ctx: DeploymentOpContext): Promise<void> {
    const { deployment } = ctx;
    if (!deployment.containerId) throw new Error("No local compose project stored");
    await execFileAsync(
      "docker",
      ["compose", "-p", deployment.containerId, "restart"],
      { timeout: 60_000 },
    );
    db.update(schema.deployments)
      .set({ status: "running", statusDetail: null, updatedAt: new Date() })
      .where(eq(schema.deployments.id, deployment.id))
      .run();
  },

  async destroy(ctx: DestroyContext): Promise<void> {
    const { deployment } = ctx;
    if (deployment.containerId) {
      await localDockerDestroy(deployment.containerId);
    }
    db.update(schema.deployments)
      .set({ status: "destroyed", statusDetail: null, updatedAt: new Date() })
      .where(eq(schema.deployments.id, deployment.id))
      .run();
  },
};
