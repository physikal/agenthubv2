import { chown as fsChown, mkdir as fsMkdir } from "node:fs/promises";
import { dirname, sep } from "node:path";

/**
 * The agent daemon runs as root inside the workspace, but the interactive
 * shell and every coding CLI run as the `coder` user. Anything the agent
 * creates under coder's home must be handed back to coder, or the CLIs can't
 * read or write it — most visibly Claude Code's ~/.claude/.credentials.json,
 * which a root-owned ~/.claude directory silently blocks ("Login interrupted").
 */
export const CODER_UID = 1000;
export const CODER_GID = 1000;

const CODER_HOME = "/home/coder";

/** Injection seam so tests can record chown calls without being root. */
export interface FsPermOps {
  mkdir: (dir: string, options: { recursive: boolean }) => Promise<unknown>;
  chown: (path: string, uid: number, gid: number) => Promise<void>;
}

const defaultOps: FsPermOps = { mkdir: fsMkdir, chown: fsChown };

/**
 * Best-effort chown of `path` to the coder user. Swallows errors: a non-root
 * caller (tests) or an exotic filesystem leaves ownership unchanged, which at
 * worst reproduces the pre-fix behavior rather than crashing the daemon.
 */
export async function chownToCoder(path: string, ops: FsPermOps = defaultOps): Promise<void> {
  try {
    await ops.chown(path, CODER_UID, CODER_GID);
  } catch {
    // non-root or unsupported filesystem — leave ownership as-is
  }
}

/**
 * Create `dir` (recursively) and give it — plus any ancestors below
 * `homeRoot` — to the coder user. A plain `mkdir` from the root agent yields
 * root-owned directories that block the coder-run CLIs from writing into them.
 *
 * `homeRoot` is the boundary the walk stops at (exclusive); it defaults to the
 * coder home and is parameterized only so tests can scope it to a tempdir.
 */
export async function ensureCoderDir(
  dir: string,
  ops: FsPermOps = defaultOps,
  homeRoot: string = CODER_HOME,
): Promise<void> {
  await ops.mkdir(dir, { recursive: true });
  const prefix = homeRoot.endsWith(sep) ? homeRoot : homeRoot + sep;
  let current = dir;
  while (current !== homeRoot && current.startsWith(prefix)) {
    await chownToCoder(current, ops);
    current = dirname(current);
  }
}
