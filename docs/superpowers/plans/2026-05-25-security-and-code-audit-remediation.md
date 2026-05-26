# Security & Code Audit Remediation — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remediate every finding from the 2026-05-25 security & code audit of AgentHub v2 (`main` @ `628ff01`) — security vulns, dependency CVEs, and code-quality debt — without regressing functionality.

**Architecture:** Five phased PRs, ordered low-risk → high-risk and foundation → refactor. Each phase is independently shippable and VM-validated before merge. Security logic fixes land first (unit-testable on the dev Mac); the multi-tenant network change and dependency bumps land next (require Proxmox VM validation); linter foundation and large refactors land last (so they lint/refactor the now-stable code).

**Tech Stack:** TypeScript monorepo — `packages/server` (Hono + Drizzle/better-sqlite3), `packages/agent` (Node daemon + ws), `packages/web` (React 19 + Vite), `packages/installer` (Ink TUI), Docker provisioner via dockerode, Infisical for secrets. Test runner: vitest. Toolchain: Node ≥22, pnpm 10.12.1.

**Environment rule (load-bearing):** Functional/smoke testing happens on a Proxmox VM, never the dev Mac. The dev Mac is for static checks (`pnpm typecheck`, `pnpm test`, `pnpm audit`) and code edits only. Every phase that changes runtime behavior ends with an explicit **VM-VALIDATION CHECKPOINT** the operator runs before merge.

---

## Finding → Task Ledger (the "nothing forgotten" checklist)

Tick each box only when its task's tests pass AND (for runtime changes) the VM checkpoint is green.

**Phase 1 — Server-logic security fixes (PR 1, unit-testable here)**
- [ ] F-M1 — `mustChangePassword` enforced server-side (Task 1)
- [ ] F-M2 — Dokploy hosting `verify()` routed through SSRF guard (Task 2)
- [ ] F-M3 — restore encryption-key-mismatch conflict actually fires (Task 3)
- [ ] F-H2 — install-restore tar extraction hardened (entry-type filtering) (Task 4)
- [ ] F-L2 — workspace-restore sidecar tar hardened (Task 5)
- [ ] F-L1 — `.env` line injection blocked in `upsertEnvVars` (Task 6)
- [ ] F-L3 — `AGENT_TOKEN` compared in constant time (Task 7)
- [ ] F-M4 — CSRF double-submit token for state-changing requests (Task 7b)

**Phase 2 — Multi-tenant network isolation + agent port auth (PR 2, VM-required)**
- [ ] F-H1a — per-session Docker network; workspaces can't reach each other (Task 8)
- [ ] F-H1b — agent file server (`:9877`) requires `AGENT_TOKEN` (Task 9)
- [ ] F-H1c — ttyd basic-auth credential = `AGENT_TOKEN`; proxy presents it (Task 10)

**Phase 3 — Dependency upgrades (PR 3, VM-required)**
- [ ] F-H3 — bump `hono` + `@hono/node-server` (closes reachable serveStatic file-access) (Task 11)
- [ ] F-DEP — bump `react-router-dom`, `ws`, `@infisical/sdk`, `vitest`, `drizzle-orm`, others; re-audit (Task 12)

**Phase 4 — Linter/formatter foundation + small quality fixes (PR 4)**
- [ ] F-Q1 — wire up `oxlint` + `oxfmt`, add per-package `lint`/`format` scripts, zero-warning baseline (Task 13)
- [ ] F-Q6 — fix genuinely-swallowed errors (Admin.tsx, destroyDeployment) (Task 14)
- [ ] F-Q7a — remove `reconfigure-tls` deprecated alias + stale docs (Task 15)
- [ ] F-Q4-lines — fix long lines / `.ts`-vs-`.js` import drift the linter flags (Task 16)

**Phase 5 — Structural refactors (PR 5)**
- [ ] F-Q5 — hand-rolled `parseInfraConfig` replaces 40+ unguarded `JSON.parse(...) as T` (Task 17)
- [ ] F-Q3 — DeploymentDriver interface; remove repeated provider if/else chains (Task 18)
- [ ] F-Q2a — split `deployer.ts` `deploy()` (~402 lines) into per-driver units (Task 19)
- [ ] F-Q2b — split `session-manager.ts` `provisionAndStart()` (~296 lines) (Task 20)
- [ ] F-Q2c — split `mcp-deploy.ts` `handleToolCall()` (~261 lines) (Task 21)
- [ ] F-Q2d — split `web/Integrations.tsx` (960 lines) + `installer/app.tsx` (731 lines) (Task 22)
- [ ] F-Q2e — `runInfisicalBootstrap` / `generateCompose` → options objects (≤5 params) (Task 23)
- [ ] F-Q4-imports — Node subpath imports replace 207 relative `../` imports (Task 24)

---

## File Structure (what changes, and why)

**Phase 1**
- `packages/server/src/middleware/auth.ts` — add `mustChangePassword` to `AuthUser` + `authMiddleware` select; export new `requirePasswordChanged` middleware.
- `packages/server/src/index.ts` — mount `requirePasswordChanged` on `/api/*` after the auth wrapper.
- `packages/server/src/routes/auth.test.ts` — extend with server-side enforcement tests.
- `packages/server/src/services/providers/dokploy-hosting.ts` — call `assertSafeProviderUrl` before both fetches.
- `packages/server/src/services/install-backup/conflict.ts` — fire `encryption-key-mismatch` independent of `secretCount`.
- `packages/server/src/services/install-backup/conflict.test.ts` — cover the new condition.
- `packages/server/src/services/install-backup/restorer.ts` + new `tar-safe.ts` — entry-type-filtered extraction.
- `packages/server/src/services/workspace-backup/restorer.ts` — reuse `tar-safe` filtering.
- `packages/installer/src/reconfigure.ts` — sanitize values in `upsertEnvVars`.
- `packages/agent/src/ws-server.ts` — constant-time token compare (shared helper `packages/agent/src/auth/safe-compare.ts`).

**Phase 2**
- `packages/server/src/services/provisioner/docker.ts` — per-session network create/connect/teardown; `status()`/`waitForIp()` read the per-session network.
- `packages/server/src/services/provisioner/types.ts` — extend `WorkspaceRef` with `network`.
- `packages/agent/src/file-server.ts` — require `AGENT_TOKEN` (query param / header), constant-time compare.
- `docker/agent-workspace-entrypoint.sh` — ttyd `-c agenthub:${AGENT_TOKEN}`.
- `packages/server/src/ws/terminal-proxy.ts` — send `Authorization: Basic` on the outbound ttyd WS and the real AuthToken frame.

**Phase 3** — `package.json` files + `pnpm-lock.yaml` only (plus any small API-compat shims the upgrades force).

**Phase 4** — `.oxlintrc.json` (root), per-package `package.json` scripts, `compose`/CLI dead-code removal, doc edits.

**Phase 5** — new `packages/server/src/services/deployers/driver.ts` (+ per-provider driver files), `packages/server/src/services/infra-config.ts` (`parseInfraConfig`), `imports` maps in each `package.json`, component splits under `packages/web/src/pages/integrations/` and `packages/installer/src/components/`.

---

# Phase 1 — Server-logic security fixes

> PR title: `fix(security): server-side password-change gate, SSRF guard, restore + tar hardening`. All tasks unit-testable on the dev Mac. Run `pnpm --filter @agenthub/server exec vitest run <file>` per task and `pnpm typecheck` before the PR.

### Task 1: Enforce `mustChangePassword` server-side (F-M1)

