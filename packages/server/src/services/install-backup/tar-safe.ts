import { execFileSync } from "node:child_process";

const ALLOWED_NAMES = new Set(["manifest.json", "env", "agenthub.db", "infisical.sql"]);

/**
 * Pre-flight a restore tarball: list its members with `tar -tvzf` and refuse
 * the archive unless every entry is a plain regular file whose normalized name
 * is one of the four expected bundle files. Blocks symlink, hardlink,
 * directory-escape, and unexpected-file payloads before any extraction touches
 * the filesystem — critical because the restore runs in a container that mounts
 * docker.sock + /repo (rw).
 *
 * @param bundlePath absolute path to the .tar.gz
 * @param namesOverride test seam: when provided, validate these names instead
 *   of reading the archive (skips the per-entry type check).
 */
export function assertSafeTarEntries(bundlePath: string, namesOverride?: string[]): void {
  if (namesOverride) {
    for (const name of namesOverride) assertSafeName(name);
    return;
  }
  const listing = execFileSync("tar", ["-tvzf", bundlePath], { encoding: "utf8" });
  for (const rawLine of listing.split("\n")) {
    const line = rawLine.trimEnd();
    if (!line.trim()) continue;
    // The first char of the mode string is the entry type — stable across GNU
    // and BSD tar: '-' regular file, 'd' dir, 'l' symlink, 'h' hardlink, etc.
    const typeFlag = line[0];
    if (typeFlag !== "-") {
      throw new Error(`unsafe tar entry (type '${typeFlag ?? "?"}'): ${line}`);
    }
    // Defensive: GNU/BSD render links as "name -> target".
    if (line.includes(" -> ")) {
      throw new Error(`unsafe tar entry (link): ${line}`);
    }
    // Name is the last whitespace-separated token. The four expected names have
    // no spaces; any spaced/unexpected name fails the allow-list in assertSafeName.
    // Avoids parsing the column layout, which differs between GNU and BSD tar.
    const name = (line.split(/\s+/).pop() ?? "").replace(/^\.\//, "");
    assertSafeName(name);
  }
}

function assertSafeName(name: string): void {
  const normalized = name.replace(/^\.\//, "");
  if (normalized === "" || normalized.startsWith("/") || normalized.split("/").includes("..")) {
    throw new Error(`unsafe tar entry path: ${name}`);
  }
  if (!ALLOWED_NAMES.has(normalized)) {
    throw new Error(`unexpected tar entry: ${name}`);
  }
}
