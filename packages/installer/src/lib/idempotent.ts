import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { InstallConfig } from "./config.js";

/**
 * Idempotent re-install + reset logic.
 *
 * The bug this guards against: docker-compose named volumes survive a
 * re-install. Postgres ignores POSTGRES_PASSWORD once its data dir exists, so
 * minting fresh INFISICAL_DB_PASSWORD (etc.) on a re-run against a persistent
 * `agenthub_infisical-pg-data` volume leaves Infisical unable to authenticate —
 * it never reaches `/api/status`, and the installer dies on an opaque 180s
 * timeout. The same hazard applies to the Infisical encryption key + SQLite
 * data behind `agenthub_agenthub-data`.
 *
 * Two defenses, both implemented as pure functions here:
 *   1. Reuse — when `compose/.env` already exists, carry its secrets forward
 *      so a re-install stays consistent with the on-disk volumes.
 *   2. Refuse — when data volumes exist but `.env` is gone (so reuse can't
 *      recover the secrets), refuse with actionable guidance instead of
 *      hanging. `--reset` (AGENTHUB_RESET=1) overrides by wiping the volumes.
 */

/** docker-compose project name (from `name: agenthub` in docker-compose.yml). */
export const COMPOSE_PROJECT = "agenthub";

/** Compose-project volumes that hold load-bearing state (project name: agenthub). */
export const DATA_VOLUMES = [
  "agenthub_infisical-pg-data",
  "agenthub_agenthub-data",
] as const;

/**
 * Secret fields that are bound to persistent volumes or an already-bootstrapped
 * Infisical instance. When an existing `.env` carries a non-empty value, it
 * must win over the freshly-generated one — regenerating these is exactly what
 * breaks a re-install.
 */
const ALWAYS_REUSE: ReadonlyArray<readonly [string, StringSecretField]> = [
  ["INFISICAL_DB_PASSWORD", "infisicalDbPassword"],
  ["INFISICAL_REDIS_PASSWORD", "infisicalRedisPassword"],
  ["INFISICAL_ENCRYPTION_KEY", "infisicalEncryptionKey"],
  ["INFISICAL_AUTH_SECRET", "infisicalAuthSecret"],
  ["INFISICAL_PROJECT_ID", "infisicalProjectId"],
  ["INFISICAL_CLIENT_ID", "infisicalClientId"],
  ["INFISICAL_CLIENT_SECRET", "infisicalClientSecret"],
  ["INFISICAL_ADMIN_EMAIL", "infisicalAdminEmail"],
  ["INFISICAL_ADMIN_PASSWORD", "infisicalAdminPassword"],
];

/**
 * Secret fields where an explicit operator choice wins, but an existing value
 * fills a blank — so a re-install that doesn't restate the admin password
 * keeps the login it already seeded rather than silently rotating it.
 */
const FILL_BLANK_REUSE: ReadonlyArray<readonly [string, StringSecretField]> = [
  ["AGENTHUB_ADMIN_PASSWORD", "adminPassword"],
];

type StringSecretField =
  | "infisicalDbPassword"
  | "infisicalRedisPassword"
  | "infisicalEncryptionKey"
  | "infisicalAuthSecret"
  | "infisicalProjectId"
  | "infisicalClientId"
  | "infisicalClientSecret"
  | "infisicalAdminEmail"
  | "infisicalAdminPassword"
  | "adminPassword";

/** Parse a docker `.env` file body into a key→value map. */
export function parseEnvText(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    if (!key) continue;
    out[key] = line.slice(eq + 1);
  }
  return out;
}

/** Read + parse `compose/.env`; null when it doesn't exist or can't be read. */
export function loadExistingEnv(composeDir: string): Record<string, string> | null {
  const path = join(composeDir, ".env");
  if (!existsSync(path)) return null;
  try {
    return parseEnvText(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Overlay secrets from an existing `.env` onto a freshly-generated config.
 *
 * Returns the merged config plus the list of env keys actually reused, so the
 * caller can narrate what happened. A null `existing` (fresh install) is a
 * no-op.
 */
export function reuseExistingSecrets(
  cfg: InstallConfig,
  existing: Record<string, string> | null,
): { cfg: InstallConfig; reused: string[] } {
  if (!existing) return { cfg, reused: [] };
  const next = { ...cfg };
  const reused: string[] = [];

  for (const [envKey, field] of ALWAYS_REUSE) {
    const value = existing[envKey];
    if (value && next[field] !== value) {
      next[field] = value;
      reused.push(envKey);
    }
  }
  for (const [envKey, field] of FILL_BLANK_REUSE) {
    const value = existing[envKey];
    if (value && !next[field]) {
      next[field] = value;
      reused.push(envKey);
    }
  }
  return { cfg: next, reused };
}

/** True when the operator asked to wipe existing data and start fresh. */
export function resetRequested(env: NodeJS.ProcessEnv): boolean {
  const v = (env["AGENTHUB_RESET"] ?? "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}

export type PreflightAction =
  | { kind: "proceed" }
  | { kind: "reset" }
  | { kind: "refuse"; message: string };

export interface PreflightInput {
  reset: boolean;
  hasExistingEnv: boolean;
  /** Subset of DATA_VOLUMES found in the local Docker volume store. */
  dataVolumes: string[];
}

/**
 * Decide how the installer should treat the current on-disk state:
 *   - reset requested → wipe volumes, then a clean install.
 *   - existing `.env` → proceed; reuseExistingSecrets keeps volumes consistent.
 *   - data volumes but no `.env` → refuse (secrets are unrecoverable; a fresh
 *     mint would hang on Infisical's Postgres auth).
 *   - nothing → proceed (genuinely fresh).
 */
export function decidePreflight(input: PreflightInput): PreflightAction {
  if (input.reset) return { kind: "reset" };
  if (input.hasExistingEnv) return { kind: "proceed" };
  if (input.dataVolumes.length > 0) {
    return { kind: "refuse", message: refuseMessage(input.dataVolumes) };
  }
  return { kind: "proceed" };
}

function refuseMessage(dataVolumes: string[]): string {
  return [
    `Found existing AgentHub data volume(s) — ${dataVolumes.join(", ")} — but no`,
    "compose/.env to recover their secrets from. Re-installing now would mint fresh",
    "secrets that can't match the existing Infisical Postgres, and the install would",
    "hang waiting for Infisical to become ready.",
    "",
    "Pick one:",
    "  • Recover: restore your previous compose/.env (or run `agenthub restore-install`)",
    "    and re-run the installer.",
    "  • Start fresh (DESTROYS all existing data — DB, Infisical secrets, certs):",
    "    re-run with --reset  (or set AGENTHUB_RESET=1).",
  ].join("\n");
}
