import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { buildImage } from "./docker-build.js";
import type { InstallLog } from "./log-file.js";
import type { TaskStore } from "./task-store.js";
import type { InstallConfig } from "../config.js";
import { renderEnv } from "../config.js";
import {
  findComposeDir,
  prepareIdempotentConfig,
  writeEnvFile,
  composePull,
  composeUp,
  recreateService,
} from "../compose.js";
import { bootstrapInfisical } from "../infisical-bootstrap.js";
import { writeTraefikConfigs } from "../../run.js";

export interface ImageBuildSpec {
  id: string;
  label: string;
  tag: string;
  dockerfile: string;
}

/** Which images need a local build (skip any pinned to a published tag). */
export function imageBuildSpecs(env: NodeJS.ProcessEnv): ImageBuildSpec[] {
  const specs: ImageBuildSpec[] = [];
  if ((env["AGENTHUB_SERVER_IMAGE"] ?? "agenthubv2-server:local") === "agenthubv2-server:local") {
    specs.push({
      id: "build-server",
      label: "Build server image",
      tag: "agenthubv2-server:local",
      dockerfile: "docker/Dockerfile.server",
    });
  }
  if ((env["AGENTHUB_WORKSPACE_IMAGE"] ?? "agenthubv2-workspace:local") === "agenthubv2-workspace:local") {
    specs.push({
      id: "build-workspace",
      label: "Build workspace image",
      tag: "agenthubv2-workspace:local",
      dockerfile: "docker/Dockerfile.agent-workspace",
    });
  }
  specs.push({
    id: "build-updater",
    label: "Build updater image",
    tag: "agenthubv2-updater:local",
    dockerfile: "docker/Dockerfile.updater",
  });
  return specs;
}

export function gitSha(repoDir: string): string {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoDir }).toString().trim();
  } catch {
    return "unknown";
  }
}

/**
 * Build every `:local` image the install needs, streaming to a log. The
 * interactive TUI builds these in the background via runBuilds; the headless
 * path has no engine/store, so it calls this before bringup. Sequential so the
 * streamed output stays readable; skips any image pinned to a published tag.
 */
export async function buildLocalImages(
  repoDir: string,
  onLog: (line: string) => void,
): Promise<void> {
  const specs = imageBuildSpecs(process.env);
  if (specs.length === 0) return;
  const sha = gitSha(repoDir);
  for (const spec of specs) {
    onLog(`building ${spec.tag}…`);
    await buildImage({
      tag: spec.tag,
      dockerfile: spec.dockerfile,
      gitSha: sha,
      cwd: repoDir,
      onLine: (l) => onLog(`[${spec.id}] ${l}`),
    });
    onLog(`built ${spec.tag}`);
  }
}

/** Build all specs in parallel, updating the store + log. Rejects if any fail. */
export async function runBuilds(
  specs: ImageBuildSpec[],
  store: TaskStore,
  log: InstallLog,
  repoDir: string,
): Promise<void> {
  const sha = gitSha(repoDir);
  await Promise.all(
    specs.map(async (spec) => {
      store.setStatus(spec.id, "running");
      try {
        await buildImage({
          tag: spec.tag,
          dockerfile: spec.dockerfile,
          gitSha: sha,
          cwd: repoDir,
          onLine: (l) => log.append(spec.id, l),
          onProgress: (p) => store.setProgress(spec.id, p.current, p.total),
        });
        store.setStatus(spec.id, "done");
      } catch (err) {
        store.fail(spec.id, err instanceof Error ? (err.message.split("\n")[0] ?? err.message) : String(err));
        throw err;
      }
    }),
  );
}

export interface InstallArtifacts {
  url: string;
  adminPassword: string;
  infisicalAdminEmail: string;
  infisicalAdminPassword: string;
}

/**
 * Engine-driven bringup. Mirrors run.ts's runInstall sequence (write env +
 * traefik configs → composePull → composeUp → bootstrapInfisical → recreate
 * agenthub-server), wrapping each phase in store status + log under the task
 * ids config/pull/up/bootstrap/recreate.
 */
