import { spawn } from "node:child_process";
import { parseBuildkitProgress } from "./buildkit-parse.js";

export function dockerBuildArgs(opts: { tag: string; dockerfile: string; gitSha: string }): string[] {
  return [
    "build", "--progress=plain",
    "--build-arg", `GIT_SHA=${opts.gitSha}`,
    "-f", opts.dockerfile,
    "-t", opts.tag,
    ".",
  ];
}

export interface BuildImageOpts {
  tag: string;
  dockerfile: string;
  gitSha: string;
  cwd: string;
  onProgress?: (p: { current: number; total: number }) => void;
  onLine?: (line: string) => void;
}

/** Run `docker build` with BuildKit plain progress. Resolves on exit 0, rejects
 * with the last lines on non-zero. BuildKit writes progress to stderr. */
export function buildImage(opts: BuildImageOpts): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", dockerBuildArgs(opts), {
      cwd: opts.cwd,
      env: { ...process.env, DOCKER_BUILDKIT: "1" },
    });
    const tail: string[] = [];
    const onChunk = (buf: Buffer): void => {
      for (const line of buf.toString().split("\n")) {
        if (!line) continue;
        tail.push(line);
        if (tail.length > 30) tail.shift();
        opts.onLine?.(line);
        const p = parseBuildkitProgress(line);
        if (p) opts.onProgress?.({ current: p.step, total: p.total });
      }
    };
    child.stdout.on("data", onChunk);
    child.stderr.on("data", onChunk);
    child.on("error", (err) => reject(err));
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`docker build ${opts.tag} failed (exit ${String(code)}):\n${tail.join("\n")}`));
    });
  });
}
