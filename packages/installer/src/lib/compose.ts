import { spawn } from "node:child_process";
import { writeFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { InstallConfig } from "./config.js";
import { DEFAULT_ADMIN_PASSWORD, renderEnv, withPublicHostFallback } from "./config.js";
import { detectLanIp } from "./net.js";
import {
  COMPOSE_PROJECT,
  DATA_VOLUMES,
  decidePreflight,
  loadExistingEnv,
  resetRequested,
  reuseExistingSecrets,
} from "./idempotent.js";

/**
 * Locate the repo's `compose/` directory. Works for both dev (file://...) and
 * packaged (node_modules/@agenthub/installer/dist) contexts by walking up.
 */
export function findComposeDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  let dir = here;
  for (let i = 0; i < 8; i++) {
    const candidate = join(dir, "compose", "docker-compose.yml");
    if (existsSync(candidate)) return join(dir, "compose");
    dir = dirname(dir);
  }
  // Packaged fallback: installer bundles compose/ under dist/
  const packaged = join(here, "..", "compose");
  if (existsSync(join(packaged, "docker-compose.yml"))) return packaged;
  throw new Error(
    "Could not locate AgentHub compose bundle. " +
      "Run from a checkout of the repo or reinstall @agenthub/installer.",
  );
}

export function writeEnvFile(cfg: InstallConfig, targetDir: string): string {
  if (!existsSync(targetDir)) mkdirSync(targetDir, { recursive: true });
  const path = resolve(targetDir, ".env");
  writeFileSync(path, renderEnv(cfg), { mode: 0o600 });
  return path;
}

/**
 * Resolve the config to install with, applying the idempotent re-install /
 * reset rules before any `.env` is written. Both bringup paths (TUI engine and
 * headless) call this so they share one source of truth:
 *   - `--reset` (AGENTHUB_RESET=1): tear the stack + data volumes down first,
 *     then install fresh.
 *   - existing `compose/.env`: carry its secrets forward (volume-consistent).
 *   - data volumes but no `.env`: throw with actionable guidance.
 *
 * Also fills a blank admin password with a generated one, so callers no longer
 * do that themselves.
 */
export async function prepareIdempotentConfig(opts: {
  cfg: InstallConfig;
  composeDir: string;
  onLine: (line: string) => void;
}): Promise<InstallConfig> {
  const { cfg, composeDir, onLine } = opts;
  const reset = resetRequested(process.env);
  let existing = loadExistingEnv(composeDir);
  const dataVolumes = await detectDataVolumes();

  const action = decidePreflight({
    reset,
    hasExistingEnv: existing !== null,
    dataVolumes,
  });

  if (action.kind === "refuse") throw new Error(action.message);
  if (action.kind === "reset") {
    onLine("--reset requested — tearing down existing stack + data volumes…");
    await forceTeardownProject(COMPOSE_PROJECT, onLine);
    existing = null; // volumes wiped — old secrets no longer apply
    onLine("existing data volumes removed; continuing with fresh secrets");
  }

  const { cfg: reused, reused: reusedKeys } = reuseExistingSecrets(cfg, existing);
  if (reusedKeys.length > 0) {
    onLine(
      `reusing ${String(reusedKeys.length)} secret(s) from existing compose/.env ` +
        `(idempotent re-install): ${reusedKeys.join(", ")}`,
    );
  }
  const withPassword = { ...reused, adminPassword: reused.adminPassword || DEFAULT_ADMIN_PASSWORD };
  // Stamp deploy URLs with the box's LAN IP on localhost installs, else
  // local-docker deploys link to http://localhost:<port> (only reachable on
  // the host itself).
  const final = withPublicHostFallback(withPassword, detectLanIp());
  if (final.publicHost && final.publicHost !== withPassword.publicHost) {
    onLine(`detected LAN IP ${final.publicHost} — deploy URLs will use it (AGENTHUB_PUBLIC_HOST)`);
  }
  return final;
}

