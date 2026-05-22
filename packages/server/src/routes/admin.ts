import { randomUUID } from "node:crypto";
import { execFile, execFileSync, spawn } from "node:child_process";
import { promisify } from "node:util";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { compareSync, hashSync } from "bcryptjs";
import { eq } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import type { SessionManager } from "../services/session-manager.js";
import type { AuthUser } from "../middleware/auth.js";
import { releaseUpdateLock, tryAcquireUpdateLock } from "../services/update-lock.js";

// Repo is mounted at /repo by compose. See docker-compose.yml volumes +
// installer's renderEnv (which writes AGENTHUB_REPO_DIR).
const REPO_DIR = "/repo";

// Captured once at module load so /api/admin/version can return a stable
// "when did this server process start?" timestamp. The UI uses this to
// tell apart "SHA in /repo has been reset by the updater" (premature —
// the old container is still serving) from "server process has actually
// been recreated with the new image" (the real done signal). Without this,
// the UI declares victory on git reset, ~1-3 minutes before compose
// force-recreate lands the new image, and users refresh into a stale
// container serving old assets.
const SERVER_STARTED_AT = new Date().toISOString();

const execFileAsync = promisify(execFile);

// Async so the version endpoint never blocks the event loop. The progress
// poll hits /version every ~2s while an update runs; with the old
// synchronous execFileSync (plus a 30s-timeout network `git fetch`) those
// calls stacked up and froze the server exactly when the box was saturated
// by the build — so the modal's progress detection silently stalled.
async function runGit(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd: REPO_DIR,
    encoding: "utf8",
    timeout: 30_000,
  });
  return stdout.trim();
}

// Parse a `git rev-list --count` result. Historically `parseInt(raw) || 0`,
// which silently conflated a legitimate "0" with parse failure on
// corrupted output. We now return NaN for unparseable input and let the
// caller treat that as a user-visible error rather than lying "up to
// date". The callers that remain in this file immediately fall into a
// catch branch when they see NaN (via `rev-list` throwing on a malformed
// range, which is the only practical way to produce it), so this is
// belt-and-suspenders against a future `rev-list` output change.
function parseCount(raw: string): number {
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : Number.NaN;
}

/**
 * Read a (non-running) container's exit code via `docker inspect`. Returns
 * the numeric code, or null if the container is gone / inspect fails / the
 * value isn't parseable. A running container reports 0 here.
 */
