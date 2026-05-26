---
title: Security & hardening
description: How AgentHub isolates workspaces, protects secrets, and locks down the web surface — and the tradeoffs it makes on purpose.
---

AgentHub runs untrusted code. That's the whole point — a coding agent writes and executes whatever it needs inside a workspace. So the platform is built so that a session can do its job without being able to read another user's files, lift your provider secrets off disk, or reach back into the host. This page is the honest inventory: what's hardened, how, and where the deliberate tradeoffs are.

Everything here is implemented in the open. Where a claim maps to a specific file, it's linked to the source on GitHub.

## The trust model

AgentHub is **single-tenant**: one operator running it for themselves or a small, trusted team. There is no tenant isolation between users beyond the OS/container boundary, no billing surface, and no SSO. Admins can create other users and wipe their data. If you need a multi-tenant SaaS with mutually distrusting customers, AgentHub is the wrong tool.

Within that model, the design goals are:

- **Your hardware, your data.** Everything runs on the one box you installed on — no control plane, no external registry, no phoning home. No API keys leave your network unless you put them somewhere that sends them.
- **Workspaces are disposable and isolated.** A session is a container that can be destroyed and rebuilt without touching your files or anyone else's.
- **Secrets live in one vault, not scattered across config files.** Provider credentials sit in Infisical, encrypted at rest, never in the app database.
- **The web surface assumes a hostile network.** Even on a LAN, the auth and CSRF model treat every request as potentially forged.

## Workspace isolation

Each session is a full Debian container, and the platform fences it off several ways:

**Per-session Docker network.** Every workspace gets its own bridge network (`agenthub-ws-net-<id>`), created at provision time. The AgentHub server joins each network under a hostname alias so the workspace can reach the server — but workspaces are on *different* networks and cannot talk to each other. One compromised session can't scan or pivot into another. (Implemented in [`provisioner/docker.ts`](https://github.com/physikal/agenthubv2/blob/main/packages/server/src/services/provisioner/docker.ts).)

**Runs as a non-root user.** Inside the container you're the `coder` user (uid 1000), not root. The agent daemon that manages the workspace runs as root, but it hands every file it creates in your home back to `coder` — so credentials and configs are owned by you, not root. `coder` has passwordless `sudo` for convenience (it's your sandbox), but the *default* posture is unprivileged.

**Fail-closed agent token.** Each session is issued a unique `AGENT_TOKEN`. The workspace entrypoint **refuses to start an unauthenticated terminal** if the token is missing, rather than coming up open. The browser terminal (ttyd), the agent's control WebSocket, and its internal file server all require that token, compared in constant time to avoid timing attacks. (See [`agent-workspace-entrypoint.sh`](https://github.com/physikal/agenthubv2/blob/main/docker/agent-workspace-entrypoint.sh) and the agent's `file-server.ts` / `ws-server.ts`.)

**Sandboxed package installs.** The Packages page installs CLIs *inside* the workspace container, never on the host, into your per-user home volume. The agent's file server only serves paths under an allow-list (`/home/coder`, `/tmp`), with symlinks resolved through `realpath` so a crafted path can't escape the sandbox.

## Secrets never sit in plaintext

**Infisical is the only secret store.** Every provider credential AgentHub manages — Cloudflare, DigitalOcean, Backblaze B2, Dokploy, per-user AI keys — lives in Infisical at `/users/{userId}/...`, encrypted at rest with `INFISICAL_ENCRYPTION_KEY`. The SQLite database stores only *metadata and references* (which provider, which path), never the secret value. A leaked copy of `agenthub.db` exposes no provider tokens. See [Why Infisical](/docs/infisical/overview/).

