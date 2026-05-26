import { describe, it, expect, beforeAll } from "vitest";
import { mkdtempSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { assertSafeTarEntries } from "./tar-safe.js";

describe("assertSafeTarEntries", () => {
  let dir: string;
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "tarsafe-")); });

  // Build a tarball from an EXPLICIT member list (matches how the real bundler
  // creates archives: `tar -C dir -czf out <files...>` — no `.` dir entry).
  function tarball(name: string, members: string[], build: (work: string) => void): string {
    const work = mkdtempSync(join(dir, "work-"));
    build(work);
    const out = join(dir, name);
    execFileSync("tar", ["-czf", out, "-C", work, ...members]);
    return out;
  }

  it("accepts a bundle of the four expected plain files", () => {
    const members = ["manifest.json", "env", "agenthub.db", "infisical.sql"];
    const t = tarball("ok.tgz", members, (w) => {
      for (const f of members) writeFileSync(join(w, f), "x");
    });
    expect(() => assertSafeTarEntries(t)).not.toThrow();
  });

  it("rejects a bundle containing a symlink member", () => {
    const t = tarball("evil.tgz", ["manifest.json", "evil"], (w) => {
      writeFileSync(join(w, "manifest.json"), "x");
      symlinkSync("/repo/compose", join(w, "evil"));
    });
    expect(() => assertSafeTarEntries(t)).toThrow(/unsafe|link|unexpected/i);
  });

  it("rejects an unexpected extra file", () => {
    const t = tarball("extra.tgz", ["manifest.json", "rogue.sh"], (w) => {
      writeFileSync(join(w, "manifest.json"), "x");
      writeFileSync(join(w, "rogue.sh"), "x");
    });
    expect(() => assertSafeTarEntries(t)).toThrow(/unexpected/i);
  });

  it("rejects a parent-traversal / absolute name via the name predicate", () => {
    expect(() => assertSafeTarEntries("unused", ["../escape"])).toThrow(/unsafe|unexpected/i);
    expect(() => assertSafeTarEntries("unused", ["/etc/passwd"])).toThrow(/unsafe|unexpected/i);
  });
});
