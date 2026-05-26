# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What is this?
Self-hostable web platform for running coding-agent sessions in containers. Runs on plain Docker or Dokploy.

Monorepo packages:
- `packages/web` — React 19 + Vite frontend. Pages: Sessions / Deployments / Integrations / Backups / Secrets / Settings (+ admin: Users)
- `packages/server` — Hono backend
- `packages/agent` — daemon inside workspace container (backup ops + terminal control)
- `packages/installer` — Ink TUI, `./scripts/install.sh`

## Quick reference
- **Database**: SQLite at `/data/agenthub.db` (Drizzle ORM)
- **Secrets**: Infisical (bundled service, bootstrapped by the installer; SDK = `@infisical/sdk`; console on :8443)
- **Provisioner modes**: `docker` | `dokploy-remote` (env var `PROVISIONER_MODE`)
- **Agent image**: `docker/Dockerfile.agent-workspace`
- **Server image**: `docker/Dockerfile.server` (includes `git` for the Version endpoint)
- **Updater image**: `docker/Dockerfile.updater` (alpine + git + docker-cli, used by web UI "Update now")
- **Compose bundle**: `compose/docker-compose.yml`
- **Operator CLI**: `/usr/local/bin/agenthub` (installed by `scripts/install.sh`, source at `scripts/agenthub`). Subcommands: `update` / `status` / `logs` / `restart` / `version` / `backup-install` / `restore-install` / `backup-workspace` / `restore-workspace` / `reconfigure-access` / `uninstall`. `uninstall` tears down the compose stack, workspace containers/volumes (`agenthub-ws-*` / `agenthub-home-*`), `:local` images, the CLI, `/etc/agenthub`, and the repo checkout — flags `--keep-data` / `--keep-images` / `--keep-repo` / `--yes` / `--dry-run`.
- **Repo mount**: the server container has the install's git checkout at `/repo` (rw) so `/api/admin/version` can shell to git and `/api/admin/update` can spawn the updater container.

## Development

Toolchain is pinned: Node ≥22, pnpm 10.12.1 (see `packageManager` in root `package.json`). Workspace is `packages/*`.

```bash
pnpm install
pnpm dev          # all packages in parallel (web + server + agent)
pnpm typecheck    # must pass before commit
pnpm lint         # oxlint across all 4 source packages (server/web/agent/installer); config at .oxlintrc.json
pnpm test         # vitest unit suite (installer + server + agent)
pnpm build        # production build
```

Run a single test file (must be scoped to the package that owns it):
```bash
pnpm --filter @agenthub/server exec vitest run path/to/file.test.ts
pnpm --filter @agenthub/server exec vitest run -t "test name substring"
```

### Path aliases (`@/*`)

All source packages (`server`, `installer`, `web`) use `@/*` as an alias for their own `src/*`. Write imports as `@/db/index.js` instead of `../../db/index.js`. The alias is wired in three ways:

- **typecheck / tsx dev** — `paths` in each package's `tsconfig.json` (NO `baseUrl`: with `baseUrl` set, `tsc-alias` rewrites bare npm imports that collide with a local dir — e.g. `from "ws"` → `../ws` since `src/ws/` exists — and prod `node` crashes with `ERR_UNSUPPORTED_DIR_IMPORT`. `paths` resolve relative to the tsconfig without `baseUrl`).
- **vitest** — `vite-tsconfig-paths` plugin in each package's `vitest.config.ts` (and `vite.config.ts` for web).
- **prod `node dist`** (server + installer only) — `tsc-alias` runs after `tsc` in the `build` script and rewrites `@/...` specifiers in `dist/` to plain relative paths. `rg "@/" packages/<pkg>/dist` should be empty after a build.

`agent` is skipped — it has no parent-relative imports.

oxlint enforces the alias: the `no-restricted-imports` rule (pattern regex `^\.\./`) fails any new `../` parent import — use `@/` (or `./` for same-dir siblings).

### Lint configuration (`.oxlintrc.json`)
oxlint 1.66.0. Formatting enforcement is deferred — `oxfmt` is still 0.x pre-stable.