**Files:**
- Modify: `packages/server/src/middleware/auth.ts`
- Modify: `packages/server/src/index.ts:171` (mount new middleware)
- Test: `packages/server/src/routes/auth.test.ts`

**Context:** `users.must_change_password` (schema field `mustChangePassword`, boolean) is set on the seeded admin. Today only the React app gates on it; the API does not. `/api/auth/*` mounts at `index.ts:106` (before the global auth wrapper at 167), so it is naturally exempt; the new gate mounts on `/api/*` after line 171 and covers only sessions/infra/integrations/packages/deploy/admin.

- [ ] **Step 1: Write the failing test**

Add to `packages/server/src/routes/auth.test.ts` (this suite already boots the app with a seeded admin via `AGENTHUB_ADMIN_PASSWORD` — mirror its existing login helper):

```ts
it("blocks protected API calls until password is changed, allows auth endpoints", async () => {
  // login as the must-change admin → get cookie
  const login = await app.request("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "admin", password: ADMIN_PW }),
  });
  expect(login.status).toBe(200);
  expect((await login.json()).mustChangePassword).toBe(true);
  const cookie = login.headers.get("set-cookie")!.split(";")[0];

  // a protected route is refused with 403 + machine-readable code
  const sessions = await app.request("/api/sessions", { headers: { cookie } });
  expect(sessions.status).toBe(403);
  expect((await sessions.json()).error).toMatch(/password change required/i);

  // /me and change-password still work
  const me = await app.request("/api/auth/me", { headers: { cookie } });
  expect(me.status).toBe(200);

  const change = await app.request("/api/auth/change-password", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ currentPassword: ADMIN_PW, newPassword: "newpw-123456" }),
  });
  expect(change.status).toBe(200);

  // after change, the protected route works
  const sessions2 = await app.request("/api/sessions", { headers: { cookie } });
  expect(sessions2.status).toBe(200);
});
```

- [ ] **Step 2: Run it, verify it fails**

Run: `pnpm --filter @agenthub/server exec vitest run src/routes/auth.test.ts -t "blocks protected API"`
Expected: FAIL — `/api/sessions` returns 200 (no gate yet).

- [ ] **Step 3: Add the flag to `AuthUser` + `authMiddleware`, and the gate middleware**

In `packages/server/src/middleware/auth.ts`, extend the interface:

```ts
export interface AuthUser {
  id: string;
  username: string;
  role: string;
  mustChangePassword: boolean;
}
```

In `authMiddleware`, add the column to the select and the context:

```ts
    .select({
      token: schema.sessionTokens.token,
      userId: schema.sessionTokens.userId,
      expiresAt: schema.sessionTokens.expiresAt,
      username: schema.users.username,
      role: schema.users.role,
      mustChangePassword: schema.users.mustChangePassword,
    })
```
```ts
  c.set("user", {
    id: row.userId,
    username: row.username,
    role: row.role,
    mustChangePassword: row.mustChangePassword,
  });
```

Do the same for `authenticateToken` (add `mustChangePassword: schema.users.mustChangePassword` to its select and `mustChangePassword: row.mustChangePassword` to its return). In `agentAuthMiddleware` set `mustChangePassword: false` in the `c.set("user", …)` call (agent flows are never gated).

Append the new middleware at the end of the file:

```ts
/**
 * Refuse protected API access while the user still owes a first-login
 * password change. Mounted on `/api/*` AFTER `authMiddleware`. `/api/auth/*`
 * (login/logout/me/change-password) is mounted earlier and is exempt.
 */
export const requirePasswordChanged = createMiddleware<{
  Variables: { user: AuthUser };
}>(async (c, next) => {
  if (c.get("user")?.mustChangePassword) {
    return c.json({ error: "password change required" }, 403);
  }
  await next();
});
```

- [ ] **Step 4: Mount it in `index.ts`**

Immediately after the global auth wrapper block ending at `index.ts:171`, add:

```ts
app.use("/api/*", async (c, next) => {
  if (c.req.path.startsWith("/api/agent/")) return next();
  return (requirePasswordChanged as unknown as (c: unknown, next: () => Promise<void>) => Promise<Response | void>)(c, next);
});
```

Add `requirePasswordChanged` to the existing `import { ... } from "./middleware/auth.js"` line.

- [ ] **Step 5: Run the test, verify it passes**

Run: `pnpm --filter @agenthub/server exec vitest run src/routes/auth.test.ts`
Expected: PASS (all auth tests, including the new one).

- [ ] **Step 6: Typecheck (adding a required field to `AuthUser` may surface other construction sites)**

Run: `pnpm --filter @agenthub/server typecheck`
Expected: 0 errors. If a test helper constructs `AuthUser` without the field, add `mustChangePassword: false`.

- [ ] **Step 7: Commit**

```bash
git add packages/server/src/middleware/auth.ts packages/server/src/index.ts packages/server/src/routes/auth.test.ts
git commit -m "fix(auth): enforce mustChangePassword on the server, not just the SPA"
```

---

### Task 2: Route Dokploy hosting `verify()` through the SSRF guard (F-M2)

**Files:**
- Modify: `packages/server/src/services/providers/dokploy-hosting.ts`
- Test: `packages/server/src/services/providers/dokploy-hosting.test.ts` (create)

**Context:** `verify()` fetches `${baseUrl}/api/project.all` and `/api/environment.one` (lines 90, 103) with no SSRF check; `baseUrl` is user-controlled. `assertSafeProviderUrl` (in `services/ssrf-guard.ts`) blocks loopback/link-local (incl. `169.254.169.254`) and throws `BlockedOutboundHostError`.

- [ ] **Step 1: Write the failing test**

Create `packages/server/src/services/providers/dokploy-hosting.test.ts`:

```ts
import { describe, it, expect, vi } from "vitest";
import { DokployHostingProvider } from "./dokploy-hosting.js";

