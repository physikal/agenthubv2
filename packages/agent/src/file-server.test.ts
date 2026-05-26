import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { startFileServer } from "./file-server.js";

const TOKEN = "test-token-abc123";
let server: Server;
let filePath: string;

beforeAll(() => {
  // Create the temp file directly under /tmp (not via mkdtempSync which on
  // macOS resolves to /private/tmp — the ALLOWED_ROOTS check uses /tmp).
  // We randomise the name to avoid collisions between parallel test runs.
  const rand = Math.random().toString(36).slice(2);
  filePath = join("/tmp", `fs-test-${rand}.txt`);
  writeFileSync(filePath, "hi there");
  server = startFileServer(TOKEN);
});

afterAll(() => {
  server.close();
  try {
    unlinkSync(filePath);
  } catch {
    // best-effort cleanup
  }
});

const url = (p: string) => `http://127.0.0.1:9877${p}`;

describe("file server auth", () => {
  it("401 without the token header", async () => {
    const r = await fetch(url(filePath));
    expect(r.status).toBe(401);
  });

  it("401 with a wrong token", async () => {
    const r = await fetch(url(filePath), {
      headers: { "X-Agent-Token": "nope" },
    });
    expect(r.status).toBe(401);
  });

  it("200 with the correct token for an allowed file", async () => {
    const r = await fetch(url(filePath), {
      headers: { "X-Agent-Token": TOKEN },
    });
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("hi there");
  });

  it("404 with the correct token for a path outside the roots", async () => {
    const r = await fetch(url("/etc/hostname"), {
      headers: { "X-Agent-Token": TOKEN },
    });
    expect(r.status).toBe(404);
  });
});