/** True if a named Docker volume exists in the local volume store. */
function dockerVolumeExists(name: string): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const proc = spawn("docker", ["volume", "inspect", name], { stdio: "ignore" });
    proc.on("error", () => resolvePromise(false));
    proc.on("close", (code) => resolvePromise(code === 0));
  });
}

/** Which of the load-bearing compose data volumes are present locally. */
export async function detectDataVolumes(): Promise<string[]> {
  const present: string[] = [];
  for (const name of DATA_VOLUMES) {
    if (await dockerVolumeExists(name)) present.push(name);
  }
  return present;
}

/**
 * Tear down a compose project's containers, named volumes, and network by
 * label/name — without `docker compose down`. The reset path runs when
 * compose/.env is gone, and `docker compose` can't even parse the compose file
 * then (unset interpolation vars in volume specs → "invalid spec :/repo:rw").
 * Matching on the compose project label sidesteps parsing entirely.
 *
 * Workspace containers/volumes (agenthub-ws-* / agenthub-home-*) aren't part of
 * the compose project, so — like `compose down` — they're left untouched.
 */
export async function forceTeardownProject(
  project: string,
  onLine?: (line: string) => void,
): Promise<void> {
  const label = `label=com.docker.compose.project=${project}`;

  const containers = await dockerLines(["ps", "-aq", "--filter", label]);
  if (containers.length > 0) {
    onLine?.(`removing ${String(containers.length)} container(s)…`);
    await dockerSilent(["rm", "-f", ...containers], onLine);
  }

  const volumes = await dockerLines(["volume", "ls", "-q", "--filter", label]);
  if (volumes.length > 0) {
    onLine?.(`removing volume(s): ${volumes.join(", ")}`);
    await dockerSilent(["volume", "rm", ...volumes], onLine);
  }

  // Network removal is best-effort: it may be absent, and a leftover is
  // harmless — the subsequent `compose up` reuses or recreates it.
  await dockerSilent(["network", "rm", project]).catch(() => undefined);
}

/** Run `docker <args>`, returning non-empty trimmed stdout lines. */
function dockerLines(args: string[]): Promise<string[]> {
  return new Promise((resolvePromise) => {
    const proc = spawn("docker", args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    proc.stdout.on("data", (c: Buffer) => (out += c.toString()));
    proc.on("error", () => resolvePromise([]));
    proc.on("close", () =>
      resolvePromise(out.split(/\r?\n/).map((s) => s.trim()).filter((s) => s.length > 0)),
    );
  });
}

/** Run `docker <args>`, streaming output; rejects on non-zero exit. */
function dockerSilent(args: string[], onLine?: (line: string) => void): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const proc = spawn("docker", args, { stdio: ["ignore", "pipe", "pipe"] });
    const forward = (chunk: Buffer): void => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        if (line) onLine?.(line);
      }
    };
    proc.stdout.on("data", forward);
    proc.stderr.on("data", forward);
    proc.on("error", reject);
    proc.on("close", (code) =>
      code === 0
        ? resolvePromise()
        : reject(new Error(`docker ${args.slice(0, 2).join(" ")} exited ${String(code)}`)),
    );
  });
}

export interface ComposeUpOptions {
  composeDir: string;
  envFile: string;
  onLine?: (line: string) => void;
}

/**
 * Run `docker compose up -d` with the right file flags. Streams stdout/stderr
 * line-by-line to onLine so the Ink UI can show progress without stalling.
 */
export function composeUp(opts: ComposeUpOptions): Promise<void> {
  // --pull never — composePull() already pulled every registry-backed
  // image with --ignore-pull-failures. At this point everything we need
  // is local; re-pulling agenthubv2-server:local would hit docker.io
  // (where that tag doesn't exist) and fail the install.
  return runCompose(["up", "-d", "--pull", "never"], opts);
}