Rules disabled and why:
- `react/react-in-jsx-scope` — legacy JSX transform rule; React 19 uses `jsx: react-jsx` (no `import React` needed).
- `unicorn/no-array-sort` — opinionated; high churn, low value on this codebase.
- `unicorn/consistent-function-scoping` — opinionated; high churn, low value.
- `no-underscore-dangle` — opinionated; private-field convention is used intentionally in several places.
- `no-unmodified-loop-condition` (inline disable in `tls/reconfigure.ts`) — false positive; `done` is set by an async `close` event handler outside the synchronous loop body.
- CSS `import/no-unassigned-import` (inline disable in `useTerminal.ts` + `main.tsx`) — legitimate Vite side-effect CSS imports.

## Architecture decisions

### Two independent provisioner layers (most load-bearing concept)
The codebase has **two** swappable driver abstractions that are easy to confuse:

1. **Outer — how AgentHub provisions a workspace container per session.** Lives in `packages/server/src/services/provisioner/*`. Picked at install time via `PROVISIONER_MODE` (`docker` | `dokploy-remote`). Interface: `ProvisionerDriver` (`create`/`start`/`stop`/`destroy`/`status`/`waitForIp`/`listAll`).
2. **Inner — how an agent inside a workspace deploys its own apps.** Lives in `packages/server/src/services/providers/*` + the `agentdeploy` MCP (`packages/agent/src/mcp-deploy.ts`). Picked per-user via `infrastructure_configs` rows. Interface: `HostingProvider` (`validate`/`verify`/`provision`/`destroy`).

Both layers support Docker and Dokploy, but they are **separate code paths with separate drivers**. One install can run outer=`docker` and inner=`digitalocean` simultaneously. When adding hosting support, figure out which layer you're in before touching either directory. Full walkthrough in `docs/architecture.md`.

### Access mode surface (PR #73 spec, 2026-05-13)

**Two modes** today, picked at install or via `agenthub reconfigure-access`:
- `lan` (default) — HTTP on :80, no TLS, no cert. Right choice for ~99% of installs.
- `public` — Let's Encrypt HTTPS. Sub-modes: `public-alpn` (port 443 reachable from internet) or `dns-01` (DNS API token, Cloudflare first-class, ~80 others via lego env vars).

`tunnel` (Cloudflare Tunnel) is deferred to a follow-up PR.

Self-CA mode is gone. `agenthub update` auto-migrates old installs: `self-ca` → `lan`; `public-alpn`/`dns-01`/`auto` → `public`.

**Compose layout:** `compose/docker-compose.yml` is TLS-agnostic. The `:443` port binding and `websecure` entrypoint live only in the generated per-mode config — they are NOT in the base file. **Load-bearing**: docker-compose's `ports:` list merge REPLACES the base list, so the override must restate ALL ports (80 + 443) when adding 443 — otherwise :80 disappears from the running container. The unit tests assert this.

**Headless env var contract:**

| Var | Default | Notes |
|---|---|---|
| `AGENTHUB_ACCESS_MODE` | `lan` | `lan` or `public` |
| `AGENTHUB_TLS_MODE` | `public-alpn` | Only when `ACCESS_MODE=public` |
| `AGENTHUB_TLS_EMAIL` | — | Required when `ACCESS_MODE=public` |
| `AGENTHUB_TLS_DNS_PROVIDER` | — | Required when `TLS_MODE=dns-01` |

**Reconfigure semantics:** `agenthub reconfigure-access` (interactive or headless via env vars). Web UI hits `POST /api/admin/access/reconfigure` (SSE-streamed).

**Access health surface:** `GET /api/health` reports `access: { mode, resolver, ok, ... }`. Settings → Access card (`packages/web/src/components/access/AccessCard.tsx`). `agenthub status` shows access mode.

**Where the code lives:**
- `packages/installer/src/lib/access/` — types, resolve-mode, render-compose, migrate
- `packages/installer/src/{reconfigure,reconfigure-cli,reconfigure-app}.{ts,tsx}` — reconfigure flow
- `packages/server/src/services/tls/{health,reconfigure}.ts` — health probe + reconfigure-via-updater-container (internal dir kept as `tls/`; public routes are `/api/admin/access/*`)
- `packages/web/src/components/access/{AccessCard,MigrationBanner,ReconfigureAccessModal}.tsx` — UI

