import { describe, it, expect } from "vitest";
import { requiredRegistryImages } from "./compose.js";

describe("requiredRegistryImages", () => {
  it("keeps registry-backed images and drops locally-built :local tags", () => {
    const images = [
      "traefik:v3.6",
      "postgres:16-alpine",
      "redis:7-alpine",
      "infisical/infisical:latest-postgres",
      "agenthubv2-server:local",
    ];
    expect(requiredRegistryImages(images)).toEqual([
      "traefik:v3.6",
      "postgres:16-alpine",
      "redis:7-alpine",
      "infisical/infisical:latest-postgres",
    ]);
  });

  it("keeps a published agenthub server image (registry-backed, not :local)", () => {
    expect(requiredRegistryImages(["ghcr.io/physikal/agenthubv2-server:latest"])).toEqual([
      "ghcr.io/physikal/agenthubv2-server:latest",
    ]);
  });

  it("trims whitespace and ignores blank lines from compose output", () => {
    expect(requiredRegistryImages(["", "  traefik:v3.6  ", "agenthubv2-updater:local", "   "])).toEqual([
      "traefik:v3.6",
    ]);
  });
});
