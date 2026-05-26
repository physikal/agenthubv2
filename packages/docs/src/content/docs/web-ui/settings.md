---
title: Settings
description: Your account, password, and (for admins) the Version + Update panel.
---

**Settings** is where you manage your own AgentHub account and, if you're an admin, the install itself.

## Account

- **Display name** — optional label shown in the sidebar and in the user list.
- **Username** — your login handle. Not editable post-creation.
- **Email** — optional, informational only (no email is ever sent by AgentHub; this is for your own records).

## Change password

Standard current-password + new-password + confirm form. Minimum 8 characters, no other rules enforced (the hashing is bcrypt with a sane cost factor, so a long passphrase is the sensible move).

On **first login** you don't have to come here — AgentHub forces the change with a full-screen gate before the app loads, so the install's default password (`AHub123*&`) can't be left in place. This Settings form is for changing it again later.

## Version panel (admin only)

At the bottom of the page, admins see a **Version** panel. It displays:

- **Current commit** — the SHA your install is running, with short message.
- **Latest on `origin/main`** — the latest commit in the upstream repo, fetched live.
- **Pending commits** — the list of commits between yours and upstream, with author + message.

If **Pending commits** is non-empty, the **Update now** button is live.

### Update now

Clicking **Update now** opens a progress modal with four phases — **Fetching latest code** → **Rebuilding images** → **Restarting server** → **Ready** — a live elapsed-time counter, and a scrollable **Build log** pane that streams docker-build output in real time so you can see exactly what stage is running.

Under the hood the server spawns a one-shot `agenthubv2-updater:local` container that:

1. `git pull` inside the repo mount (`/repo` in the server container).
2. `docker build` any images whose source changed.
3. `docker compose up -d` to land config drift.
4. `docker compose up -d --force-recreate agenthub-server` with the new image.
5. Runs any pending DB migrations.
6. Exits.

The server reboots during step 4, so the stream briefly disconnects. The modal's phase detection combines `/repo` SHA changes with the server process's `serverStartedAt` timestamp, so it only flips to **Ready** once the new image is actually serving. Typical runtime: 5–10s for a no-source-change release, 3–8 min for a server-image rebuild, up to 15 min for a cold double rebuild. The modal has a 20-minute safety timeout.

You can hit **Hide** to dismiss the modal while the update runs — a banner on the Version card re-opens it. When the new server is healthy, a **Reload now** button applies a cache-buster and loads the fresh frontend.

Same code path as `agenthub update` from the host shell — both spawn the same updater image, so fixes land identically no matter which trigger you use.

See [Updates](/docs/operators/updates/) for the failure modes.

## Access (admin only)

The **Access** card shows the current access mode (`lan` or `public`) and TLS resolver, plus a **Reconfigure** button that walks you through switching modes without dropping back to the shell. The same flow is available via `agenthub reconfigure-access` on the host.

- **Mode** — `lan` means plain HTTP on `:80`, no TLS. `public` means Let's Encrypt HTTPS via `public-alpn` (port :443 reachable from the internet) or `dns-01` (DNS provider API token).
- **Resolver / Issuer / Expiry** — only meaningful in `public` mode. In `lan` mode these are empty.

The card also surfaces a **migration banner** when your install was created on a deprecated TLS mode that the current code no longer supports (e.g., the removed `self-ca` mode); clicking it walks you through the one-step migration to `lan` or `public`.

See [Access modes](/docs/operators/access-modes/) for the lan-vs-public choice.

## Platform Backup (admin only)

The **Platform Backup** page under Admin lets admins configure where install-state bundles get pushed (Backblaze B2 or any S3-compatible: Cloudflare R2, MinIO, Wasabi, Storj, AWS S3), trigger one-off backups, view history, and run dry-run + apply restores.

- **B2 Configuration** — paste your Key ID, Application Key, bucket name, and path prefix. Click **Test connection** to confirm rclone can reach the bucket.
- **Retention** — keep the N most recent bundles; older ones are pruned from both local and remote storage after each successful run. Default: 10.
- **Run backup now** — produces a `tar.gz` of `compose/.env` + SQLite + Infisical Postgres, written locally to `/data/install-backups/` and pushed to remote storage if configured.
- **History** — last 50 backup + restore runs. Local bundles are downloadable from this table.
- **Restore from backup** — dry-run first to surface conflicts (existing users, active sessions, encryption-key mismatch), then apply. Restore runs in a one-shot temp container so the live stack can restart cleanly.

Same code paths as `agenthub backup-install` / `agenthub restore-install` from the host. See [Install Backup](/docs/operators/install-backup/) for the full setup walkthrough.

## Where this data lives

- **Account fields** — SQLite `users` table.
- **Password** — `users.password_hash` (bcrypt).
- **Version info** — fetched live from git, not stored.

## Things the Settings page doesn't do

- **Delete your account.** That's an admin-only operation on the Users page. Self-delete isn't exposed (too easy to foot-gun).
- **Manage your sessions.** See the [Sessions page](/docs/web-ui/sessions/).
- **Manage other users.** Admin → Users.

## Logging out

The **Logout** button is in the sidebar footer. It clears your `session_token` cookie and the in-memory auth store. Workspace containers are left running — your home volume is untouched.
