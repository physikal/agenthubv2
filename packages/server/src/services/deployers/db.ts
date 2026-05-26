import { eq } from "drizzle-orm";
import { db, schema } from "../../db/index.js";

/**
 * Patch a deployments row and bump `updatedAt`. The single source of truth
 * for incremental status writes across every deploy path (local-docker,
 * DO Apps, GitHub Pages, Dokploy, SSH/compose). Previously each deployer
 * carried its own near-identical copy.
 */
export function updateDeployment(
  deployId: string,
  patch: Partial<typeof schema.deployments.$inferInsert>,
): void {
  db.update(schema.deployments)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(schema.deployments.id, deployId))
    .run();
}
