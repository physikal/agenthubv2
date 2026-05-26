import { posix } from "node:path";

/**
 * Validate the `tar -tv` listing of a workspace bundle before extraction.
 * Workspace home dirs legitimately contain relative symlinks (e.g.
 * node_modules/.bin → ../pkg/cli.js), so symlinks are NOT rejected wholesale.
 * We reject only escape vectors: an entry whose path is absolute or escapes the
 * archive root, and a symlink whose target — resolved against the link's own
 * directory — is absolute or escapes the root. Hardlinks reference an existing
 * in-archive member and cannot escape, so they need no target check.
 *
 * Defense-in-depth: the extract sidecar is `--network none` and mounts only the
 * user's own volume (rw) + the data volume (ro), so this guards against a future
 * mount/network change rather than a live host-escape.
 */
export function assertSafeWorkspaceTarListing(listing: string): void {
  for (const rawLine of listing.split("\n")) {
    const line = rawLine.trimEnd();
    if (!line.trim()) continue;
    const typeFlag = line[0];
    const arrowIdx = line.indexOf(" -> ");
    const left = arrowIdx >= 0 ? line.slice(0, arrowIdx) : line;
    const target = arrowIdx >= 0 ? line.slice(arrowIdx + 4).trim() : "";
    // Name is everything after the "HH:MM" time field — handles paths with
    // spaces. (`tar -tv` always renders a HH:MM time for recent entries.)
    const timeMatch = /\d{1,2}:\d{2}(?::\d{2})?\s+(.+)$/.exec(left);
    const name = (timeMatch?.[1] ?? left.split(/\s+/).pop() ?? "").replace(/^\.\//, "");

    if (name.startsWith("/") || escapesRoot(name)) {
      throw new Error(`unsafe workspace tar entry path: ${name}`);
    }
    if (typeFlag === "l" && target !== "") {
      if (target.startsWith("/")) {
        throw new Error(`unsafe workspace symlink target (absolute): ${name} -> ${target}`);
      }
      const resolved = posix.normalize(posix.join(posix.dirname(name), target));
      if (escapesRoot(resolved)) {
        throw new Error(`unsafe workspace symlink target (escapes root): ${name} -> ${target}`);
      }
    }
  }
}

function escapesRoot(p: string): boolean {
  const norm = posix.normalize(p.replace(/^\.\//, ""));
  return norm === ".." || norm.startsWith("../") || norm.startsWith("/");
}