// Matches the confusing-looking-but-benign line compose emits when it can't
// find a locally-tagged image (`agenthubv2-server:local`, etc.) in a
// registry during pull. `--ignore-pull-failures` already handles it; we
// just drop the line so humans don't mistake it for a real error.
const BENIGN_PULL_NOISE = /Error pull access denied for agenthubv2-[^ ]+, repository does not exist/;

// How many times to retry a missing required image before giving up.
const PULL_RETRIES = 3;

export async function composePull(opts: ComposeUpOptions): Promise<void> {
  // --ignore-pull-failures so locally-built images (`agenthubv2-server:local`,
  // etc.) don't break the install. Registry pulls still happen for everything
  // else (Postgres, Redis, Traefik, Infisical).
  const filtered: ComposeUpOptions = {
    ...opts,
    onLine: (line: string) => {
      if (BENIGN_PULL_NOISE.test(line)) return;
      opts.onLine?.(line);
    },
  };
  await runCompose(["pull", "--ignore-pull-failures"], filtered);
  // --ignore-pull-failures also swallows a *genuine* failure of a required
  // registry image (e.g. a transient Docker Hub rate-limit on the large
  // Infisical image). Without this guard, the subsequent `up --pull never`
  // crashes with a cryptic "No such image". Verify+retry so the failure is
  // visible and actionable here instead.
  await verifyRequiredImages(opts);
}

/**
 * Locally-built images carry the `:local` tag (`agenthubv2-server:local`,
 * etc.) — they don't exist in any registry, so they're expected to be absent
 * from a `docker pull` and present from the prior `docker build`. Every other
 * image in the compose file is registry-backed and MUST be pulled.
 */
export function requiredRegistryImages(images: string[]): string[] {
  return images
    .map((ref) => ref.trim())
    .filter((ref) => ref.length > 0 && !ref.endsWith(":local"));
}

/**
 * After composePull, confirm every registry-backed image the compose file
 * needs is actually present locally; retry-pull any that are missing. Throws a
 * clear, actionable error if an image still can't be fetched, instead of
 * letting `up --pull never` fail later with "No such image".
 */
export async function verifyRequiredImages(opts: ComposeUpOptions): Promise<void> {
  const images = requiredRegistryImages(await listComposeImages(opts));
  for (const ref of images) {
    if (await imagePresent(ref)) continue;
    opts.onLine?.(`Required image ${ref} missing after pull — retrying…`);

    let pulled = false;
    for (let attempt = 1; attempt <= PULL_RETRIES && !pulled; attempt++) {
      try {
        await pullImage(ref, opts.onLine);
        pulled = await imagePresent(ref);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        opts.onLine?.(`pull ${ref} attempt ${attempt}/${PULL_RETRIES} failed: ${msg}`);
        if (attempt < PULL_RETRIES) await delay(2000 * attempt);
      }
    }

    if (!pulled) {
      throw new Error(
        `Required image "${ref}" failed to pull after ${String(PULL_RETRIES)} attempts. ` +
          "This is usually a transient Docker Hub/network issue (rate-limit or hiccup) — " +
          `the image tag itself is fine. Re-run the installer, or pull it manually first:\n  docker pull ${ref}`,
      );
    }
    opts.onLine?.(`Required image ${ref} pulled.`);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms));
}

/** List the fully-resolved image refs the compose file references. */
function listComposeImages(opts: ComposeUpOptions): Promise<string[]> {
  return new Promise((resolvePromise, reject) => {
    const proc = spawn(
      "docker",
      [...composeBaseArgs(opts), "config", "--images"],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    let err = "";
    proc.stdout.on("data", (c: Buffer) => (out += c.toString()));
    proc.stderr.on("data", (c: Buffer) => (err += c.toString()));
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolvePromise(out.split(/\r?\n/));
      else reject(new Error(`docker compose config --images exited ${String(code)}: ${err.trim()}`));
    });
  });
}