describe("DokployHostingProvider.verify SSRF guard", () => {
  it("refuses a baseUrl that resolves to link-local metadata", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const p = new DokployHostingProvider();
    const res = await p.verify({
      baseUrl: "http://169.254.169.254",
      apiToken: "t", projectId: "p", environmentId: "e",
    });
    expect(res.ok).toBe(false);
    expect(res.issues.join(" ")).toMatch(/blocked|loopback|link-local|refus/i);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
```

- [ ] **Step 2: Run it, verify it fails**

Run: `pnpm --filter @agenthub/server exec vitest run src/services/providers/dokploy-hosting.test.ts`
Expected: FAIL — `fetch` is called / no SSRF rejection.

- [ ] **Step 3: Add the guard call**

In `dokploy-hosting.ts`, add the import:

```ts
import { assertSafeProviderUrl, BlockedOutboundHostError } from "../ssrf-guard.js";
```

Inside `verify()`, immediately after `const headers = { "x-api-key": apiToken } as const;` and before the `try` block's first `fetch`, add a guarded preamble. Replace the start of the `try` block so the guard runs inside it:

```ts
    try {
      try {
        await assertSafeProviderUrl(baseUrl);
      } catch (e) {
        if (e instanceof BlockedOutboundHostError) {
          return { ok: false, issues: [e.message] };
        }
        throw e;
      }

      const tokenProbe = await fetch(`${baseUrl}/api/project.all`, { headers });
```

- [ ] **Step 4: Run the test, verify it passes**

Run: `pnpm --filter @agenthub/server exec vitest run src/services/providers/dokploy-hosting.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/server/src/services/providers/dokploy-hosting.ts packages/server/src/services/providers/dokploy-hosting.test.ts
git commit -m "fix(security): SSRF-guard Dokploy hosting verify() baseUrl fetches"
```

---

### Task 3: Make the restore encryption-key-mismatch conflict fire (F-M3)

**Files:**
- Modify: `packages/server/src/services/install-backup/conflict.ts`
- Test: `packages/server/src/services/install-backup/conflict.test.ts`

**Context:** `computeConflicts` only emits `encryption-key-mismatch` when `secretCount > 0`, but every caller passes `secretCount: 0` (`admin-install-backup.ts:232,290`, `restore-install.js:70`). A swapped `INFISICAL_ENCRYPTION_KEY` in an untrusted bundle is therefore never flagged. Decouple the key check from `secretCount` — compare keys whenever both are known and non-empty.

- [ ] **Step 1: Write the failing test**

Add to `packages/server/src/services/install-backup/conflict.test.ts`:

```ts
it("flags encryption-key-mismatch even when secretCount is 0", () => {
  const report = computeConflicts({
    userCount: 0,
    secretCount: 0,
    activeSessionCount: 0,
    currentEnvEncryptionKey: "current-key-aaaa",
    bundleEnvEncryptionKey: "bundle-key-bbbb",
  });
  expect(report.conflicts.some((c) => c.kind === "encryption-key-mismatch")).toBe(true);
});

it("does not flag mismatch when keys match", () => {
  const report = computeConflicts({
    userCount: 0, secretCount: 0, activeSessionCount: 0,
    currentEnvEncryptionKey: "same-key", bundleEnvEncryptionKey: "same-key",
  });
  expect(report.conflicts.some((c) => c.kind === "encryption-key-mismatch")).toBe(false);
});
```

- [ ] **Step 2: Run it, verify it fails**

Run: `pnpm --filter @agenthub/server exec vitest run src/services/install-backup/conflict.test.ts`
Expected: FAIL — first test gets no mismatch conflict.

- [ ] **Step 3: Change the condition**

In `conflict.ts`, replace the `encryption-key-mismatch` block's guard:

```ts
  if (
    state.currentEnvEncryptionKey !== "" &&
    state.bundleEnvEncryptionKey !== "" &&
    state.currentEnvEncryptionKey !== state.bundleEnvEncryptionKey
  ) {
    conflicts.push({
      kind: "encryption-key-mismatch",
      detail:
        "INFISICAL_ENCRYPTION_KEY in bundle differs from current install. " +
        "Restoring would leave existing Infisical secrets undecryptable and " +
        "replaces all users/admin credentials with the bundle's. " +
        "Use --force only if you trust this bundle's origin.",
    });
  }
```

- [ ] **Step 4: Run the test, verify it passes**

Run: `pnpm --filter @agenthub/server exec vitest run src/services/install-backup/conflict.test.ts`
Expected: PASS (existing `secrets-exist` test still passes — that condition is unchanged).

- [ ] **Step 5: Commit**

```bash
git add packages/server/src/services/install-backup/conflict.ts packages/server/src/services/install-backup/conflict.test.ts
git commit -m "fix(restore): fire encryption-key-mismatch independent of secretCount"
```

---

### Task 4: Harden install-restore tar extraction against symlink/path-traversal (F-H2)

**Files:**
- Create: `packages/server/src/services/install-backup/tar-safe.ts`
- Create: `packages/server/src/services/install-backup/tar-safe.test.ts`
- Modify: `packages/server/src/services/install-backup/restorer.ts:74-106`

**Context:** `extractAndValidate` runs `tar -xzf` with no entry filtering; GNU tar follows symlink members unpacked earlier in the same archive, allowing writes outside the staging dir. The restore container mounts docker.sock + `/repo` rw, so this is host compromise. Only four fixed filenames are ever consumed (`manifest.json`, `env`, `agenthub.db`, `infisical.sql`) — so list entries first and refuse anything that is not a plain regular file with one of those exact names.

- [ ] **Step 1: Write the failing test**

Create `packages/server/src/services/install-backup/tar-safe.test.ts`. It builds two tarballs with system `tar` in a temp dir — one benign, one containing a symlink member — and asserts the validator's verdict:

```ts
import { describe, it, expect, beforeAll } from "vitest";
import { mkdtempSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { assertSafeTarEntries } from "./tar-safe.js";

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
```

- [ ] **Step 2: Run it, verify it fails**

Run: `pnpm --filter @agenthub/server exec vitest run src/services/install-backup/tar-safe.test.ts`
Expected: FAIL — `tar-safe.js` does not exist.

- [ ] **Step 3: Implement `assertSafeTarEntries`**

Create `packages/server/src/services/install-backup/tar-safe.ts`:

```ts
import { execFileSync } from "node:child_process";

const ALLOWED_NAMES = new Set(["manifest.json", "env", "agenthub.db", "infisical.sql"]);

/**
 * Pre-flight a restore tarball: list its members with `tar -tvzf` and refuse
 * the archive unless every entry is a plain regular file (type flag `-`) whose
 * normalized name is one of the four expected bundle files. Blocks symlink,
 * hardlink, directory-escape, and unexpected-file payloads before any
 * extraction touches the filesystem.
 *
 * @param bundlePath absolute path to the .tar.gz
 * @param namesOverride test seam: when provided, validate these names instead
 *   of reading the archive (the type check is skipped).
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
    // Anything but a plain regular file is rejected (symlink escape, dir, device).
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
```

- [ ] **Step 4: Call it before extraction in `restorer.ts`**

In `extractAndValidate`, import and invoke the guard before spawning tar:

```ts
import { assertSafeTarEntries } from "./tar-safe.js";
```
```ts
export async function extractAndValidate(bundlePath: string): Promise<ResolvedBundle> {
  assertSafeTarEntries(bundlePath);
  const stagingDir = mkdtempSync(join(tmpdir(), `restore-staging-${randomUUID()}-`));
  // ... unchanged ...
```

- [ ] **Step 5: Run the test + existing restorer/bundler tests**

Run: `pnpm --filter @agenthub/server exec vitest run src/services/install-backup`
Expected: PASS (tar-safe + existing conflict/bundler/manifest/retention tests).

- [ ] **Step 6: Commit**

```bash
git add packages/server/src/services/install-backup/tar-safe.ts packages/server/src/services/install-backup/tar-safe.test.ts packages/server/src/services/install-backup/restorer.ts
git commit -m "fix(security): reject symlink/traversal members in restore bundles before extraction"
```

---

### Task 5: Harden the workspace-restore tar (F-L2)

**Files:**
- Create: `packages/server/src/services/workspace-backup/tar-safe.ts`
- Create: `packages/server/src/services/workspace-backup/tar-safe.test.ts`
- Modify: `packages/server/src/services/workspace-backup/restorer.ts`

**Context & corrected design (IMPORTANT — differs from the audit's naive "reject symlinks"):** The workspace bundler tars `/home/coder` WITHOUT `-h`, so the archive legitimately contains symlink members, and those symlinks routinely use relative `../` targets (npm/pnpm `node_modules/.bin`, caches). So we must NOT reject symlinks wholesale, nor reject targets merely containing `..` — that would break normal restores. The escape vector to block is: an entry path that is absolute or `..`-escaping, OR a SYMLINK whose target, **resolved against the link's own directory**, escapes the archive root. Hardlinks reference an in-archive member and can't escape. This is LOW/defense-in-depth (the extract sidecar is `--network none`, mounts only the user's own volume rw + the data volume **ro**, and is `--rm`), so it future-proofs against a later mount/network change without breaking today's restores. The server image (Debian, GNU tar 1.34 + zstd) runs the server process and can read the bundle directly from `/data`, so listing needs no sidecar.

- [ ] **Step 1: Write the failing test (pure function over `tar -tv` listing text — no tar/zstd needed).**

Create `packages/server/src/services/workspace-backup/tar-safe.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { assertSafeWorkspaceTarListing } from "./tar-safe.js";

// Hand-written `tar -tv`-style lines (GNU/BSD render the mode string first,
// symlinks as "name -> target"). The function parses text, so no real tar runs.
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
      sym("./node_modules/.bin/vite", "../vite/bin/vite.js"), // resolves in-tree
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
});
```

- [ ] **Step 2: Run it → FAIL.** `pnpm --filter @agenthub/server exec vitest run src/services/workspace-backup/tar-safe.test.ts`

- [ ] **Step 3: Implement `tar-safe.ts` EXACTLY:**
```ts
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
    const name = (left.split(/\s+/).pop() ?? "").replace(/^\.\//, "");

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
```

- [ ] **Step 4: Wire into `restorer.ts`.** Add imports `import { execFileSync } from "node:child_process";` and `import { assertSafeWorkspaceTarListing } from "./tar-safe.js";`. In `restoreWorkspace`, AFTER the `if (!opts.bundlePath.startsWith("/data/"))` guard and BEFORE the extract `docker run`, add:
```ts
  // Pre-flight bundle entries (defense-in-depth) — server image has GNU tar +
  // zstd and can read the bundle directly from /data. Rejects path/symlink
  // escapes before the sidecar extracts. maxBuffer is generous for big listings.
  const listing = execFileSync("tar", ["--zstd", "-tvf", opts.bundlePath], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  assertSafeWorkspaceTarListing(listing);
```
Also add `--no-same-owner` to the extract sidecar's tar command (the line `'zstd -dc "$SIDECAR_DIR/$BUNDLE_FILENAME" | tar x -C /dst --exclude=...'`) → `... | tar x -C /dst --no-same-owner --exclude=...`. Change nothing else.

- [ ] **Step 5: Run tests + typecheck.** `pnpm --filter @agenthub/server exec vitest run src/services/workspace-backup` → PASS; `pnpm --filter @agenthub/server typecheck` → 0 errors. (The new `tar --zstd` call in restorer.ts is exercised on the VM checkpoint, not in unit tests.)

- [ ] **Step 6: Commit**
```bash
git add packages/server/src/services/workspace-backup/tar-safe.ts packages/server/src/services/workspace-backup/tar-safe.test.ts packages/server/src/services/workspace-backup/restorer.ts
git commit -m "fix(security): reject path/symlink escapes in workspace restore bundles

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>"
```

> **VM note:** confirm a real workspace restore (with a bundle that contains legit relative symlinks, e.g. a node project) still succeeds — the guard must not false-reject in-tree symlinks.

---

### Task 6: Block `.env` line injection in `upsertEnvVars` (F-L1)

**Files:**
- Modify: `packages/installer/src/reconfigure.ts:203-222`
- Test: `packages/installer/src/reconfigure.test.ts` (create or extend)

**Context:** `upsertEnvVars` writes `${k}=${v}` verbatim; a value with `\n` injects extra `compose/.env` lines (admin-only, but cheap to close).

- [ ] **Step 1: Write the failing test**

Add to `packages/installer/src/reconfigure.test.ts` (create if absent; it needs a temp `composeDir` with a `.env`):

```ts
it("rejects env values containing newlines", () => {
  const dir = mkdtempSync(join(tmpdir(), "env-"));
  writeFileSync(join(dir, ".env"), "EXISTING=1\n");
  expect(() =>
    upsertEnvVars(dir, { CF_DNS_API_TOKEN: "x\nWORKSPACE_IMAGE=evil:latest" }),
  ).toThrow(/newline|invalid/i);
});
```

- [ ] **Step 2: Run it, verify it fails.** Run: `pnpm --filter @agenthub/installer exec vitest run src/reconfigure.test.ts -t "newlines"` → FAIL (writes the injected line).

- [ ] **Step 3: Add validation at the top of `upsertEnvVars`’s loop body:**

```ts
  for (const [k, v] of Object.entries(vars)) {
    if (/[\r\n]/.test(v)) {
      throw new Error(`invalid env value for ${k}: must not contain newlines`);
    }
    const re = new RegExp(`^${k}=.*$`, "m");
    // ... unchanged ...
```

- [ ] **Step 4: Run the test, verify it passes.** Run: `pnpm --filter @agenthub/installer exec vitest run src/reconfigure.test.ts` → PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/installer/src/reconfigure.ts packages/installer/src/reconfigure.test.ts
git commit -m "fix(installer): reject newline-bearing env values in upsertEnvVars"
```

---

### Task 7: Constant-time `AGENT_TOKEN` comparison (F-L3)

**Files:**
- Create: `packages/agent/src/auth/safe-compare.ts`
- Create: `packages/agent/src/auth/safe-compare.test.ts`
- Modify: `packages/agent/src/ws-server.ts:67`

**Context:** `ws-server.ts` compares `token !== this.authToken` directly. The token is a 122-bit UUID so the timing risk is theoretical, but a constant-time compare is cheap and the same helper is reused by Task 9 (file server).

- [ ] **Step 1: Write the failing test**

Create `packages/agent/src/auth/safe-compare.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { safeEqual } from "./safe-compare.js";

describe("safeEqual", () => {
  it("true for equal strings", () => expect(safeEqual("abc", "abc")).toBe(true));
  it("false for different strings", () => expect(safeEqual("abc", "abd")).toBe(false));
  it("false for different lengths without throwing", () =>
    expect(safeEqual("abc", "abcd")).toBe(false));
  it("false for empty vs empty is true only when both empty", () => {
    expect(safeEqual("", "")).toBe(true);
    expect(safeEqual("", "x")).toBe(false);
  });
});
```

- [ ] **Step 2: Run it, verify it fails.** Run: `pnpm --filter @agenthub/agent exec vitest run src/auth/safe-compare.test.ts` → FAIL (missing module).

- [ ] **Step 3: Implement**

Create `packages/agent/src/auth/safe-compare.ts`:

```ts
import { timingSafeEqual } from "node:crypto";

/** Constant-time string compare. Length mismatch returns false without leaking via early exit. */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) {
    // compare against self to keep the work constant, then return false
    timingSafeEqual(ab, ab);
    return false;
  }
  return timingSafeEqual(ab, bb);
}
```

- [ ] **Step 4: Use it in `ws-server.ts`**

```ts
import { safeEqual } from "./auth/safe-compare.js";
```
```ts
    if (!token || !safeEqual(token, this.authToken)) {
      ws.close(4001, "Unauthorized");
      return;
    }
```

- [ ] **Step 5: Run agent tests.** Run: `pnpm --filter @agenthub/agent exec vitest run` → PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/agent/src/auth/safe-compare.ts packages/agent/src/auth/safe-compare.test.ts packages/agent/src/ws-server.ts
git commit -m "fix(agent): constant-time AGENT_TOKEN comparison"
```

---

### Task 7b: CSRF double-submit token for state-changing requests (F-M4)

**Files:**
- Modify: `packages/server/src/routes/auth.ts` (issue `csrf_token` cookie on login + ensure on `/me`)
- Modify: `packages/server/src/index.ts` (extend the existing CSRF middleware at lines 94-103 with the double-submit check)
- Modify: `packages/web/src/lib/api.ts` (attach `X-CSRF-Token` on mutating requests — in `api()` AND the raw-`fetch` calls)
- Test: `packages/server/src/routes/auth.test.ts` (extend) or a new `csrf.test.ts`

**Context & refined design:** The existing CSRF middleware is inline in `index.ts:94-103` (on `/api/*`, before `/api/auth` mounts at 106); it skips GET/HEAD/OPTIONS + AgentToken, then requires `isOriginAllowed(Origin, Host)`. The weakness is `isOriginAllowed`'s same-host fallback (`origin.ts:45-47`). We ADD a double-submit token **gated on the `session_token` cookie being present** — the only CSRF-vulnerable case. That gating naturally exempts login (no session cookie yet), the GitHub webhook (HMAC, no cookie), and agent requests, so the change is purely additive (no webhook/login regression). Keep the existing `isOriginAllowed` check untouched.

**Approach: DECIDED — double-submit token.** ~98% of installs are LAN-by-IP with no fixed canonical origin, so a pinned-allowlist fits poorly; the token is origin-independent.

- [ ] **Step 1: Failing test.** In `auth.test.ts` (reuse the composed-app + login helper added in Task 1, but include the real CSRF middleware from index.ts ordering, a protected mutating route, and the auth routes): login → response sets BOTH `session_token` and `csrf_token` cookies. Then: (a) `POST` to a protected route with the session cookie but NO `X-CSRF-Token` → 403 `CSRF token missing or invalid`; (b) with `X-CSRF-Token` === the `csrf_token` cookie value → not a CSRF 403 (200/expected); (c) `POST /api/auth/login` (no session cookie) succeeds WITHOUT a CSRF header; (d) a `GET` needs no token. Run → FAIL.

- [ ] **Step 2: Server — issue the cookie.** In `auth.ts`: add `import { randomBytes } ...` is already present. On successful login, after setting `session_token`, also `setCookie(c, "csrf_token", randomBytes(32).toString("hex"), { httpOnly: false, secure: cookieSecureFromPublicUrl(), sameSite: "Lax", path: "/", maxAge: TOKEN_TTL_MS / 1000 })`. In the `GET /me` handler, if `getCookie(c, "csrf_token")` is absent, set a fresh one the same way (so existing 30-day sessions get a token without re-login). Do NOT rotate it when already present.

- [ ] **Step 3: Server — enforce.** In `index.ts`, extend the existing CSRF middleware (lines 94-103). After the `isOriginAllowed` block, add (needs `import { getCookie } from "hono/cookie";`):
```ts
  // Double-submit CSRF: only when the request rides on the session cookie (the
  // CSRF-vulnerable case). Login/logout/webhook/agent carry no session cookie
  // and are naturally exempt.
  if (getCookie(c, "session_token")) {
    const header = c.req.header("X-CSRF-Token");
    const cookie = getCookie(c, "csrf_token");
    if (!cookie || !header || header !== cookie) {
      return c.json({ error: "CSRF token missing or invalid" }, 403);
    }
  }
```

- [ ] **Step 4: Web client.** In `packages/web/src/lib/api.ts` add a `csrfToken()` reader (`/(?:^|;\s*)csrf_token=([^;]+)/` on `document.cookie`, `decodeURIComponent` the match). In `api()`, for non-GET/HEAD methods, set `X-CSRF-Token` on a `Headers` built from `options.headers`. Also add the header to the raw-`fetch` mutating calls in this file: `streamAccessReconfigure` (POST) and `accessTest` (POST). `getHealth` is GET — leave it.

- [ ] **Step 5:** `pnpm --filter @agenthub/server test` + `pnpm --filter @agenthub/server typecheck` + `pnpm --filter @agenthub/web build` + `pnpm --filter @agenthub/web exec tsc --noEmit` → green. **Step 6: Commit** `fix(security): double-submit CSRF token for cookie-authed state-changing requests`.

> **VM note:** verify in the Phase-1 checkpoint that login, mutating actions (create session, save integration, reconfigure access), and logout all still work in a browser — a missing client header would 403 every write. Existing logged-in users get the cookie on their next `/me` poll.

### Phase 1 wrap-up
- [ ] Run full server + agent + installer suites: `pnpm test`
- [ ] `pnpm typecheck` clean
- [ ] Open PR 1. **VM-VALIDATION CHECKPOINT (light):** these are logic-only, but smoke on a VM — fresh install, log in as admin, confirm you are forced to change the password before any page loads data, change it, confirm normal operation. Confirm an install backup still restores. Merge when green.

---

# Phase 2 — Multi-tenant network isolation + agent port auth (F-H1)

> PR title: `fix(security): isolate workspace networks and authenticate agent ports`. **This is the riskiest phase — it changes how every workspace is provisioned and reached. It MUST be validated on a fresh Proxmox VM before merge.** Build the workspace image with the new entrypoint and verify a real session reaches `active` and the terminal works.

**Design:** Each session gets its own bridge network `agenthub-ws-net-<workspaceId>`. The workspace attaches only to that network; the `agenthub-server` container is connected to it as well (dual-homed) so the terminal/preview proxies can still reach the workspace IP, and the workspace can still resolve `agenthub-server`. Peer workspaces are on different networks and cannot reach each other's `:7681`/`:9876`/`:9877`. Port auth (Tasks 9–10) is defense-in-depth on top.

### Task 8: Per-session Docker network (F-H1a)

**Files:**
- Modify: `packages/server/src/services/provisioner/docker.ts`
- Test: `packages/server/src/services/provisioner/docker.test.ts` (create — inject a mock Docker)

**Design (verified against the codebase):** `WorkspaceRef` is reconstructed from DB columns and always carries `workspaceId`, so the per-session network name is derived deterministically — **no `types.ts`/schema change**. The server is compose service `agenthub-server` on network `agenthub` with no `hostname:`/`container_name:` override, so `os.hostname()` is its container id. Workspaces reach the server via `AGENTHUB_PORTAL_URL=http://agenthub-server:3000`; once a workspace leaves the shared `agenthub` net, **the server must connect to the per-session net with the `agenthub-server` network alias** or the agent can never reach the server (session stuck in `creating`). A server `--force-recreate` (the updater) drops manual network connections, so the connect must be idempotently re-applied on the reconnect path (`status()`).

**Constructor seam for testing:** today `DockerDriver` does `this.docker = new Docker(...)`. Add an optional `docker?: Docker` to `DockerDriverOptions` and use it when provided, so the test injects a mock without touching a real daemon. (Keep the existing real construction as the default.)

- [ ] **Step 1: Read** `docker.ts` (you have the create/status/waitForIp/destroy/ensureNetwork shape), `provisioner/types.ts`, and how `session-manager.ts` reconstructs `WorkspaceRef` (`{workspaceId, providerId, host}`) and consumes `status().ip` / `waitForIp()`.

- [ ] **Step 2: Write the failing test** (`docker.test.ts`) with an injected mock Docker exposing `createNetwork`, `getNetwork(name)→{connect, disconnect, remove}`, `createContainer`, `getContainer(id)→{start, inspect, remove}`, `getVolume`, `getImage`, `listNetworks`. Assert:
  - `create()` calls `createNetwork({Name:"agenthub-ws-net-<wid>", Driver:"bridge"})`, creates the container with `HostConfig.NetworkMode === "agenthub-ws-net-<wid>"`, and calls `getNetwork("agenthub-ws-net-<wid>").connect` with `Container===os.hostname()` and `EndpointConfig.Aliases` containing `"agenthub-server"`.
  - `status()` reads the IP from `Networks["agenthub-ws-net-<wid>"].IPAddress`.
  - `destroy()` calls `getNetwork("agenthub-ws-net-<wid>").remove()`.
  Run → FAIL.

- [ ] **Step 3: Implement** in `docker.ts`:
  - `import { hostname } from "node:os";`
  - `private wsNetName(id: string) { return \`agenthub-ws-net-${id}\`; }`
  - `private serverAlias()`: parse `process.env["AGENTHUB_PORTAL_URL"]` host (e.g. `new URL(...).hostname`); default `"agenthub-server"`. This alias MUST match the host in PORTAL_URL so the workspace's agent resolves the server.
  - `private connectedNets = new Set<string>();`
  - `private async ensureServerOnNet(netName: string)`: if in `connectedNets`, return; else `await getNetwork(netName).connect({ Container: hostname(), EndpointConfig: { Aliases: [this.serverAlias()] } })` tolerating already-connected (statusCode 403/409/304); on success add to the set. On "network not found", just return (workspace gone).
  - `create()`: remove the `ensureNetwork()` call; instead `await createSessionNet(wid)` (createNetwork bridge, tolerate already-exists 409); set `HostConfig.NetworkMode = wsNetName(wid)`; after `container.start()`, `await this.ensureServerOnNet(wsNetName(wid))`.
  - `status(ref)`: call `await this.ensureServerOnNet(this.wsNetName(ref.workspaceId))` (best-effort; this is the reconnect-after-recreate path), then inspect and read IP from `info.NetworkSettings.Networks[this.wsNetName(ref.workspaceId)]?.IPAddress` with a fallback to `Networks[this.network]?.IPAddress` (legacy/shared, for any pre-migration container).
  - `waitForIp()`: unchanged (delegates to `status()`).
  - `destroy(ref)`: after `c.remove(...)`, `this.connectedNets.delete(netName)` and best-effort `getNetwork(wsNetName).disconnect({Container: hostname(), Force: true})` then `.remove()`, tolerating not-found.
  - Remove `ensureNetwork()` if it's now unused (check `dokploy.ts`/`local-docker-seed.ts` don't call it; the shared `agenthub` net is created by compose). Keep `this.network` only for the legacy IP fallback read.

- [ ] **Step 4:** `pnpm --filter @agenthub/server exec vitest run src/services/provisioner/docker.test.ts` → PASS. **Step 5:** `pnpm --filter @agenthub/server typecheck` → 0 errors; `pnpm --filter @agenthub/server exec vitest run` → all pass.

- [ ] **Step 6: Commit** `fix(provisioner): isolate each session on its own docker network`.

> **Known limitation (note in PR):** each session consumes one bridge network from Docker's default address pool (~31 networks before exhaustion unless `default-address-pools` is widened in `daemon.json`). Fine for typical installs (a handful of concurrent sessions). **VM validation is the Phase-2 checkpoint** (Tasks 8–10 ship together): a session must reach `active` (proves the alias/connect), and workspace-to-workspace reach must FAIL.

### Task 9: Authenticate the agent file server (F-H1b)

**Files:** Modify `packages/agent/src/file-server.ts`, `packages/agent/src/index.ts`, `packages/server/src/routes/preview.ts`; Test `packages/agent/src/file-server.test.ts` (create).

**Design:** The browser never hits `:9877` directly — only the server's `/:id/preview/file/*` route (`preview.ts:45-48`) proxies to it via `fetch(http://${workspaceIp}:9877/...)`. So authenticate with an `X-Agent-Token` HEADER (not a query param — avoids token-in-URL logging and collisions with the file path). Reuse `safeEqual` from `packages/agent/src/auth/safe-compare.ts` (added Phase 1, present on this stacked branch).

- [ ] **Step 1: Failing test** (`file-server.test.ts`) — `startFileServer(authToken)` now takes a token. Write a temp file under `/tmp` (an ALLOWED_ROOT), start the server on its port, and assert: GET with no `X-Agent-Token` → 401; wrong token → 401; correct token for the temp file → 200 with its bytes; correct token for a path outside the roots → 404. Close the server in `afterAll`. Run → FAIL (signature + no auth yet).

- [ ] **Step 2: Implement** — `import { safeEqual } from "./auth/safe-compare.js";` Change `startFileServer(authToken: string): Server` and capture `authToken` in the `handleRequest` closure (wrap `createServer((req,res)=>handleRequest(req,res,authToken))` or define handleRequest inside startFileServer). As the FIRST check in `handleRequest` (before method/path logic): `const tok = req.headers["x-agent-token"]; if (!authToken || typeof tok !== "string" || !safeEqual(tok, authToken)) { res.writeHead(401); res.end("Unauthorized"); return; }` (empty `authToken` fails closed). Update `packages/agent/src/index.ts:56` `startFileServer()` → `startFileServer(AUTH_TOKEN)`.

- [ ] **Step 3: Server caller** — in `packages/server/src/routes/preview.ts`, change the file-route fetch (line ~48) from `await fetch(fileUrl)` to `await fetch(fileUrl, { headers: { "X-Agent-Token": session.agentToken ?? "" } })`. (`session.agentToken` exists — used in session-manager.) No other change to preview.ts; the port-proxy route does NOT touch :9877.

- [ ] **Step 4:** `pnpm --filter @agenthub/agent exec vitest run` → PASS; `pnpm --filter @agenthub/agent typecheck` + `pnpm --filter @agenthub/server typecheck` → 0 errors. **Step 5: Commit** `fix(agent): require AGENT_TOKEN on the workspace file server`.

### Task 10: ttyd basic-auth credential = AGENT_TOKEN (F-H1c)

**Files:** Modify `docker/agent-workspace-entrypoint.sh`; Modify `packages/server/src/ws/terminal-proxy.ts`; Create `packages/server/src/ws/ttyd-auth.ts` + `ttyd-auth.test.ts`.

**ttyd mechanism (VERIFIED against ttyd `src/protocol.c`):** with `-c user:pass`, ttyd stores `server->credential = base64("user:pass")` and checks it in TWO places: (a) the HTTP upgrade requires `Authorization: Basic <base64(user:pass)>` (it compares the part after "Basic " to `server->credential`); (b) the first WS JSON message must contain `AuthToken === server->credential` (the same base64), else it closes with a policy violation. Our terminal proxy is a Node `ws` client (not a browser), so it CAN set the upgrade header. So the proxy must send BOTH: the `Authorization: Basic <cred>` upgrade header AND `{"AuthToken":"<cred>"}` as the init frame, where `<cred> = base64("agenthub:" + AGENT_TOKEN)`.

- [ ] **Step 1: Failing test for the credential helper.** Create `packages/server/src/ws/ttyd-auth.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { ttydCredential } from "./ttyd-auth.js";

describe("ttydCredential", () => {
  it("is base64 of agenthub:<token>", () => {
    expect(ttydCredential("abc123")).toBe(Buffer.from("agenthub:abc123").toString("base64"));
  });
  it("changes with the token", () => {
    expect(ttydCredential("a")).not.toBe(ttydCredential("b"));
  });
});
```
Run → FAIL.

- [ ] **Step 2: Implement the helper.** Create `packages/server/src/ws/ttyd-auth.ts`:
```ts
/**
 * ttyd `-c agenthub:<token>` stores its credential as base64("agenthub:<token>").
 * ttyd checks this exact value on BOTH the HTTP upgrade `Authorization: Basic`
 * header and the first WS `{"AuthToken":...}` frame (see ttyd src/protocol.c).
 */
export function ttydCredential(agentToken: string): string {
  return Buffer.from(`agenthub:${agentToken}`).toString("base64");
}
```

- [ ] **Step 3: Proxy** — in `terminal-proxy.ts`, import `ttydCredential`, then where it currently does `const ttydWs = new WebSocket(ttydUrl, ["tty"]);` and `ttydWs.send(JSON.stringify({ AuthToken: "" }))`:
```ts
const cred = ttydCredential(session.agentToken ?? "");
const ttydWs = new WebSocket(ttydUrl, ["tty"], { headers: { Authorization: `Basic ${cred}` } });
// ...in the "open" handler:
ttydWs.send(JSON.stringify({ AuthToken: cred }));
```
(`session.agentToken` is confirmed available — used in `session-manager.ts`.)

- [ ] **Step 4: Entrypoint** — in `docker/agent-workspace-entrypoint.sh`, before starting ttyd, fail closed on an empty token:
```bash
if [ -z "${AGENT_TOKEN:-}" ]; then
  echo "[entrypoint] FATAL: AGENT_TOKEN is empty; refusing to start an unauthenticated terminal" >&2
  exit 1
fi
```
and add `-c "agenthub:${AGENT_TOKEN}"` to the `ttyd` invocation (alongside the existing `-W -p "${TTYD_PORT}" -t ...` flags). Run `shellcheck docker/agent-workspace-entrypoint.sh` (clean) if available.

- [ ] **Step 5:** `pnpm --filter @agenthub/server exec vitest run src/ws/ttyd-auth.test.ts` → PASS; `pnpm --filter @agenthub/server exec vitest run` → all pass; `pnpm --filter @agenthub/server typecheck` → 0 errors. **Step 6: Commit** `fix(security): ttyd requires per-session credential; proxy presents it`.

### Phase 2 wrap-up
- [ ] `pnpm test` + `pnpm typecheck` clean.
- [ ] **VM-VALIDATION CHECKPOINT (mandatory, blocking):** On a fresh Debian-12 Proxmox VM, build the new workspace image, install AgentHub, then:
  1. Create a session → confirm it reaches `active` and the terminal opens and accepts input (proves proxy↔ttyd auth + network).
  2. From inside workspace A's terminal, attempt to reach a *second* workspace B's ports — `curl http://<B_ip>:9877/...` and a ttyd connect — and confirm both **fail/refuse** (proves isolation + port auth). Use `docker inspect` to get B's IP.
  3. Confirm the workspace can still reach `http://agenthub-server:3000/api/...` (agent deploy/backup still work) and `git`/`npm` reach the internet.
  4. Confirm preview proxy + file download still work for the owner.
- [ ] Merge only when all four are green. Record the results in the PR.

---

# Phase 3 — Dependency upgrades

> PR title: `chore(deps): security upgrades (hono, node-server, react-router, ws, infisical-sdk)`. Bump in small commits, typecheck + test after each, then one VM smoke. Look up the current stable version of each before bumping (don't assume from this doc). Pin exact versions (no `^`).

### Task 11: Bump Hono + @hono/node-server (F-H3)

**Files:** `packages/server/package.json`, `pnpm-lock.yaml`, possibly `packages/server/src/index.ts` (serveStatic API).

- [ ] **Step 1:** `pnpm --filter @agenthub/server add hono@<latest-4.x> @hono/node-server@<latest-2.x>` (look up latest stable first).
- [ ] **Step 2:** `pnpm --filter @agenthub/server typecheck` — fix any API breaks. `@hono/node-server` 1→2 is a major: verify `getRequestListener` and `serveStatic` import paths still resolve; adjust `index.ts:6,212,217,220` if the export moved.
- [ ] **Step 3:** `pnpm --filter @agenthub/server test` → all green.
- [ ] **Step 4:** `pnpm audit` — confirm the hono serveStatic / improper-auth / node-server encoded-slash advisories are gone.
- [ ] **Step 5:** Commit `chore(deps): bump hono + node-server to patch serveStatic file-access advisories`.

### Task 12: Bump remaining flagged deps + re-audit (F-DEP)

- [ ] **Step 1:** Bump in separate commits, typecheck+test after each: `react-router-dom@<latest-7.x>`, `ws@<latest-8.x>` (server + agent), `vitest@<latest>` (closes the lone critical, dev-only), `drizzle-orm@<latest>`, `better-sqlite3@<latest>`. Defer `@infisical/sdk` 3→5 to its own commit (major; the SDK surface in `services/secrets/*` may change — read those call sites, adjust, and **add it to the Phase-3 VM smoke** since it touches live secret round-trips).
- [ ] **Step 2:** `pnpm dedupe`, then `pnpm audit` — record the residual count. The aws-sdk-v2 transitive chain (via @infisical/sdk) should shrink substantially after the SDK bump; note any that remain and why (transitive/unreachable).
- [ ] **Step 3:** `pnpm test` + `pnpm typecheck` clean. Commit per-dep.
- [ ] **VM-VALIDATION CHECKPOINT:** fresh install + Infisical round-trip (store a Cloudflare/B2 credential, reveal it), session create, terminal, one deploy. Merge when green.

---

# Phase 4 — Linter/formatter foundation + small quality fixes

> PR title: `chore(quality): wire up oxlint/oxfmt and fix swallowed errors + dead code`.

### Task 13: Configure oxlint + oxfmt (F-Q1)

- [ ] **Step 1:** Look up the current stable `oxlint` version. Add it at the root: `pnpm add -Dw oxlint`. Create root `.oxlintrc.json` enabling the `typescript`, `import`, and `unicorn` plugins (per the project standard), with rules tuned to the existing code (start permissive, ratchet up). Add `oxfmt` similarly if a stable release exists; if not, document that and skip formatting enforcement (don't introduce prettier).
- [ ] **Step 2:** Add to each package's `package.json`: `"lint": "oxlint src"` and (if oxfmt present) `"format": "oxfmt src"`. Add root `"lint": "pnpm -r lint"`.
- [ ] **Step 3:** `pnpm lint` — triage output. Fix or `// oxlint-disable-next-line <rule> -- <reason>` every warning until the run is clean (zero-warning policy). Keep auto-fixable changes (`oxlint --fix`) in a separate commit from manual fixes.
- [ ] **Step 4:** Update `CLAUDE.md` so the documented `pnpm lint` matches reality.
- [ ] **Step 5:** Commit (config), commit (auto-fixes), commit (manual fixes).

### Task 14: Fix genuinely-swallowed errors (F-Q6)

- [ ] `packages/web/src/pages/Admin.tsx:28-30,78-80` — surface fetch/delete failures via an error state instead of `// ignore` (read the component to match its existing error-display pattern).
- [ ] `packages/server/src/services/deployer.ts:949-1015` — the four `catch {}` blocks in `destroyDeployment` must at minimum `console.warn` with operation context, and the deployment row should not be marked `destroyed` if teardown failed (or should record a `partial` state). Read the function first; preserve behavior where the swallow is intentional best-effort cleanup, but log it.
- [ ] Run `pnpm test` (server + web) → green. Commit `fix(quality): stop swallowing user-facing and teardown errors`.

### Task 15: Remove `reconfigure-tls` deprecated alias (F-Q7a)

- [ ] Remove the alias block at `scripts/agenthub:1002-1010`; update the comment at `packages/installer/src/lib/compose.ts:332`; remove the alias mentions in `packages/docs/src/content/docs/operators/cli.md:154` and `access-modes.md:67`.
- [ ] `pnpm --filter @agenthub/installer test` + `pnpm --filter @agenthub/docs typecheck` → green. Commit `chore: remove reconfigure-tls alias (superseded by reconfigure-access)`.

### Task 16: Long lines + import-extension drift the linter flags (F-Q4-lines)

- [ ] Address the `.ts`-vs-`.js` import inconsistency in `packages/web` (`BackupCard.tsx:2` vs `AgentHubPanel.tsx:2`) — normalize to the convention oxlint's import plugin enforces.
- [ ] If oxfmt is configured, run `pnpm -r format` and commit the result separately. Otherwise wrap the worst long lines flagged by oxlint only (don't hand-reflow all 371 — let the formatter own that, or defer with a tracked note).
- [ ] Commit.

### Phase 4 wrap-up
- [ ] `pnpm lint` clean, `pnpm typecheck` clean, `pnpm test` green. Open PR 4 (no VM needed — static-only changes; quick smoke optional).

---

# Phase 5 — Structural refactors

> PR title(s): split across PR 5a (parse + driver) and PR 5b (function/component splits + imports) if the diff is large — reviewability over a single PR. Each task is a behavior-preserving refactor: existing tests must stay green; add characterization tests where coverage is thin BEFORE refactoring.

### Task 17: `parseInfraConfig` replaces unguarded `JSON.parse(...) as T` (F-Q5)

**Files:** Create `packages/server/src/services/infra-config.ts` + test; modify the ~7 sites in `deployer.ts` and ~4 in `routes/infra.ts` and `routes/deploy.ts`.

- [ ] **Step 1:** Read the `infrastructure_configs.config` column usage to enumerate the fields each provider reads. Write `parseInfraConfig(json: string): Record<string, unknown>` that `JSON.parse`s, throws a contextual error on non-object, and returns the record; plus typed accessors `getStr(cfg, key)` etc. that throw with the key name when missing/wrong-type. No new dependency (hand-rolled — justified over adding Zod for simple key/value configs).
- [ ] **Step 2:** TDD the helper (valid object, non-object input, missing key, wrong type). Run → fail → implement → pass.
- [ ] **Step 3:** Replace each `JSON.parse(x) as SomeType` with `parseInfraConfig(x)` + accessors. Run `pnpm --filter @agenthub/server test` after each file. Commit per file or per logical group.

### Task 18: DeploymentDriver interface (F-Q3)

**Files:** Create `packages/server/src/services/deployers/driver.ts` (interface) + per-provider drivers; modify `deployer.ts` to dispatch via a registry.

- [ ] **Step 1:** Read `deployer.ts` `deploy`/`getDeploymentLogs`/`restartDeployment`/`destroyDeployment` fully and the existing `services/provisioner/types.ts` `ProvisionerDriver` for the established pattern to mirror.
- [ ] **Step 2:** Define `DeploymentDriver` with `deploy`/`logs`/`restart`/`destroy` and a `Map<provider, DeploymentDriver>` registry. Add characterization tests around current behavior for at least the local-docker + dokploy paths before moving code.
- [ ] **Step 3:** Move each provider branch into its driver (local-docker, do-apps, gh-pages, dokploy, ssh/compose). Replace the if/else chains with registry lookups. Fold the 3 duplicate `updateStatus`/`updateDeployment` helpers into one shared `deployers/db-helpers.ts`.
- [ ] **Step 4:** `pnpm --filter @agenthub/server test` green. Commit.

### Task 19–22: Function & component splits (F-Q2a–d)

For each, the rule is **behavior-preserving extraction under green tests**:
- [ ] **Task 19** — `deployer.ts` `deploy()`: now thin after Task 18; extract any residual inline Dockerfile-gen / DNS-creation into `generateDockerfile()` / `ensureDeployDns()` helpers. Keep each function ≤100 lines.
- [ ] **Task 20** — `session-manager.ts` `provisionAndStart()` (~296 lines): extract `injectCredentials()`, `injectAiKeys()`, `injectWorkspaceSecrets()`, `connectAgent()`, `installEssentials()`; make the five try/catch blocks each wrap one named helper with a contextual log. Read the method first; the session integration tests (poll-based) must still pass.
- [ ] **Task 21** — `mcp-deploy.ts` `handleToolCall()` (~261 lines): one handler function per tool (`handleChooseTarget`, `handleDeploy`, `handleDestroy`, …); the switch just dispatches.
- [ ] **Task 22** — `web/Integrations.tsx` (960 lines): split `ConfigCard`, `AddConfigForm`, `GithubAppCard` into files under `packages/web/src/pages/integrations/`. `installer/app.tsx` (731 lines): extract the questionnaire + build-progress sub-components under `packages/installer/src/components/`. Verify the web build (`pnpm --filter @agenthub/web build`) and installer tests pass.
- [ ] Commit each task separately. After 19–22: `pnpm test` + `pnpm typecheck` clean.

### Task 23: Options objects for 6-param functions (F-Q2e)

- [ ] `runInfisicalBootstrap(binPath, baseUrl, email, password, orgName, log)` → `runInfisicalBootstrap(opts: {...})`; `generateCompose(name, domain, database, dbPassword, containerPort, hostPort)` → options object. Update both call sites. Tests/typecheck green. Commit.

### Task 24: Node subpath imports replace relative `../` imports (F-Q4-imports)

**Decision (validate-before-prescribe):** Use Node's native `imports` field (subpath imports, `#`-prefixed) rather than tsconfig `paths` — the latter does NOT resolve at runtime under Node ESM/tsx without a loader, so it would break `pnpm dev`/prod. `imports` resolves natively.

- [ ] **Step 1:** In each package's `package.json` add e.g. `"imports": { "#/*": "./src/*" }` (verify Node 22 + tsx + the tsc build all honor it — test with one converted import before bulk migration). Set `"moduleResolution": "bundler"` or `"nodenext"` as needed in tsconfig so TS understands `#/*`.
- [ ] **Step 2:** Migrate per package (server has the most: `routes/deploy.ts` 9, `integrations-agents.ts` 7, etc.). Use a scripted find/replace from `../`/`../../` to `#/...` computed from each file's path; review the diff. Fix the lone `../../..` in `install-engine.ts:17`.
- [ ] **Step 3:** After each package: `pnpm --filter @agenthub/<pkg> typecheck` AND a runtime smoke (`pnpm --filter @agenthub/<pkg> exec vitest run` + for server, ensure it boots in dev) — runtime resolution is the real risk here.
- [ ] **Step 4:** Commit per package.

### Phase 5 wrap-up
- [ ] `pnpm lint` + `pnpm typecheck` + `pnpm test` all clean. **VM-VALIDATION CHECKPOINT:** full `scripts/e2e-full.js` run (health, auth, Infisical round-trip, session, agent, backup) on a fresh VM — the refactors touch deploy, session, and import resolution. Merge when green.

---

## Spec-coverage self-check (run before executing)

Every audit finding maps to a task: H1→8/9/10, H2→4, H3→11, M1→1, M2→2, M3→3, M4→7b, L1→6, L2→5, L3→7; code-quality Q1→13, Q2→19-23, Q3→18, Q4→16+24, Q5→17, Q6→14, Q7→15; dependency CVEs→11/12. **No finding is unscheduled.**

**Task 7b / M4 approach is DECIDED:** double-submit CSRF token (LAN-by-IP installs have no fixed origin, so a pinned allowlist fits poorly).

---
