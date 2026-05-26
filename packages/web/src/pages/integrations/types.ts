export type Provider =
  | "cloudflare"
  | "digitalocean"
  | "digitalocean-apps"
  | "docker"
  | "dokploy"
  | "github"
  | "ai-anthropic"
  | "ai-minimax"
  | "ai-openai";

export const PROVIDER_LABEL: Record<Provider, string> = {
  cloudflare: "Cloudflare DNS",
  digitalocean: "DigitalOcean (Droplets)",
  "digitalocean-apps": "DigitalOcean App Platform",
  docker: "Docker host",
  dokploy: "Dokploy",
  github: "GitHub",
  "ai-anthropic": "Anthropic API",
  "ai-minimax": "MiniMax",
  "ai-openai": "OpenAI",
};

// Compute providers have a hosting node to provision/destroy. DO Apps +
// GitHub are PaaS/auth — no per-infra provisioning step.
export const COMPUTE_PROVIDERS: ReadonlySet<Provider> = new Set(["docker", "digitalocean", "dokploy"]);

export interface InfraConfig {
  id: string;
  name: string;
  provider: Provider;
  config: Record<string, string | undefined>;
  hostingNodeIp: string | null;
  hostingNodeId: string | null;
  status: string;
  statusDetail: string | null;
}

export interface StatusResponse {
  status: string;
  statusDetail: string | null;
  hostingNodeIp: string | null;
  hostingNodeId: string | null;
}

export interface GithubInstallation {
  id: string;
  installationId: number;
  accountLogin: string;
  accountType: "User" | "Organization";
  repositorySelection: "all" | "selected";
  suspendedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
}

export interface GithubIntegrationStatus {
  registered: boolean;
  installations: GithubInstallation[];
}

// Admin-only — populated from /api/admin/github-app/status so the
// registration panel can link out to the App's page on GitHub and offer
// re-register / unregister controls. Non-admins can't hit that endpoint
// (it's behind the admin middleware) and get `null` here.
export interface GithubAppAdminStatus {
  registered: boolean;
  appId?: number;
  slug?: string;
  name?: string;
  htmlUrl?: string;
}

export const STATUS_DOT: Record<string, string> = {
  pending: "bg-zinc-500",
  provisioning: "bg-yellow-400",
  ready: "bg-green-400",
  error: "bg-red-400",
};

export const STATUS_COLOR: Record<string, string> = {
  pending: "text-zinc-500",
  provisioning: "text-yellow-400",
  ready: "text-green-400",
  error: "text-red-400",
};

export const STATUS_LABEL: Record<string, string> = {
  ready: "Ready",
  provisioning: "Provisioning...",
  error: "Failed",
  pending: "Not provisioned",
};