/** True if the image is already in the local Docker image store. */
function imagePresent(ref: string): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const proc = spawn("docker", ["image", "inspect", ref], { stdio: "ignore" });
    proc.on("error", () => resolvePromise(false));
    proc.on("close", (code) => resolvePromise(code === 0));
  });
}

/** Pull a single image, surfacing failures (no --ignore-pull-failures here). */
function pullImage(ref: string, onLine?: (line: string) => void): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const proc = spawn("docker", ["pull", ref], { stdio: ["ignore", "pipe", "pipe"] });
    const forward = (chunk: Buffer): void => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        if (line) onLine?.(line);
      }
    };
    proc.stdout.on("data", forward);
    proc.stderr.on("data", forward);
    proc.on("error", reject);
    proc.on("close", (code) =>
      code === 0 ? resolvePromise() : reject(new Error(`docker pull ${ref} exited ${String(code)}`)),
    );
  });
}

export interface RecreateServiceOptions extends ComposeUpOptions {
  service: string;
}

/** `docker compose up -d --force-recreate <service>` to pick up new env. */
export function recreateService(opts: RecreateServiceOptions): Promise<void> {
  return runCompose(
    ["up", "-d", "--pull", "never", "--force-recreate", opts.service],
    opts,
  );
}

/**
 * Recreate a service in-place after a config change. Used by reconfigure-access
 * to pick up override-file changes without touching other services.
 */
export function restartService(
  composeDir: string,
  service: string,
  onLine?: (line: string) => void,
): Promise<void> {
  return runCompose(
    ["up", "-d", "--pull", "never", "--force-recreate", service],
    {
      composeDir,
      envFile: join(composeDir, ".env"),
      ...(onLine ? { onLine } : {}),
    },
  );
}

/**
 * Read COMPOSE_FILE from `.env` and return the colon-separated file list.
 * Returns null if .env is missing or COMPOSE_FILE isn't set.
 *
 * Why: the installer writes COMPOSE_FILE=docker-compose.yml:traefik.
 * override.yml when a TLS override is generated. If runCompose passes
 * an explicit `-f docker-compose.yml` (and only that), docker compose
 * IGNORES COMPOSE_FILE — so the override is never loaded and the self-
 * CA / DNS-01 / public-alpn auxiliary services + labels never reach
 * containers. Bug #9 in the post-PR-#62 audit.
 */
function readComposeFiles(envFile: string): string[] | null {
  let text: string;
  try {
    text = readFileSync(envFile, "utf8");
  } catch {
    return null;
  }
  const m = text.match(/^COMPOSE_FILE=(.+)$/m);
  if (!m || !m[1]) return null;
  return m[1].split(":").filter((s) => s.length > 0);
}

/**
 * Build the shared `compose --env-file … -f …` argv prefix. Honors COMPOSE_FILE
 * from .env if set; falls back to the base docker-compose.yml. Without this,
 * the installer's own override is ignored by its own compose invocations.
 */
function composeBaseArgs(opts: ComposeUpOptions): string[] {
  const composeFiles = readComposeFiles(opts.envFile);
  const files: string[] = [];
  if (composeFiles) {
    for (const f of composeFiles) {
      const abs = f.startsWith("/") ? f : join(opts.composeDir, f);
      files.push("-f", abs);
    }
  } else {
    files.push("-f", join(opts.composeDir, "docker-compose.yml"));
  }
  return ["compose", "--env-file", opts.envFile, ...files];
}

function runCompose(
  subcommand: string[],
  opts: ComposeUpOptions,
): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const proc = spawn(
      "docker",
      [...composeBaseArgs(opts), ...subcommand],
      { stdio: ["ignore", "pipe", "pipe"] },
    );

    const forward = (chunk: Buffer): void => {
      const str = chunk.toString();
      for (const line of str.split(/\r?\n/)) {
        if (line) opts.onLine?.(line);
      }
    };
    proc.stdout.on("data", forward);
    proc.stderr.on("data", forward);

    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`docker compose ${subcommand.join(" ")} exited ${String(code)}`));
    });
  });
}
