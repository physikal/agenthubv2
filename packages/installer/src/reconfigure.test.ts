import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { upsertEnvVars } from "./reconfigure.js";

describe("upsertEnvVars", () => {
  let tmp: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "agenthub-reconfigure-test-"));
  });
  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it("adds COMPOSE_FILE when .env doesn't have it (public mode reconfigure)", () => {
    writeFileSync(join(tmp, ".env"), "DOMAIN=agenthub-test.example.com\nTLS_EMAIL=\n");
    upsertEnvVars(tmp, {
      COMPOSE_FILE: "docker-compose.yml:traefik.override.yml",
    });
    const text = readFileSync(join(tmp, ".env"), "utf8");
    expect(text).toContain("DOMAIN=agenthub-test.example.com");
    expect(text).toContain(
      "COMPOSE_FILE=docker-compose.yml:traefik.override.yml",
    );
  });

  it("replaces an existing COMPOSE_FILE without duplicating it", () => {
    writeFileSync(
      join(tmp, ".env"),
      "DOMAIN=foo.com\nCOMPOSE_FILE=docker-compose.yml\n",
    );
    upsertEnvVars(tmp, {
      COMPOSE_FILE: "docker-compose.yml:traefik.override.yml",
    });
    const text = readFileSync(join(tmp, ".env"), "utf8");
    const matches = text.match(/^COMPOSE_FILE=/gm) ?? [];
    expect(matches).toHaveLength(1);
    expect(text).toContain(
      "COMPOSE_FILE=docker-compose.yml:traefik.override.yml",
    );
  });

  it("merges DNS env vars alongside COMPOSE_FILE (public + dns-01 reconfigure)", () => {
    writeFileSync(join(tmp, ".env"), "DOMAIN=foo.com\n");
    upsertEnvVars(tmp, {
      COMPOSE_FILE: "docker-compose.yml:traefik.override.yml",
      CF_DNS_API_TOKEN: "secret-123",
    });
    const text = readFileSync(join(tmp, ".env"), "utf8");
    expect(text).toContain(
      "COMPOSE_FILE=docker-compose.yml:traefik.override.yml",
    );
    expect(text).toContain("CF_DNS_API_TOKEN=secret-123");
    expect(text).toContain("DOMAIN=foo.com");
  });

  it("creates .env if missing (defensive — installs always have one)", () => {
    upsertEnvVars(tmp, {
      COMPOSE_FILE: "docker-compose.yml:traefik.override.yml",
    });
    const text = readFileSync(join(tmp, ".env"), "utf8");
    expect(text).toContain(
      "COMPOSE_FILE=docker-compose.yml:traefik.override.yml",
    );
  });

  it("rejects env values containing newlines", () => {
    writeFileSync(join(tmp, ".env"), "EXISTING=1\n");
    expect(() =>
      upsertEnvVars(tmp, { CF_DNS_API_TOKEN: "x\nWORKSPACE_IMAGE=evil:latest" }),
    ).toThrow(/newline|invalid/i);
  });

  it("writes a normal value unchanged", () => {
    writeFileSync(join(tmp, ".env"), "EXISTING=1\n");
    upsertEnvVars(tmp, { FOO: "bar" });
    expect(readFileSync(join(tmp, ".env"), "utf8")).toContain("FOO=bar");
  });

  it("rejects an env key with regex metacharacters", () => {
    const dir = mkdtempSync(join(tmpdir(), "env-"));
    writeFileSync(join(dir, ".env"), "EXISTING=1\n");
    expect(() => upsertEnvVars(dir, { "BAD.KEY": "x" })).toThrow(/invalid env key/i);
  });
});
