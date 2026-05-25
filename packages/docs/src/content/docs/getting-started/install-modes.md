---
title: How the install works
description: Provisioner modes, access modes, and what the installer actually does.
---

AgentHub is delivered as a Docker Compose bundle plus an Ink (React-for-terminals) installer. You make two independent choices at install time:

1. **Provisioner mode** — how AgentHub spawns workspace containers (this page, next section).
2. **Access mode** — how operators reach the install over the network (`lan` HTTP vs `public` HTTPS — see [Access modes](/docs/operators/access-modes/)).

Both default to the sensible choice (`docker` + `lan`), and both can be changed post-install.

## Provisioner modes

| Mode | What it does | When to pick it |
|---|---|---|
| `docker` | Workspaces run as containers on the local Docker daemon. The server talks to `/var/run/docker.sock` directly. | Default. Self-hosting on one box and you want it to just work. |
| `dokploy-remote` | Points AgentHub at a pre-existing Dokploy instance. | You already run Dokploy in production and want AgentHub to reuse it. |

`docker` mode is simplest and is what most users should pick. It does mount `/var/run/docker.sock` into the server container, which is a real security surface. If you need a zero-socket posture, pick `dokploy-remote` — Dokploy owns the daemon access and AgentHub talks to it over HTTP.

## Access modes

`lan` (default) serves AgentHub on plain HTTP at `:80` — no TLS, no cert ceremony, accessible from your LAN. Right answer for ~99% of self-hosted installs.

`public` opens `:443` for Let's Encrypt HTTPS. Two sub-modes:
- `public-alpn` — TLS-ALPN-01 challenge. Needs port :443 reachable from the public internet.
- `dns-01` — DNS-01 challenge via [lego](https://go-acme.github.io/lego/dns/). Works for internal-only hosts.

The choice affects which ports the installer opens (`80` always; `443` only in public mode; `8443` always for the Infisical console). See [Access modes](/docs/operators/access-modes/) for the full setup. Post-install switching uses `agenthub reconfigure-access` — no reinstall needed.

## The installer

`./scripts/install.sh` (or the one-liner version at the top of the [repo README](https://github.com/physikal/agenthubv2#install)) runs these steps:

1. **pnpm install** the installer package only (it's small and self-contained).
2. **docker build** the local images (`agenthubv2-server:local`, `agenthubv2-workspace:local`, `agenthubv2-updater:local`) unless you pin published tags via `AGENTHUB_SERVER_IMAGE` / `AGENTHUB_WORKSPACE_IMAGE`. The headless (`--non-interactive`) path builds these too.
3. **Install the `agenthub` operator CLI** to `/usr/local/bin/agenthub`.
4. **Run the TUI** — or if you pass `--non-interactive` + env vars, skip straight to install.

The TUI asks you (with defaults) for:

- Provisioner mode (the two above)
- Domain (`localhost` or your hostname or LAN IP)
- Access mode (`lan` or `public`; in public mode, the sub-mode + TLS email + optional DNS provider)
- Admin password (leave blank for the default `AHub123*&` — you'll be required to change it on first login)

Then it:

- Writes `compose/.env` with every secret pre-generated (Infisical encryption key, DB passwords, admin password, etc.)
- `docker compose pull` + `docker compose up -d`
- **Bootstraps Infisical** (polls its API, creates admin org + machine identity, writes credentials back to `.env`)
- `docker compose up -d --force-recreate agenthub-server` to pick up the Infisical creds
- Prints two sets of admin credentials (AgentHub + Infisical) and the login URL

The Infisical bootstrap step is the one most likely to take a while — first boot of the Infisical Postgres needs 30–60 seconds for migrations.

## Where full install docs live

This is the in-app summary. The authoritative install documents are in the repo:

- **Humans:** [`docs/install/humans.md`](https://github.com/physikal/agenthubv2/blob/main/docs/install/humans.md) — the step-by-step with screenshots.
- **Agents:** [`docs/install/agents.md`](https://github.com/physikal/agenthubv2/blob/main/docs/install/agents.md) — env-var-driven headless install for other agents driving AgentHub's installer.
- **Installer internals:** [`docs/install/installer-flow.md`](https://github.com/physikal/agenthubv2/blob/main/docs/install/installer-flow.md) — which step maps to which env var and what happens under the hood.

## Reinstalling / upgrading

Re-running the install script is **idempotent**:

- If `compose/.env` is present, the installer **reuses its secrets** (Infisical encryption key, DB/Redis passwords, machine-identity creds, admin password) so the re-install stays consistent with the data volumes already on disk. An already-bootstrapped Infisical is detected and the bootstrap step is skipped.
- If the data volumes exist but `compose/.env` is **gone** (so the secrets can't be recovered), the installer **refuses** with guidance rather than minting fresh secrets that wouldn't match the existing Infisical Postgres — which would otherwise hang the install. Recover the `.env` (or `agenthub restore-install`), **or** pass `--reset`.

`--reset` (or `AGENTHUB_RESET=1`) tears down the stack and **wipes the install data volumes** (SQLite DB, Infisical secrets, TLS certs — *not* per-user `/home/coder` volumes), then installs fresh:

```bash
./scripts/install.sh --reset
# or via the one-liner:  curl -fsSL https://.../quick-install.sh | bash -s -- --reset
```

If you change your mind about a mode without reinstalling, use `agenthub reconfigure-access` (for lan↔public) or edit `compose/.env` and `docker compose up -d --force-recreate`.

To upgrade, use the Web UI **Settings → Version → Update now** button, or run `agenthub update` on the host. Both share the same code path. See [Updates](/docs/operators/updates/).

To wipe **everything** including every user's home directory, run `agenthub uninstall` then reinstall, or see the [troubleshooting "wipe everything"](/docs/operators/troubleshooting/#how-do-i-wipe-everything-and-start-over) entry.
