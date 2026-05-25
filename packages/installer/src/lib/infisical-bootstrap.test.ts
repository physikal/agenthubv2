import { describe, expect, it } from "vitest";
import { classifyInfisicalFailure } from "./infisical-bootstrap.js";

describe("classifyInfisicalFailure", () => {
  it("flags a Postgres password-auth failure with a reset/restore hint", () => {
    const logs = [
      "agenthub-infisical-postgres-1  | FATAL:  password authentication failed for user \"infisical\"",
      "agenthub-infisical-1  | error: connection to database failed",
    ].join("\n");
    const hint = classifyInfisicalFailure(logs);
    expect(hint).not.toBeNull();
    expect(hint).toContain("--reset");
    expect(hint).toContain("agenthub_infisical-pg-data");
    expect(hint).toContain("restore-install");
  });

  it("returns null for logs without a known failure signature", () => {
    expect(
      classifyInfisicalFailure("agenthub-infisical-1 | server started on :8080"),
    ).toBeNull();
  });

  it("returns null for empty logs", () => {
    expect(classifyInfisicalFailure("")).toBeNull();
  });
});
