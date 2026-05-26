import type { DeploymentDriver } from "./driver.js";
import { dokployDriver } from "./dokploy-driver.js";
import { localDockerDriver } from "./local-docker-driver.js";
import { doAppsDriver } from "./do-apps-driver.js";
import { githubPagesDriver } from "./github-pages-driver.js";
import { sshComposeDriver } from "./ssh-compose-deploy.js";

/**
 * Maps an infra `provider` string to its deployment driver. Providers not
 * listed here fall back to {@link sshComposeDriver} — the original
 * fallthrough that builds + runs over SSH on a remote hosting node.
 */
const DRIVERS: Map<string, DeploymentDriver> = new Map([
  ["local-docker", localDockerDriver],
  ["digitalocean-apps", doAppsDriver],
  ["github-pages", githubPagesDriver],
  ["dokploy", dokployDriver],
]);

export function getDeploymentDriver(provider: string): DeploymentDriver {
  return DRIVERS.get(provider) ?? sshComposeDriver;
}
