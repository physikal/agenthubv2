import { describe, it, expect } from "vitest";
import { parseBuildkitProgress } from "./buildkit-parse.js";

describe("parseBuildkitProgress", () => {
  it("parses a numbered build step", () => {
    expect(parseBuildkitProgress("#12 [ 7/15] RUN pnpm install")).toEqual({ step: 7, total: 15 });
  });
  it("parses a stage-named step", () => {
    expect(parseBuildkitProgress("#8 [deps 4/9] COPY . .")).toEqual({ step: 4, total: 9 });
  });
  it("ignores lines without an [x/y] marker", () => {
    expect(parseBuildkitProgress("#3 resolve docker.io/library/node:22-slim")).toBeNull();
    expect(parseBuildkitProgress("=> writing image sha256:abcd")).toBeNull();
    expect(parseBuildkitProgress("")).toBeNull();
  });
});