**HSTS gotcha:** PR #74 disabled Hono's `secureHeaders()` HSTS emission. Browsers that visited the install pre-#74 on HTTPS may be HSTS-pinned for ~6 months and will refuse plain `http://` after migration to `lan` mode. Operator fix: Chrome `chrome://net-internals/#hsts` → Delete domain; Firefox "Forget About This Site".

**Authoritative reference:** `docs/install/access-modes.md` + the PR #75 description (commit `6739441`).

### Install backup surface

Operator-scoped backup of `compose/.env` + `/data/agenthub.db` + Infisical Postgres dump as a single tar.gz bundle. CLI: `agenthub backup-install` / `restore-install`. Web UI: Settings → Admin → Install Backup. Auto-backs-up before every `agenthub update` (best-effort, non-blocking).

**Bundle is UNENCRYPTED** — relies on B2 bucket ACLs + filesystem perms. Operator-explicit security choice. Encryption is a future opt-in (separate spec). If a host is compromised, rotate all secrets in `compose/.env` + the B2 key used for backups.

**Where code lives:**
- `packages/server/src/services/install-backup/` — bundler, restorer, conflict, retention, B2 client, runner
- `packages/server/src/routes/admin-install-backup.ts` — 8 endpoints; `/run` and `/restore/run` are SSE-streamed
- `packages/web/src/pages/admin/InstallBackup.tsx` + `packages/web/src/components/install-backup/*`
- `scripts/agenthub` — `backup-install` + `restore-install` verbs
- `scripts/restore-install.js` — entrypoint for the one-shot temp restore container

**Restore-from-fresh-VM flow:** the `restore-install` verb spawns a temp container (same server image) that mounts `/data`, `/repo`, and `docker.sock`. This avoids the chicken-and-egg of "the server we're restoring is the one running the restore." The temp container stops/starts the live stack as part of `applyRestore`.

**Conflict guard:** before applying, `buildConflictReport` checks for existing users, active sessions, and encryption-key mismatch. Without `--force`, a non-fresh target is rejected. The web UI shows conflicts from the dry-run validate step before enabling the Restore button.

**Operator doc:** `docs/operations/install-backup.md`. Design rationale in the PR #80 description.

### Other decisions
- **Provisioner driver abstraction** (`packages/server/src/services/provisioner/`) — swappable at install time. Adding a new driver means implementing one interface. See `docs/architecture.md`.
- **Docker driver mounts `/var/run/docker.sock`** — gated by `AGENTHUB_ALLOW_SOCKET_MOUNT=true`. The installer wires this automatically for `docker` mode. Users who need zero-socket-mount pick `dokploy-remote` where Dokploy owns the daemon.
- **Infisical for all provider secrets** — Cloudflare tokens, B2 keys, DO tokens live in Infisical at `/users/{userId}/...` paths, not SQLite JSON. SQLite stores only metadata/references. Bootstrap is automated via `npx @infisical/cli bootstrap` (see `packages/installer/src/lib/infisical-bootstrap.ts`).
- **Cookie auth** (not JWT) — carries WebSocket upgrade automatically.
- **ttyd + dtach** for terminal persistence (`packages/server/src/ws/terminal-proxy.ts` has the ASCII type-byte framing).
- **No warm pool** — Docker cold-start is ~2-3s, so sessions are provisioned on demand.
- **Single Docker image for workspaces** — agent daemon baked in at build time, not deployed at provision time.
- **Backup runs inside the workspace** — the agent daemon receives a `{type: "backup", op, requestId, params}` WS message from the server and runs rclone locally against `/home/coder`. Requires an active session.

