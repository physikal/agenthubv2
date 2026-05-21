import { describe, it, expect } from "vitest";
import { dockerBuildArgs } from "./docker-build.js";

describe("dockerBuildArgs", () => {
  it("builds the plain-progress docker build argv", () => {
    expect(
      dockerBuildArgs({ tag: "agenthubv2-server:local", dockerfile: "docker/Dockerfile.server", gitSha: "abc123" }),
    ).toEqual([
      "build", "--progress=plain",
      "--build-arg", "GIT_SHA=abc123",
      "-f", "docker/Dockerfile.server",
      "-t", "agenthubv2-server:local",
      ".",
    ]);
  });
});
