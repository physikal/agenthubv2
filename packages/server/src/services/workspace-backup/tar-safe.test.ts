import { describe, it, expect } from "vitest";
import { assertSafeWorkspaceTarListing } from "./tar-safe.js";

const reg = (name: string) => `-rw-r--r-- 0 user group 10 2026-05-25 00:00 ${name}`;
const dir = (name: string) => `drwxr-xr-x 0 user group 0 2026-05-25 00:00 ${name}`;
const sym = (name: string, target: string) =>
  `lrwxrwxrwx 0 user group 0 2026-05-25 00:00 ${name} -> ${target}`;

describe("assertSafeWorkspaceTarListing", () => {
  it("accepts regular files, dirs, and in-tree relative symlinks", () => {
    const listing = [
      dir("./"),
      reg("./.bashrc"),
      dir("./node_modules/.bin"),
      sym("./node_modules/.bin/vite", "../vite/bin/vite.js"),
      reg("./project/index.ts"),
    ].join("\n");
    expect(() => assertSafeWorkspaceTarListing(listing)).not.toThrow();
  });

  it("rejects an absolute entry path", () => {
    expect(() => assertSafeWorkspaceTarListing(reg("/etc/cron.d/evil"))).toThrow(/unsafe/i);
  });

  it("rejects a parent-escaping entry path", () => {
    expect(() => assertSafeWorkspaceTarListing(reg("../../etc/evil"))).toThrow(/unsafe/i);
  });

  it("rejects a symlink with an absolute target", () => {
    expect(() => assertSafeWorkspaceTarListing(sym("./x", "/etc/passwd"))).toThrow(/unsafe/i);
  });

  it("rejects a symlink whose relative target escapes the root", () => {
    expect(() =>
      assertSafeWorkspaceTarListing(sym("./a/b", "../../../../etc/passwd")),
    ).toThrow(/unsafe/i);
  });

  it("rejects a parent-escaping path that contains spaces", () => {
    expect(() => assertSafeWorkspaceTarListing(reg("../../etc/evil payload"))).toThrow(/unsafe/i);
  });

  it("accepts a legitimate filename containing spaces", () => {
    expect(() => assertSafeWorkspaceTarListing(reg("My Project/main.ts"))).not.toThrow();
  });
});