## Key runtime env vars (in compose/.env)
```
DOMAIN, TLS_EMAIL, AGENTHUB_ADMIN_PASSWORD
PROVISIONER_MODE, DOCKER_HOST (optional)
DOKPLOY_URL, DOKPLOY_API_TOKEN, DOKPLOY_PROJECT_ID, DOKPLOY_ENVIRONMENT_ID
AGENTHUB_SERVER_IMAGE, WORKSPACE_IMAGE
INFISICAL_URL, INFISICAL_PROJECT_ID, INFISICAL_CLIENT_ID, INFISICAL_CLIENT_SECRET
INFISICAL_ENCRYPTION_KEY, INFISICAL_AUTH_SECRET, INFISICAL_DB_PASSWORD, INFISICAL_REDIS_PASSWORD
INFISICAL_ADMIN_EMAIL, INFISICAL_ADMIN_PASSWORD
```

See `compose/.env.example` for the full list with comments.

## Common gotchas
- **`ports:` list override REPLACES, not extends.** docker-compose merges `ports:` by replacement. The public-mode override must restate both `:80:80` and `:443:443` — listing only `:443:443` silently drops :80 from the running container. The unit tests guard this.
- **`probeFrontDoor` in lan mode probes HTTP, not HTTPS** — if you write a new install path, pass the resolved access mode to `probeFrontDoor` from `headless.ts` so it probes the right protocol.
- ttyd requires `{"AuthToken":""}` after WS connect — blank terminal without it.
- ttyd type bytes are ASCII (`'0'` = 0x30), not binary (0x00) — input silently ignored if wrong.
- Infisical needs Postgres migration on first boot — installer waits up to 180s for `/api/status` before running `infisical bootstrap`.
- Infisical admin credentials (email + password) are persisted in `compose/.env` and recoverable via the Secrets page "Reveal Infisical admin login" card (admin-only, gated by AgentHub password re-entry). Required because Infisical has self-registration disabled and no working SMTP reset; the password printed once during install could not be recovered otherwise.
- `docker compose up` re-probes the registry for locally-tagged images even after `pull --ignore-pull-failures` — that's why we pin `--pull never` on `up` (registry images are cached by the preceding pull step).
- pnpm's symlinked node_modules don't survive `docker COPY` — the workspace Dockerfile uses `npm install --omit=dev` for agent deps to get a real flat tree.
- Per-session `AGENT_TOKEN` env var injected by SessionManager — the agent reads it as `AGENT_TOKEN`.
- Session-creation → `active` requires about 5-15 seconds (container start + agent WS handshake). Tests should poll, not block-sleep.
- SQLite `sessions` table uses provider-generic columns: `workspaceId`/`workspaceHost`/`workspaceIp`.
- `infrastructure_configs` table holds all integrations — compute providers (`docker`/`digitalocean`/`dokploy`), DNS (`cloudflare`), and backups (`b2`). Routes: `/api/infra` for CRUD, `/api/user/backup` is a thin alias over the `provider='b2'` row for ops-page use.
- Updates: `agenthub update` is the canonical code path. The web UI `POST /api/admin/update` spawns an `agenthubv2-updater:local` container that runs the same CLI — so both paths share all the migration / rebuild / recreate logic. Compose config drift is handled by `compose up -d` before the `--force-recreate agenthub-server` step.
- The CLI self-updates from `scripts/agenthub` in the repo, then re-execs, with an `AGENTHUB_SELF_UPDATED=1` sentinel so the re-exec doesn't loop or short-circuit as "nothing to do".

## Testing

Unit tests (vitest): `pnpm test`. Only pure-function tests today; add more under `**/*.test.ts` in installer + server.

Full E2E (requires a fresh Debian 12 Docker host): use `scripts/e2e-full.js` — covers health, auth, Infisical round-trip (Cloudflare + B2), session creation, workspace agent, and backup plumbing. Self-cleaning: unwinds every fixture it creates before exit. Invocation:
```bash
docker cp scripts/e2e-full.js agenthub-agenthub-server-1:/tmp/e2e.js
docker exec -e ADMIN_PASSWORD=<pw> agenthub-agenthub-server-1 node /tmp/e2e.js
```

## Release flow

1. Commit on `main`
2. CI (`.github/workflows/deploy.yml`) builds + pushes both images to GHCR on merge
3. Users pull with `docker compose pull` and restart their stack