function inspectExitCode(container: string): Promise<number | null> {
  return new Promise((resolve) => {
    const proc = spawn(
      "docker",
      ["inspect", "--format", "{{.State.ExitCode}}", container],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    let out = "";
    proc.stdout.on("data", (d: Buffer) => { out += d.toString(); });
    proc.on("error", () => resolve(null));
    proc.on("close", (code) => {
      if (code !== 0) return resolve(null);
      const n = Number.parseInt(out.trim(), 10);
      resolve(Number.isFinite(n) ? n : null);
    });
  });
}

export function adminRoutes(sessionManager: SessionManager) {
  const app = new Hono<{ Variables: { user: AuthUser } }>();

  // --- Users ---

  app.get("/users", (c) => {
    const rows = db
      .select({
        id: schema.users.id,
        username: schema.users.username,
        displayName: schema.users.displayName,
        role: schema.users.role,
        createdAt: schema.users.createdAt,
      })
      .from(schema.users)
      .all();
    return c.json(rows);
  });

  app.post("/users", async (c) => {
    const body = await c.req.json<{
      username: string;
      password: string;
      displayName?: string;
      role?: string;
    }>();

    if (!body.username?.trim() || !body.password?.trim()) {
      return c.json({ error: "Username and password required" }, 400);
    }
    if (body.username.length > 50) {
      return c.json({ error: "Username too long (max 50 chars)" }, 400);
    }
    if (body.password.length > 128) {
      return c.json({ error: "Password too long (max 128 chars)" }, 400);
    }

    const existing = db
      .select()
      .from(schema.users)
      .where(eq(schema.users.username, body.username.trim()))
      .all();

    if (existing.length > 0) {
      return c.json({ error: "Username already taken" }, 409);
    }

    const id = randomUUID();
    const hash = hashSync(body.password, 12);
    const role = body.role === "admin" ? "admin" : "user";

    db.insert(schema.users)
      .values({
        id,
        username: body.username.trim(),
        passwordHash: hash,
        displayName: body.displayName?.trim() ?? body.username.trim(),
        role,
      })
      .run();

    return c.json(
      { id, username: body.username.trim(), role },
      201,
    );
  });

  app.patch("/users/:id", async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json<{
      password?: string;
      displayName?: string;
      role?: string;
    }>();

    const existing = db
      .select()
      .from(schema.users)
      .where(eq(schema.users.id, id))
      .all();
    if (existing.length === 0) {
      return c.json({ error: "User not found" }, 404);
    }

    const updates: Record<string, string> = {};
    if (body.password?.trim()) {
      if (body.password.length > 128) {
        return c.json({ error: "Password too long" }, 400);
      }
      updates["passwordHash"] = hashSync(body.password, 12);
    }
    if (body.displayName?.trim()) {
      updates["displayName"] = body.displayName.trim();
    }
    if (body.role === "admin" || body.role === "user") {
      updates["role"] = body.role;
    }

    if (Object.keys(updates).length === 0) {
      return c.json({ error: "No valid fields to update" }, 400);
    }

    db.update(schema.users)
      .set(updates)
      .where(eq(schema.users.id, id))
      .run();

    return c.json({ ok: true });
  });

  app.delete("/users/:id", (c) => {
    const id = c.req.param("id");

    // Prevent deleting yourself
    const currentUser = c.get("user");
    if (currentUser?.id === id) {
      return c.json({ error: "Cannot delete your own account" }, 400);
    }

    db.delete(schema.users).where(eq(schema.users.id, id)).run();
    return c.json({ ok: true });
  });

  // --- Sessions (all users) ---

  app.get("/sessions", (c) => {
    const allSessions = sessionManager.listSessions();
    return c.json(allSessions);
  });

  app.post("/sessions/:id/end", async (c) => {
    const id = c.req.param("id");
    await sessionManager.endSession(id);
    return c.json({ ok: true });
  });

  // --- Version + Update ---
  //
  // Drives the Settings page "Version" panel. Same logic the `agenthub`
  // CLI runs from the host shell — just plumbed through HTTP so the web
  // UI can pull updates without the user dropping to a terminal.

  app.get("/version", async (c) => {
    // Progress polls pass ?refresh=0 — they fire every ~2s during an update
    // and only need current.sha + serverStartedAt to detect the recreate.
    // Skip the network `git fetch` + origin/main comparison on that path so
    // the poll stays cheap and never contends with an in-flight build.
    const skipRemote = c.req.query("refresh") === "0";
    try {
      const currentShort = await runGit(["rev-parse", "--short", "HEAD"]);
      const currentDate = await runGit(["log", "-1", "--format=%cI", "HEAD"]);
      const currentSubject = await runGit(["log", "-1", "--format=%s", "HEAD"]);

      if (skipRemote) {
        return c.json({
          current: { sha: currentShort, date: currentDate, subject: currentSubject },
          latest: { sha: currentShort },
          behind: 0,
          pending: [],
          serverStartedAt: SERVER_STARTED_AT,
        });
      }

      // Ensure `origin/main` is actually tracked before we try to resolve it.
      // `git clone --depth=1 --branch X` (what quick-install.sh uses) installs
      // a narrow refspec that only tracks branch X — so for installs started
      // from a non-main branch, `origin/main` literally doesn't exist and
      // every "Check for updates" silently reported "Up to date" regardless
      // of how far main had advanced. Widening the refspec is idempotent.
      try {
        await runGit(["remote", "set-branches", "--add", "origin", "main"]);
      } catch { /* remote missing or permission issue — surfaces below */ }

      let fetchOk = true;
      try { await runGit(["fetch", "--quiet", "origin", "main"]); }
      catch { fetchOk = false; }

      const currentSha = await runGit(["rev-parse", "HEAD"]);
      let latestShort = currentShort;
      let behind = 0;
      let pending: readonly { readonly sha: string; readonly subject: string }[] = [];
      let versionCheckError: string | undefined;

      try {
        const latestSha = await runGit(["rev-parse", "origin/main"]);
        latestShort = await runGit(["rev-parse", "--short", "origin/main"]);
        behind = parseCount(await runGit(["rev-list", "--count", `${currentSha}..${latestSha}`]));
        if (behind > 0) {
          const log = await runGit([
            "log",
            "--format=%H\t%s",
            `${currentSha}..${latestSha}`,
          ]);
          const acc: { readonly sha: string; readonly subject: string }[] = [];
          for (const line of log.split("\n")) {
            if (!line) continue;
            if (acc.length >= 10) break;
            const [sha, ...rest] = line.split("\t");
            acc.push({ sha: (sha ?? "").slice(0, 7), subject: rest.join("\t") });
          }
          pending = acc;
        }
      } catch {
        // origin/main still unresolvable after widening + fetch. Could be
        // no network, no origin remote, or a corrupted .git. Tell the UI
        // clearly instead of pretending "Up to date".
        versionCheckError = fetchOk
          ? "Couldn't resolve origin/main. The repo mount at /repo may be missing the 'main' remote ref. Run 'git fetch origin main' on the host as the install owner."
          : "Couldn't fetch origin/main from GitHub. Check the server's outbound network and try again.";
      }

      return c.json({
        current: { sha: currentShort, date: currentDate, subject: currentSubject },
        latest: { sha: latestShort },
        behind,
        pending,
        serverStartedAt: SERVER_STARTED_AT,
        ...(versionCheckError !== undefined && { versionCheckError }),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "git failed";
      return c.json({ error: `version check failed: ${msg}` }, 500);
    }
  });

  app.post("/update", (c) => {
    // Spawn a detached one-shot updater container. It runs the same
    // `agenthub update` CLI that lives on the host at /usr/local/bin/agenthub
    // — one code path, zero drift — mounting the repo + docker socket.
    //
    // The updater will eventually `docker compose up -d --force-recreate
    // agenthub-server`, which kills THIS process. We return 202 immediately
    // so the client can poll /api/admin/version and auto-reload once the
    // SHA shifts.
    const repoDir = process.env["AGENTHUB_REPO_DIR"];
    if (!repoDir) {
      return c.json(
        { error: "AGENTHUB_REPO_DIR not set — server compose needs updating" },
        500,
      );
    }

    if (!tryAcquireUpdateLock("agenthub")) {
      return c.json({ error: "another update is in progress" }, 409);
    }

    const jobId = randomUUID();
    const containerName = `agenthub-updater-${jobId.slice(0, 8)}`;

    // Reap exited updater containers from prior runs. We deliberately no
    // longer pass --rm (see the spawn below) so a failed updater's logs +
    // exit code survive long enough for /update/logs to surface WHY it
    // failed. The update lock guarantees no other updater is live right
    // now, so removing every agenthub-updater-* is safe. Best-effort.
    try {
      const ids = execFileSync(
        "docker",
        ["ps", "-aq", "--filter", "name=^agenthub-updater-"],
        { encoding: "utf8", timeout: 10_000 },
      ).trim();
      for (const id of ids.split("\n").filter(Boolean)) {
        try { execFileSync("docker", ["rm", "-f", id], { timeout: 10_000 }); }
        catch { /* already gone — fine */ }
      }
    } catch { /* docker ps failed — non-fatal, the run below is what matters */ }

    // Pass through AGENTHUB_OWNER so the updater's EXIT trap restores the
    // repo's pre-run uid:gid after root-side git writes. Without this the
    // updater container leaves root-owned objects under .git/ that break
    // the operator's next non-sudo `git` call. Empty = updater falls back
    // to package.json stat (upgrades from older installs).
    const owner = process.env["AGENTHUB_OWNER"] ?? "";

    try {
      // The updater's final step force-recreates this very container, so the
      // exit handler typically never fires (the process is killed first). The
      // handlers below cover the early-failure path (docker spawn errored or
      // updater container failed before recreate). When the process dies,
      // the in-memory lock dies with it — implicit release.
      const child = spawn(
        "docker",
        [
          "run",
          // No --rm: the container must outlive its own exit so
          // /update/logs can read the full build log + exit code on
          // failure. Reaped at the start of the next update (above).
          "--detach",
          "--name", containerName,
          "-v", `${repoDir}:/repo:rw`,
          "-v", "/var/run/docker.sock:/var/run/docker.sock",
          "-e", "AGENTHUB_DIR=/repo",
          "-e", `AGENTHUB_OWNER=${owner}`,
          "agenthubv2-updater:local",
          "update",
        ],
        { stdio: "ignore", detached: true },
      );
      child.on("exit", () => releaseUpdateLock());
      child.on("error", () => releaseUpdateLock());
      child.unref();
    } catch (err) {
      releaseUpdateLock();
      const msg = err instanceof Error ? err.message : "docker spawn failed";
      return c.json({ error: msg }, 500);
    }

    return c.json(
      {
        accepted: true,
        jobId,
        containerName,
        hint: "Poll /api/admin/version every ~2s; the server will be unreachable briefly during recreate, then return with a new SHA.",
      },
      202,
    );
  });

  // GET /api/admin/update/logs?container=<name> — SSE-stream stdout+stderr
  // from the named updater container so the Settings modal can tail the
  // build in real time. Without this, a 5-10 min rebuild looks identical
  // to a hung process and users bail early.
  //
  // The stream dies when the updater container exits (normal completion)
  // OR when the agenthub-server gets force-recreated (compose kills this
  // process mid-stream). The client already handles both via its phase
  // state machine — the stream is a progress-visibility layer, not the
  // source of truth for "did the update succeed".
  app.get("/update/logs", (c) => {
    const container = c.req.query("container");
    if (!container) {
      return c.json({ error: "container query param required" }, 400);
    }
    // Defense-in-depth: only allow the exact shape the POST /update
    // endpoint generates. Prevents shell-injection / arbitrary container
    // log reads (e.g., infisical containing secrets).
    if (!/^agenthub-updater-[a-f0-9]{8}$/.test(container)) {
      return c.json({ error: "invalid container name" }, 400);
    }

    return streamSSE(c, async (stream) => {
      // stream.writeSSE returns a Promise that can reject when the
      // client has disconnected. Firing them as `void` was letting
      // rejections surface as unhandledPromiseRejection, which on
      // Node 22's default policy crashes the process. Swallow them
      // here — if the client is gone, our next push will see the
      // abort signal anyway.
      const safeWrite = (ev: { data: string; event: string }): void => {
        stream.writeSSE(ev).catch(() => {});
      };

      // Tracks whether we've already settled the outer promise. The
      // docker-logs process's `exit` event and the client's `abort`
      // can both fire (e.g. proc exits THEN client closes); without
      // this flag resolve() would run twice, harmless in theory but
      // smells off and makes cleanup fragile.
      let settled = false;
      const resolveOnce = (resolve: () => void) => (): void => {
        if (settled) return;
        settled = true;
        resolve();
      };

      // Docker-daemon noise emitted by `docker logs` when the container is
      // gone or mid-removal. Both variants are races we don't want surfaced
      // to the modal: "No such container" (already reaped) and "can not get
      // logs from container which is dead or marked for removal" (exited and
      // being cleaned up between our inspect and the logs attach).
      const isDockerLogsNoise = (line: string): boolean =>
        /^Error response from daemon: (No such container|can not get logs from container which is dead or marked for removal)/.test(
          line,
        );

      // Short-circuit if the container is already gone. Updater containers
      // are no longer --rm'd (so their logs survive a failure), but a later
      // update reaps prior ones — and an old EventSource may reconnect after
      // that. Without this pre-check we'd spawn `docker logs -f <gone>`,
      // which writes "No such container" to stderr → noise in the modal.
      const inspectProc = spawn("docker", ["inspect", "--format", "{{.Id}}", container], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      const inspectExit = await new Promise<number>((resolve) => {
        let done = false;
        const finish = (code: number) => { if (!done) { done = true; resolve(code); } };
        inspectProc.on("exit", (code) => finish(code ?? 1));
        inspectProc.on("error", () => finish(1));
      });
      if (inspectExit !== 0) {
        safeWrite({ data: "", event: "end" });
        return;
      }

      const proc = spawn("docker", ["logs", "-f", container], {
        stdio: ["ignore", "pipe", "pipe"],
      });

      // docker writes build progress to both stdout and stderr; merge
      // them into one event stream. SSE can't carry raw newlines in a
      // single `data:` field so split to one event per line — the
      // client can append them directly.
      let buffer = "";
      const pushChunk = (chunk: Buffer): void => {
        buffer += chunk.toString("utf8");
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? ""; // keep partial line for next chunk
        for (const line of lines) {
          // Defense-in-depth: even after the inspect pre-check, docker
          // logs can race with a container being removed between inspect
          // and logs attach. Drop the resulting daemon error so it doesn't
          // reach the modal.
          if (isDockerLogsNoise(line)) continue;
          safeWrite({ data: line, event: "log" });
        }
      };
      proc.stdout.on("data", pushChunk);
      proc.stderr.on("data", pushChunk);

      // Belt-and-suspenders client-disconnect handling. Hono's
      // stream.onAbort fires via the Response body's AbortController;
      // the request-level AbortSignal is a second path that fires on
      // the underlying HTTP socket close. Either one triggers proc
      // teardown — whichever arrives first wins via settled-once.
      let clientGone = false;
      await new Promise<void>((resolve) => {
        const done = resolveOnce(resolve);
        const killProc = (): void => {
          clientGone = true;
          if (!proc.killed) proc.kill("SIGTERM");
          done();
        };
        proc.on("exit", done);
        stream.onAbort(killProc);
        c.req.raw.signal.addEventListener("abort", killProc, { once: true });
      });

      if (buffer.length > 0 && !isDockerLogsNoise(buffer)) {
        safeWrite({ data: buffer, event: "log" });
      }

      // The container is NOT --rm'd, so it survives its own exit. Read the
      // exit code so we can tell the modal whether the update actually
      // failed (vs. the stream just ending because the server was
      // force-recreated on success — that path never reaches here, it kills
      // this process first). A running container reports ExitCode 0, so this
      // only fires a failure on a genuinely-exited-nonzero updater. Skip
      // when the client disconnected (we killed our own logs follower).
      if (!clientGone) {
        const exitCode = await inspectExitCode(container);
        if (exitCode !== null && exitCode !== 0) {
          safeWrite({
            event: "fail",
            data: `Updater exited with code ${String(exitCode)}. See the build log above for the failing step.`,
          });
        }
      }
      safeWrite({ data: "", event: "end" });
    });
  });

  // --- Infisical console credentials ---
  //
  // Returns the bundled Infisical admin email + password so operators can
  // log into the console at :8443. Gated by re-entering the caller's
  // current AgentHub admin password (same bcrypt-compare dance as
  // /api/auth/change-password) so a stolen session cookie alone can't
  // leak the Infisical admin login.
  //
  // Values come from env vars wired by compose — installer writes them to
  // .env during first-run bootstrap. If not set (e.g., pre-existing
  // Infisical instance we didn't bootstrap), we return 404 with a hint.
  app.post("/infisical-credentials", async (c) => {
    const user = c.get("user");
    const body = await c.req
      .json<{ currentPassword?: string }>()
      .catch((): { currentPassword?: string } => ({}));

    if (!body.currentPassword) {
      return c.json({ error: "Current password required" }, 400);
    }

    const rows = db
      .select()
      .from(schema.users)
      .where(eq(schema.users.id, user.id))
      .all();
    const dbUser = rows[0];
    if (!dbUser || !compareSync(body.currentPassword, dbUser.passwordHash)) {
      return c.json({ error: "Current password is incorrect" }, 401);
    }

    const email = process.env["INFISICAL_ADMIN_EMAIL"] ?? "";
    const password = process.env["INFISICAL_ADMIN_PASSWORD"] ?? "";
    if (!email || !password) {
      return c.json(
        {
          error:
            "Infisical admin credentials are not stored on this install. " +
            "This happens when AgentHub was pointed at an existing Infisical " +
            "instance instead of the bundled one. Log in with the credentials " +
            "you set when that instance was provisioned.",
        },
        404,
      );
    }

    return c.json({ email, password });
  });

  // POST /api/admin/access/reconfigure — apply new access/TLS config, stream progress as SSE
  app.post("/access/reconfigure", async (c) => {
    const body = await c.req.json<{
      accessMode: "lan" | "public";
      publicTlsMode?: "public-alpn" | "dns-01";
      tlsEmail?: string;
      dnsProvider?: string;
      dnsEnvVars?: Record<string, string>;
      noRollback?: boolean;
      regenCert?: boolean;
    }>();

    return streamSSE(c, async (stream) => {
      const safeWrite = (ev: { event: string; data: string }): void => {
        stream.writeSSE(ev).catch(() => {});
      };
      try {
        const { runReconfigureContainer } = await import(
          "../services/tls/reconfigure.js"
        );
        for await (const line of runReconfigureContainer(
          {
            accessMode: body.accessMode,
            ...(body.publicTlsMode !== undefined ? { publicTlsMode: body.publicTlsMode } : {}),
            ...(body.tlsEmail !== undefined ? { tlsEmail: body.tlsEmail } : {}),
            ...(body.dnsProvider !== undefined ? { dnsProvider: body.dnsProvider } : {}),
            ...(body.dnsEnvVars !== undefined ? { dnsEnvVars: body.dnsEnvVars } : {}),
          },
          body.noRollback ?? false,
          body.regenCert ?? false,
        )) {
          safeWrite({ event: "log", data: line });
        }
        safeWrite({ event: "done", data: "ok" });
      } catch (err) {
        safeWrite({
          event: "error",
          data: err instanceof Error ? err.message : "unknown",
        });
      }
    });
  });

  // POST /api/admin/access/renew — force-renew the cert on public installs.
  // Re-applies the existing config; Traefik picks up renewal on restart.
  // The AccessCard only renders this button for public (non-lan) installs.
  app.post("/access/renew", async (c) => {
    const body = await c.req.json<{
      publicTlsMode: "public-alpn" | "dns-01";
      tlsEmail?: string;
      dnsProvider?: string;
      dnsEnvVars?: Record<string, string>;
    }>();
    return streamSSE(c, async (stream) => {
      const safeWrite = (ev: { event: string; data: string }): void => {
        stream.writeSSE(ev).catch(() => {});
      };
      try {
        const { runReconfigureContainer } = await import(
          "../services/tls/reconfigure.js"
        );
        for await (const line of runReconfigureContainer(
          {
            accessMode: "public",
            publicTlsMode: body.publicTlsMode,
            ...(body.tlsEmail !== undefined ? { tlsEmail: body.tlsEmail } : {}),
            ...(body.dnsProvider !== undefined ? { dnsProvider: body.dnsProvider } : {}),
            ...(body.dnsEnvVars !== undefined ? { dnsEnvVars: body.dnsEnvVars } : {}),
          },
          false,
          false,
        )) {
          safeWrite({ event: "log", data: line });
        }
        safeWrite({ event: "done", data: "ok" });
      } catch (err) {
        safeWrite({
          event: "error",
          data: err instanceof Error ? err.message : "unknown",
        });
      }
    });
  });

  // POST /api/admin/access/test — probe live cert and return classified health
  app.post("/access/test", async (c) => {
    const domain = process.env["AGENTHUB_DOMAIN"] ?? process.env["DOMAIN"];
    if (!domain || domain === "localhost") {
      return c.json({
        ok: false,
        reason: "no domain to test (localhost install or DOMAIN unset)",
      });
    }
    const { getTlsHealth } = await import("../services/tls/health.js");
    const result = getTlsHealth(domain, /* force */ true);
    return c.json(result);
  });

  return app;
}
