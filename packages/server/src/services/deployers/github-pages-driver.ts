import { eq } from "drizzle-orm";
import { db, schema } from "@/db/index.js";
import { introspectGitRepo } from "@/services/git-introspect.js";
import { DeployError } from "@/services/deploy-error.js";
import {
  ghPagesDeploy,
  ghPagesDestroy,
} from "./gh-pages-deploy.js";
import type {
  DeployContext,
  DeployResult,
  DeploymentDriver,
  DeploymentOpContext,
  DestroyContext,
  LogsContext,
} from "./driver.js";

/**
 * GitHub Pages — static sites served from a pushed branch. Uses the
 * user's `github` integration for credentials; no per-site PAT.
 */
export const githubPagesDriver: DeploymentDriver = {
  async deploy(ctx: DeployContext): Promise<DeployResult> {
    const { infra } = ctx;
    let { input } = ctx;
    if (!input.gitUrl && input.sourcePath) {
      const info = introspectGitRepo(input.sourcePath);
      if (info.kind !== "ok") {
        throw new DeployError(`Cannot deploy to GitHub Pages: ${info.message}`);
      }
      input = { ...input, gitUrl: info.remote, gitBranch: input.gitBranch ?? info.branch };
    }
    if (!input.gitUrl) {
      throw new DeployError("GitHub Pages requires gitUrl or a pushed source_path");
    }
    const out = await ghPagesDeploy(infra, {
      userId: input.userId,
      infraId: input.infraId,
      name: input.name,
      gitUrl: input.gitUrl,
      gitBranch: input.gitBranch,
      existingDeployId: input.existingDeployId,
    });
    return { id: out.id, url: out.url };
  },

  async getLogs(ctx: LogsContext): Promise<string> {
    const { deployment } = ctx;
    // Pages doesn't expose runtime logs — surface build status instead.
    return deployment.status === "failed"
      ? `[Pages Build Error]\n${deployment.statusDetail ?? "Unknown failure"}`
      : `Pages is static hosting — no runtime logs. Status: ${deployment.status}${deployment.statusDetail ? ` (${deployment.statusDetail})` : ""}`;
  },

  restart(_ctx: DeploymentOpContext): Promise<void> {
    return Promise.reject(
      new Error(
        "GitHub Pages deploys are triggered by pushing to the source branch — restart not supported",
      ),
    );
  },

  async destroy(ctx: DestroyContext): Promise<void> {
    const { deployment } = ctx;
    const deployId = deployment.id;
    if (deployment.containerId) {
      try {
        await ghPagesDestroy(deployment.userId, deployment.containerId);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "unknown";
        console.warn(`[deploy] github-pages destroy failed for ${deployId}: ${msg}`);
      }
    }
    db.update(schema.deployments)
      .set({ status: "destroyed", statusDetail: null, updatedAt: new Date() })
      .where(eq(schema.deployments.id, deployId))
      .run();
  },
};
