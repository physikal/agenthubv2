import { eq } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { DeployError } from "./deploy-error.js";
import { getDeploymentDriver } from "./deployers/registry.js";
import type { DeployInput, DeployResult } from "./deployers/driver.js";
import type { AgentSessionContext } from "../middleware/auth.js";

export type { DeployInput, DeployResult } from "./deployers/driver.js";

export async function deploy(
  input: DeployInput,
  agentSession?: AgentSessionContext,
): Promise<DeployResult> {
  const infraRows = db
    .select()
    .from(schema.infrastructureConfigs)
    .where(eq(schema.infrastructureConfigs.id, input.infraId))
    .all();

  const infra = infraRows[0];
  if (!infra) throw new DeployError("Infrastructure config not found", 404);
  if (infra.status !== "ready") throw new DeployError("Hosting node not ready", 409);

  return getDeploymentDriver(infra.provider).deploy({ infra, input, agentSession });
}

export async function getDeploymentLogs(
  deployId: string,
  userId: string,
  lines = 100,
  isAdmin = false,
): Promise<string> {
  const rows = db
    .select()
    .from(schema.deployments)
    .where(eq(schema.deployments.id, deployId))
    .all();

  const deployment = rows[0];
  if (!deployment || (!isAdmin && deployment.userId !== userId)) {
    throw new Error("Deployment not found");
  }

  const infraRows = db
    .select()
    .from(schema.infrastructureConfigs)
    .where(eq(schema.infrastructureConfigs.id, deployment.infraId))
    .all();

  const infra = infraRows[0];
  if (!infra) throw new Error("Hosting node not available");

  return getDeploymentDriver(infra.provider).getLogs({ infra, deployment, lines });
}

export async function restartDeployment(
  deployId: string,
  userId: string,
  isAdmin = false,
): Promise<void> {
  const rows = db
    .select()
    .from(schema.deployments)
    .where(eq(schema.deployments.id, deployId))
    .all();

  const deployment = rows[0];
  if (!deployment || (!isAdmin && deployment.userId !== userId)) {
    throw new Error("Deployment not found");
  }

  const infraRows = db
    .select()
    .from(schema.infrastructureConfigs)
    .where(eq(schema.infrastructureConfigs.id, deployment.infraId))
    .all();

  const infra = infraRows[0];
  if (!infra) throw new Error("Hosting node not available");

  await getDeploymentDriver(infra.provider).restart({ infra, deployment });
}

export async function destroyDeployment(
  deployId: string,
  userId: string,
  isAdmin = false,
): Promise<void> {
  const rows = db
    .select()
    .from(schema.deployments)
    .where(eq(schema.deployments.id, deployId))
    .all();

  const deployment = rows[0];
  if (!deployment || (!isAdmin && deployment.userId !== userId)) {
    throw new Error("Deployment not found");
  }

  const infraRows = db
    .select()
    .from(schema.infrastructureConfigs)
    .where(eq(schema.infrastructureConfigs.id, deployment.infraId))
    .all();

  const infra = infraRows[0];

  // No infra row at all: nothing to tear down on a provider, just mark the
  // row destroyed — matches the original fallthrough where every provider
  // branch (and the SSH path) was skipped.
  if (!infra) {
    db.update(schema.deployments)
      .set({ status: "destroyed", statusDetail: null, updatedAt: new Date() })
      .where(eq(schema.deployments.id, deployId))
      .run();
    return;
  }

  await getDeploymentDriver(infra.provider).destroy({
    infra,
    deployment,
    callerUserId: userId,
  });
}
