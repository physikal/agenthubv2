import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync } from "node:fs";
import { mkdir as realMkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CODER_GID,
  CODER_UID,
  chownToCoder,
  ensureCoderDir,
  type FsPermOps,
} from "./fs-perms.js";

function recordingOps(): { ops: FsPermOps; chowns: Array<[string, number, number]> } {
  const chowns: Array<[string, number, number]> = [];
  const ops: FsPermOps = {
    mkdir: (dir, options) => realMkdir(dir, options),
    chown: async (path, uid, gid) => {
      chowns.push([path, uid, gid]);
    },
  };
  return { ops, chowns };
}

describe("ensureCoderDir", () => {
  it("creates the directory and chowns it plus ancestors up to the home root", async () => {
    const home = mkdtempSync(join(tmpdir(), "fsperm-"));
    const target = join(home, ".config", "gh");
    const { ops, chowns } = recordingOps();

    await ensureCoderDir(target, ops, home);

    expect(existsSync(target)).toBe(true);
    const paths = chowns.map((c) => c[0]);
    expect(paths).toContain(target);
    expect(paths).toContain(join(home, ".config"));
    expect(paths).not.toContain(home); // stopAt boundary is excluded
    for (const [, uid, gid] of chowns) {
      expect(uid).toBe(CODER_UID);
      expect(gid).toBe(CODER_GID);
    }
  });

  it("still creates the directory when chown fails (non-root caller)", async () => {
    const home = mkdtempSync(join(tmpdir(), "fsperm-"));
    const target = join(home, ".claude");
    const ops: FsPermOps = {
      mkdir: (dir, options) => realMkdir(dir, options),
      chown: async () => {
        throw new Error("EPERM");
      },
    };

    await expect(ensureCoderDir(target, ops, home)).resolves.toBeUndefined();
    expect(existsSync(target)).toBe(true);
  });
});

describe("chownToCoder", () => {
  it("targets the coder uid/gid", async () => {
    const calls: Array<[string, number, number]> = [];
    const ops: FsPermOps = {
      mkdir: async () => undefined,
      chown: async (p, u, g) => {
        calls.push([p, u, g]);
      },
    };

    await chownToCoder("/home/coder/.claude/.credentials.json", ops);

    expect(calls).toEqual([["/home/coder/.claude/.credentials.json", CODER_UID, CODER_GID]]);
  });

  it("swallows chown errors", async () => {
    const ops: FsPermOps = {
      mkdir: async () => undefined,
      chown: async () => {
        throw new Error("EPERM");
      },
    };

    await expect(chownToCoder("/x", ops)).resolves.toBeUndefined();
  });
});