export async function runBringup(
  cfg: InstallConfig,
  store: TaskStore,
  log: InstallLog,
): Promise<InstallArtifacts> {
  const composeDir = findComposeDir();

  store.setStatus("config", "running");
  // Apply idempotent re-install / reset rules (reuse existing secrets, or
  // refuse on an unrecoverable volume mismatch) and fill a blank admin
  // password before anything is written to disk.
  const final = await prepareIdempotentConfig({
    cfg,
    composeDir,
    onLine: (l) => log.append("config", l),
  });
  const envFile = writeEnvFile(final, composeDir);
  log.append("config", `wrote ${envFile}`);
  writeTraefikConfigs(final, composeDir, (l) => log.append("config", l));
  store.setStatus("config", "done");

  store.setStatus("pull", "running");
  await composePull({ composeDir, envFile, onLine: (l) => log.append("pull", l) });
  store.setStatus("pull", "done");

  store.setStatus("up", "running");
  await composeUp({ composeDir, envFile, onLine: (l) => log.append("up", l) });
  store.setStatus("up", "done");

  store.setStatus("bootstrap", "running");
  const externalInfisical =
    process.env["AGENTHUB_INFISICAL_EXTERNAL"] === "true" ||
    process.env["AGENTHUB_INFISICAL_EXTERNAL"] === "1";
  // A re-install that reused identity creds from compose/.env is pointing at an
  // already-bootstrapped Infisical. `infisical bootstrap --ignore-if-bootstrapped`
  // would no-op and return an empty payload, which bootstrapInfisical treats as
  // an error — so skip it and keep the existing creds.
  const alreadyBootstrapped =
    !!final.infisicalProjectId && !!final.infisicalClientId && !!final.infisicalClientSecret;
  let postBootstrap: InstallConfig = final;
  if (externalInfisical) {
    log.append("bootstrap", "AGENTHUB_INFISICAL_EXTERNAL=true — skipping Infisical bootstrap.");
    if (!final.infisicalProjectId || !final.infisicalClientId || !final.infisicalClientSecret) {
      throw new Error(
        "AGENTHUB_INFISICAL_EXTERNAL=true but INFISICAL_PROJECT_ID/CLIENT_ID/" +
          "CLIENT_SECRET are not set. Set them in your environment or .env " +
          "before running the installer.",
      );
    }
  } else if (alreadyBootstrapped) {
    log.append(
      "bootstrap",
      "Infisical already configured (reused creds from compose/.env) — skipping bootstrap.",
    );
  } else {
    const bootstrap = await bootstrapInfisical(
      {
        baseUrl: "http://localhost:8080",
        adminEmail: "admin@agenthub.local",
        orgName: "AgentHub",
        projectName: "agenthub",
        composeDir,
        envFile,
      },
      (l) => log.append("bootstrap", l),
    );
    postBootstrap = {
      ...final,
      infisicalProjectId: bootstrap.projectId,
      infisicalClientId: bootstrap.clientId,
      infisicalClientSecret: bootstrap.clientSecret,
      infisicalAdminEmail: bootstrap.adminEmail,
      infisicalAdminPassword: bootstrap.adminPassword,
    };
    writeFileSync(envFile, renderEnv(postBootstrap), { mode: 0o600 });
    log.append("bootstrap", "wrote Infisical creds to .env");
  }
  store.setStatus("bootstrap", "done");

  store.setStatus("recreate", "running");
  await recreateService({
    composeDir,
    envFile,
    service: "agenthub-server",
    onLine: (l) => log.append("recreate", l),
  });
  store.setStatus("recreate", "done");

  const scheme = final.domain === "localhost" ? "http" : "https";
  return {
    url: `${scheme}://${final.domain}`,
    adminPassword: postBootstrap.adminPassword,
    infisicalAdminEmail: postBootstrap.infisicalAdminEmail,
    infisicalAdminPassword: postBootstrap.infisicalAdminPassword,
  };
}
