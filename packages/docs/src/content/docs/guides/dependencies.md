---
title: Installing dependencies & customizing your workspace
description: How to install apt packages, language toolchains, and project dependencies in a session — and make the ones you care about survive a rebuild.
---

A workspace is a real Debian container and you're the `coder` user with passwordless `sudo`, so you can install almost anything. The one thing to internalize is **what persists**. Get that right and you'll never lose a toolchain to a session restart.

## The one rule: only `/home/coder` survives

Every session has two filesystems layered together:

| Location | Examples | Survives session end / image upgrade? |
|---|---|---|
| **Your home volume** — `/home/coder` | your code, `~/.local`, `~/.config`, `~/.cargo`, `~/.bashrc`, dotfiles | **Yes** — it's a Docker volume (`agenthub-home-{userId}`) remounted on every session. |
| **The container layer** — `/usr`, `/etc`, `/opt`, everything else | `sudo apt install`, files written outside your home | **No** — wiped when the container is destroyed (End session, or an image rebuild via `agenthub update`). |

So the rule of thumb is: **install into your home directory and it sticks; install into the system and it's gone on the next rebuild.** `~/.local/bin` is already on your `$PATH` in every login shell, which makes it the natural home for binaries.

For the agent CLIs themselves (Claude Code, OpenCode, Codex, …) you don't need any of this — use the [Packages page](/docs/web-ui/packages/), which installs them into your home volume for you.

## System packages (`apt`)

```bash
sudo apt update && sudo apt install -y <package>
```

Works immediately — `coder` has passwordless sudo. But apt installs land in `/usr`, so they **don't survive a rebuild**. That's fine for a one-off (`jq` for a quick script), but for something you want every session, see [Making it stick](#making-it-stick) below.

The image already ships the common build prerequisites — `build-essential` (gcc/make/headers), `git`, `curl`, `wget`, `unzip`, `openssh-client`, `ripgrep`, `fzf`, `tmux` — so native compilation works out of the box. Run `apt list --installed 2>/dev/null` to see the full set.

## Node / npm

**Project dependencies** are the easy case — they persist automatically:

```bash
cd ~/myproject
npm install          # writes node_modules under ~/, on the home volume → persists
```

**Global installs** are the gotcha. `npm install -g` defaults to a system prefix (`/usr`), so it needs `sudo` *and* gets wiped on rebuild. Point npm at your home volume instead — then global installs are both sudo-free and persistent:

```bash
npm config set prefix ~/.local      # one-time, written to ~/.npmrc (persists)
npm install -g pnpm typescript      # now lands in ~/.local/bin, already on PATH
```

`pnpm` and `yarn` follow the same pattern once installed this way.

## Python

Debian 12 marks the system Python as *externally managed* (PEP 668), so a bare `pip install` is blocked by design. Pick one of these, all of which persist:

```bash
# Recommended: a project virtualenv (lives in your project dir → persists)
python3 -m venv .venv && source .venv/bin/activate
pip install requests

# Or a user install (lands in ~/.local → persists, on PATH)
pip install --user ruff

# Or pipx for CLI tools in isolated envs
pip install --user pipx && pipx install httpie
```

Avoid `sudo pip install` / `--break-system-packages` — it writes to the system Python and vanishes on rebuild anyway.

## Other toolchains

Most language installers default to your home directory, so they persist with no extra work — just make sure their `bin` is on `PATH`:

```bash
# Rust — installs to ~/.cargo + ~/.rustup (persists)
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
# rustup adds the PATH line to ~/.bashrc/.profile for you

# Go — install the tarball into ~/.local, then:
echo 'export PATH="$HOME/go/bin:$PATH"' >> ~/.bashrc
```

Anything that installs to `~/.local`, `~/.cargo`, `~/go`, or a project directory is safe across rebuilds.

## Making it stick

For tooling you want in **every** session, you have three durable options:

1. **A `~/.bashrc` bootstrap (most flexible).** Your `~/.bashrc` is on the home volume and runs in every login shell. Add the install or setup there:

   ```bash
   # ~/.bashrc — re-establish a system tool that doesn't persist on its own
   command -v jq >/dev/null || sudo apt-get install -y jq
   ```

   This re-runs the (fast, cached) apt install on each new container so the tool is always present. Use it sparingly — every line here runs on each shell start.

2. **Install into the home volume** (`~/.local`, a venv, `~/.cargo`) — covered above. Nothing to re-run; the bits are already on the volume.

3. **Bake it into the image.** If a tool is broadly useful, it belongs in the workspace image so it's there instantly with no per-session cost. Open an issue or PR against [`docker/Dockerfile.agent-workspace`](https://github.com/physikal/agenthubv2/blob/main/docker/Dockerfile.agent-workspace) — or, if you self-build, add it there and rebuild with `agenthub update`.

## Environment variables & secrets

To get an API token or env var into your shell so the agent (or your code) can use it, don't hardcode it in `~/.bashrc` — use [Workspace secrets](/docs/web-ui/secrets/#workspace-secrets). They're stored encrypted in Infisical and exported into the workspace on session start. Per-user AI keys (`ANTHROPIC_API_KEY`, etc.) are injected automatically from your [Integrations](/docs/web-ui/integrations/) rows.

## Quick reference

| You want to install… | Command | Persists? |
|---|---|---|
| An agent CLI (Claude Code, etc.) | [Packages page](/docs/web-ui/packages/) | Yes |
| A one-off system tool | `sudo apt install <pkg>` | No (rebuild it via `~/.bashrc`) |
| A global npm CLI | `npm config set prefix ~/.local` then `npm i -g <pkg>` | Yes |
| Project node deps | `npm install` in the project | Yes |
| A Python package | venv, or `pip install --user <pkg>` | Yes |
| A Rust/Go toolchain | official installer (defaults to `~/`) | Yes |
| Something for every session, instantly | bake into the workspace image | Yes |

## Related

- [Packages](/docs/web-ui/packages/) — managed install of the agent CLIs.
- [Supporting tools](/docs/clis/supporting-tools/) — what's already on `$PATH`.
- [Sessions · persistence rules](/docs/web-ui/sessions/#persistence-rules) — the full survives-what table.
