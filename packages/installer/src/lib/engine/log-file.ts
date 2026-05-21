import { appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface InstallLog {
  path: string;
  append(taskId: string, line: string): void;
  tail(taskId: string, n?: number): string[];
}

export function openInstallLog(): InstallLog {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const path = join(tmpdir(), `agenthub-install-${stamp}.log`);
  const rings = new Map<string, string[]>();
  const KEEP = 60;
  return {
    path,
    append(taskId, line) {
      appendFileSync(path, `[${taskId}] ${line}\n`);
      const ring = rings.get(taskId) ?? [];
      ring.push(line);
      if (ring.length > KEEP) ring.splice(0, ring.length - KEEP);
      rings.set(taskId, ring);
    },
    tail(taskId, n = 20) {
      const ring = rings.get(taskId) ?? [];
      return ring.slice(-n);
    },
  };
}
