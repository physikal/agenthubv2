#!/usr/bin/env bash
#
# AgentHub v2 install script.
#
# Wraps the bootstrap behind one command so the README can say "clone + run":
#   1. pnpm install + build the installer package
#   2. Runs the installer — TUI by default, `--non-interactive` passes through
#      to the Node process and consumes env vars instead.
#
# The docker image builds (server / workspace / updater) now run inside the
# installer engine, not here; it reads AGENTHUB_SERVER_IMAGE and
# AGENTHUB_WORKSPACE_IMAGE to skip any image pinned to a published tag.
#
# Exit codes: same as the installer (0=ok, 2=missing required env var,
# 3=install failure). Prereq failures surface as 1.
#
# Pass --reset (or set AGENTHUB_RESET=1) to wipe existing AgentHub data volumes
# before installing — needed when re-installing onto a host whose compose/.env
# was lost. DESTROYS the SQLite DB, all Infisical secrets, and TLS certs.

set -euo pipefail

# Surface ANY premature exit with the failing line number — historically
# this script's prereq checks could exit silently when stderr got eaten
# by a pty race in the curl|bash|exec chain, producing a "just stops at
# launching installer" bug. We capture LINENO via an ERR trap (where
# $LINENO is the failing line) into _fail_line, then format the message
# in the EXIT trap (where $LINENO would otherwise be the trap's own
# declaration line — a subtle bash footgun). Writes to both stdout and
# stderr so we still see something even if one fd is misbehaving.
_fail_line=0
trap '_fail_line=$LINENO' ERR
trap '_rc=$?; if [[ $_rc -ne 0 ]]; then
  printf "\n[install.sh] aborted (exit %d) near line %d: %s\n" "$_rc" "$_fail_line" "${BASH_COMMAND:-unknown}"
  printf "[install.sh] aborted (exit %d) near line %d: %s\n" "$_rc" "$_fail_line" "${BASH_COMMAND:-unknown}" >&2
fi' EXIT

cd "$(dirname "$0")/.."

# --reset → AGENTHUB_RESET=1 so the installer engine (resetRequested) sees it
# regardless of how argv is forwarded. The flag also passes through to node via
# "$@"; setting the env here keeps the two in sync.
for arg in "$@"; do
  if [[ "$arg" == "--reset" ]]; then
    export AGENTHUB_RESET=1
    echo "[install.sh] --reset: existing AgentHub data volumes will be wiped before install"
  fi
done

# Print each prereq check to stdout BEFORE the check runs. If anything
# exits unexpectedly, the last "checking X" line tells us where it died
# even if the conditional's error message never makes it to the log.
echo "[install.sh] checking pnpm..."
if ! command -v pnpm >/dev/null 2>&1; then
  echo "pnpm not found. Install it:" >&2
  echo "  sudo corepack enable && corepack prepare pnpm@10.12.1 --activate" >&2
  exit 1
fi

echo "[install.sh] checking docker binary..."
if ! command -v docker >/dev/null 2>&1; then
  echo "docker not found. See docs/install/humans.md for prereqs." >&2
  exit 1
fi

echo "[install.sh] checking docker daemon reachable..."
if ! docker info >/dev/null 2>&1; then
  echo "docker daemon unreachable. Is the service running? Are you in the 'docker' group for THIS shell? (usermod -aG docker requires re-login or 'sg docker -c ...' to take effect)" >&2
  exit 1
fi

# Bootstrap the installer package quietly. Verbose output (pnpm + build) goes
# to a log; on success we print one line, on failure we surface the log path
# plus a tail so the operator can diagnose without scrolling a wall of output.
INSTALL_LOG="${TMPDIR:-/tmp}/agenthub-bootstrap-$(date +%s).log"
printf 'Preparing installer… '
if pnpm install --filter '@agenthub/installer...' --prefer-offline >>"$INSTALL_LOG" 2>&1 \
   && pnpm --filter @agenthub/installer build >>"$INSTALL_LOG" 2>&1; then
  printf 'done\n'
else
  printf 'FAILED\n' >&2
  echo "See $INSTALL_LOG" >&2
  tail -20 "$INSTALL_LOG" >&2
  exit 1
fi

# The Ink installer engine builds the docker images (server / workspace /
# updater) itself, so the shell no longer shells out to `docker build`. We
# still resolve + export the image tags: the engine reads them via
# imageBuildSpecs(process.env) to skip building any image pinned to a
# published tag (an unset tag means "build :local").
export AGENTHUB_SERVER_IMAGE="${AGENTHUB_SERVER_IMAGE:-agenthubv2-server:local}"
export AGENTHUB_WORKSPACE_IMAGE="${AGENTHUB_WORKSPACE_IMAGE:-agenthubv2-workspace:local}"

# --- Install the `agenthub` CLI onto PATH + state file ---------------------
# Gives the operator a single command for update/status/logs/restart after
# the install is done. Idempotent: safe to re-run across upgrades.
SUDO=""
[[ "$(id -u)" -ne 0 ]] && SUDO="sudo"
AGENTHUB_INSTALL_DIR="$(pwd)"

# Resolve the "install owner" — the uid:gid that owns the checkout and that
# post-update chown should restore. Priority:
#   1. SUDO_{UID,GID} — set by sudo when the operator did `sudo ./install.sh`
#   2. current user — non-sudo invocations run as the operator directly
#   3. stat scripts/install.sh — fallback when running as root without sudo
#      context (e.g. `sudo -i` then plain invocation); captures whichever
#      user `git clone`'d the repo.
# Used by scripts/agenthub's EXIT trap to chown repo files back after any
# root-side git/docker write, including inside the updater container where
# there is no SUDO_UID or live user to infer.
if [[ -n "${SUDO_UID:-}" ]]; then
  AGENTHUB_OWNER="${SUDO_UID}:${SUDO_GID:-$SUDO_UID}"
elif [[ "$(id -u)" -ne 0 ]]; then
  AGENTHUB_OWNER="$(id -u):$(id -g)"
else
  AGENTHUB_OWNER="$(stat -c '%u:%g' scripts/install.sh)"
fi
export AGENTHUB_OWNER

echo "=== installing agenthub CLI → /usr/local/bin/agenthub ==="
$SUDO install -m 0755 scripts/agenthub /usr/local/bin/agenthub
$SUDO mkdir -p /etc/agenthub
$SUDO tee /etc/agenthub/config >/dev/null <<EOF
# Generated by agenthub-install — used by /usr/local/bin/agenthub.
AGENTHUB_DIR=$AGENTHUB_INSTALL_DIR
AGENTHUB_OWNER=$AGENTHUB_OWNER
EOF
$SUDO chmod 0644 /etc/agenthub/config

echo "=== running installer ==="
exec node packages/installer/dist/index.js "$@"
