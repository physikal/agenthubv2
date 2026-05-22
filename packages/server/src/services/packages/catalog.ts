/**
 * Installable coding-agent CLI catalog.
 *
 * Essentials (essential: true) are auto-installed into the user's
 * /home/coder/.local/bin by the agent daemon on every session-active.
 * Idempotent: an already-present binary is skipped. Non-essential
 * entries (e.g. MiniMax, Droid) install only when the user clicks
 * "Install" in the Packages page.
 *
 * Adding a new installable package: append a manifest entry here.
 * The install command templates live in
 * `packages/agent/src/package-ops.ts` — this file only describes WHAT
 * to install, not HOW.
 */

export type InstallMethod = "npm" | "curl-sh" | "binary";

export type InstallSpec =
  | { method: "npm"; npmPackage: string }
  | {
      method: "curl-sh";
      scriptUrl: string;
      scriptEnv?: Readonly<Record<string, string>>;
    }
  | { method: "binary"; url: string; stripComponents?: number };

export interface PackageManifest {
  /** Stable slug — URL-safe, matches `/^[a-z][a-z0-9-]{0,63}$/`. */
  id: string;
  /** Human display name. */
  name: string;
  description: string;
  homepage?: string;
  /** Auto-installed by the agent daemon on session-active if missing. */
  essential?: boolean;
  /** Executable name on PATH after install (for verify + cleanup). */
  binName: string;
  /** Argv used to capture the installed version for display. */
  versionCmd: readonly string[];
  install: InstallSpec;
}

const PACKAGE_ID_RE = /^[a-z][a-z0-9-]{0,63}$/;

const MANIFESTS: readonly PackageManifest[] = [
  {
    id: "claude-code",
    name: "Claude Code",
    description: "Anthropic's official coding agent CLI.",
    homepage: "https://docs.claude.com/en/docs/claude-code/overview",
    essential: true,
    binName: "claude",
    versionCmd: ["claude", "--version"],
    install: { method: "npm", npmPackage: "@anthropic-ai/claude-code" },
  },
  {
    id: "opencode",
    name: "OpenCode",
    description: "Multi-model coding agent CLI.",
    homepage: "https://opencode.ai",
    essential: true,
    binName: "opencode",
    versionCmd: ["opencode", "--version"],
    install: { method: "npm", npmPackage: "opencode-ai" },
  },
  {
    id: "minimax",
    name: "MiniMax",
    description: "MiniMax agent CLI (invoked via `mmx` or `claude-minimax`).",
    homepage: "https://www.minimax.io",
    binName: "mmx",
    versionCmd: ["mmx", "--version"],
    install: { method: "npm", npmPackage: "mmx-cli" },
  },
  {
    id: "droid",
    name: "Droid (Factory AI)",
    description: "Factory AI's autonomous coding agent CLI.",
    homepage: "https://app.factory.ai",
    binName: "droid",
    versionCmd: ["droid", "--version"],
    install: {
      method: "curl-sh",
      scriptUrl: "https://app.factory.ai/cli",
    },
  },
  {
    id: "codex",
    name: "OpenAI Codex",
    description: "OpenAI's official Codex coding agent CLI.",
    homepage: "https://github.com/openai/codex",
    essential: true,
    binName: "codex",
    versionCmd: ["codex", "--version"],
    install: { method: "npm", npmPackage: "@openai/codex" },
  },
  {
    id: "grok",
    name: "Grok CLI",
    description: "xAI's Grok coding agent CLI.",
    homepage: "https://x.ai/cli",
    binName: "grok",
    versionCmd: ["grok", "--version"],
    install: {
      method: "curl-sh",
      scriptUrl: "https://x.ai/cli/install.sh",
      // The xAI installer defaults to $HOME/.grok/bin and ignores the
      // generic INSTALL_DIR/PREFIX/XDG_BIN_HOME vars the agent sets — only
      // GROK_BIN_DIR redirects it. Point it at the agent's LOCAL_BIN
      // (packages/agent/src/package-ops.ts) so the `grok` binary lands where
      // assertBinaryPresent looks; otherwise install reports a false failure.
      scriptEnv: { GROK_BIN_DIR: "/home/coder/.local/bin" },
    },
  },
];

function validateManifest(m: PackageManifest): void {
  if (!PACKAGE_ID_RE.test(m.id)) {
    throw new Error(`invalid package id: ${m.id}`);
  }
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(m.binName)) {
    throw new Error(`invalid binName for ${m.id}: ${m.binName}`);
  }
  if (m.versionCmd.length === 0) {
    throw new Error(`empty versionCmd for ${m.id}`);
  }
  if (m.install.method === "curl-sh" || m.install.method === "binary") {
    const url = m.install.method === "curl-sh"
      ? m.install.scriptUrl
      : m.install.url;
    if (!url.startsWith("https://")) {
      throw new Error(`${m.id}: install url must be https`);
    }
  }
  if (m.install.method === "npm") {
    if (!/^(@[a-z0-9-]+\/)?[a-z0-9][a-z0-9._-]{0,213}$/.test(m.install.npmPackage)) {
      throw new Error(`${m.id}: invalid npm package name`);
    }
  }
}

for (const m of MANIFESTS) validateManifest(m);

const CATALOG = new Map(MANIFESTS.map((m) => [m.id, m] as const));

export function listCatalog(): readonly PackageManifest[] {
  return MANIFESTS;
}

export function getPackage(packageId: string): PackageManifest | undefined {
  return CATALOG.get(packageId);
}