**Workspace secrets are write-only.** Per-user env vars you inject into your sessions ([Workspace secrets](/docs/web-ui/secrets/#workspace-secrets)) are stored in Infisical and returned to the UI by *name only* — the list endpoint never echoes a value back. To rotate, you replace; you can't read.

**GitHub tokens never touch the workspace disk.** When a GitHub App installation is active, git operations authenticate through a credential helper that mints a fresh, 1-hour installation token from the server *per operation*. The raw token lives only in the lifetime of a single `git` invocation — it is never written to `~/.gitconfig`, `~/.git-credentials`, or anywhere on the volume. (See [GitHub App](/docs/integrations/github-app/) and the agent's `github-credentials.ts`.)

## Web authentication

**Cookie sessions, HttpOnly.** Auth is a server-side session token in an `HttpOnly` cookie (not a JWT in JS-readable storage), so XSS can't exfiltrate it. The cookie gets the `Secure` flag automatically when you're served over HTTPS. This also means the WebSocket terminal upgrade is authenticated by the same cookie — no separate token handoff.

**CSRF: double-submit + origin check.** State-changing requests must carry a `X-CSRF-Token` header matching the `csrf_token` cookie, *and* present a trusted `Origin` (an allow-listed origin, or a same-origin host match). The double-submit token is what makes this work for the ~98% of installs that are LAN-by-IP with no fixed domain. Login and logout are exempt from the token check (a stale cookie shouldn't lock you out of re-authenticating) but are still guarded by the origin check.

**Login rate limiting.** Failed logins are capped per client IP per minute, returning HTTP 429 past the threshold, to blunt password guessing.

**Timing-safe password checks.** Login always runs a bcrypt comparison — against a dummy hash even when the username doesn't exist — so an attacker can't distinguish "no such user" from "wrong password" by response time.

**Forced password change on first login.** The seeded admin account is flagged `mustChangePassword`; until it's changed, every protected API route returns 403. A default install can't sit on its default password by accident.

## Network & outbound safety

AgentHub makes outbound HTTP calls to provider APIs and to user-supplied URLs (a Dokploy base URL, provider endpoints during **Verify**). An **SSRF guard** resolves the target and rejects loopback (`127.0.0.0/8`, `::1`) and link-local (`169.254.0.0/16`, `fe80::/10`) addresses — including the cloud metadata endpoint at `169.254.169.254` — before any fetch. (See [`ssrf-guard.ts`](https://github.com/physikal/agenthubv2/blob/main/packages/server/src/services/ssrf-guard.ts).)

Private RFC 1918 ranges (`10/8`, `172.16/12`, `192.168/16`) are **intentionally allowed** — a LAN-hosted Dokploy or a self-hosted AI endpoint is a legitimate target on most installs. That's a deliberate tradeoff, not an oversight; see below.

## Host exposure & the Docker socket

The biggest single risk in the default topology is the Docker socket. In `docker` provisioner mode, the server container mounts `/var/run/docker.sock` so it can spawn workspaces — and socket access is root-equivalent on the host.

AgentHub makes that an explicit, opt-in decision rather than a silent default: the server **refuses to start** if it detects a mounted socket unless `AGENTHUB_ALLOW_SOCKET_MOUNT=true` is set (the installer wires this for you in `docker` mode) or an explicit TCP `DOCKER_HOST` is configured. If you don't want the socket exposed at all, two supported topologies remove it:

- **Rootless Docker** — point AgentHub at a rootless daemon over TCP; no socket mount, unprivileged runtime.
- **`dokploy-remote` mode** — Dokploy owns the Docker daemon on a separate box; the AgentHub host runs no Docker at all.

See [Deployment topology](/docs/operators/deployment-topology/) for both.

## Transport security

In `public` access mode, Traefik provisions and renews a Let's Encrypt certificate (TLS-ALPN-01 or DNS-01). In the default `lan` mode there's no TLS — that's the right call for the ~99% of installs reachable only on a trusted LAN by IP. The server sets standard security headers (`X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`).

**HSTS is deliberately off.** A single browser visit to an `https://` URL with HSTS pins that browser to HTTPS for months — which bricks access for an operator who legitimately runs plain `http://` on their LAN. Leaving HSTS off keeps the LAN-first default usable. See [Access modes](/docs/operators/access-modes/).

## Tradeoffs we make on purpose

Security is a set of choices, and a few of AgentHub's are worth stating plainly so you can decide if they fit your threat model:

| Tradeoff | Why | What to do if it doesn't fit you |
|---|---|---|
| **Install-backup bundles are unencrypted** | They rely on B2 bucket ACLs + filesystem perms; encryption is a planned opt-in. The bundle contains `compose/.env` and an Infisical dump. | Restrict the B2 key/bucket; treat the bundle as a secret; rotate everything if a host is compromised. |
| **SSRF guard allows private/LAN IPs** | Self-hosted Dokploy and AI endpoints on your LAN are common, legitimate targets. | If you don't use LAN targets, you can run AgentHub on a host with no route to sensitive internal services. |
| **HSTS disabled** | Keeps the LAN-HTTP default from pinning browsers to HTTPS. | Front AgentHub with your own proxy that sets HSTS if you're public-only. |
| **Docker socket mounted (default mode)** | Simplest single-box install. | Use rootless Docker or `dokploy-remote`. |
| **`coder` has passwordless sudo** | It's the user's own sandbox container. | Nothing — workspace root doesn't cross the container boundary; isolation is at the container/network layer. |
| **One shared home volume per user** | Sessions resume exactly where you left off. | Run one active session per user (multiple concurrent sessions share the volume and can conflict). |
| **No tenant isolation between users** | Single-tenant by design. | Don't hand accounts to people you wouldn't give a shared Linux box. |

## Reporting a vulnerability

Found something? Open a [GitHub issue](https://github.com/physikal/agenthubv2/issues) (or a private advisory for anything sensitive). AgentHub is single-operator software — there's no bug-bounty program, but security reports are taken seriously and fixed in the open.
