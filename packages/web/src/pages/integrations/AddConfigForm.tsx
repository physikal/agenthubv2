import { useState } from "react";
import { api } from "../../lib/api.ts";
import { type Provider } from "./types.ts";

type FieldValues = Record<string, string>;

function renderFields(
  provider: Provider,
  values: FieldValues,
  setValue: (key: string, value: string) => void,
): React.ReactNode {
  const input = (
    key: string,
    label: string,
    placeholder: string,
    type: "text" | "password" = "text",
    span?: 1 | 2,
  ) => (
    <div className={span === 2 ? "col-span-2" : undefined}>
      <label className="block text-xs text-zinc-500 mb-1">{label}</label>
      <input
        type={type}
        value={values[key] ?? ""}
        onChange={(e) => setValue(key, e.target.value)}
        placeholder={placeholder}
        className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm focus:border-purple-500 focus:outline-none"
      />
    </div>
  );

  const textarea = (key: string, label: string, placeholder: string) => (
    <div className="col-span-2">
      <label className="block text-xs text-zinc-500 mb-1">{label}</label>
      <textarea
        value={values[key] ?? ""}
        onChange={(e) => setValue(key, e.target.value)}
        placeholder={placeholder}
        rows={4}
        className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm font-mono focus:border-purple-500 focus:outline-none"
      />
    </div>
  );

  switch (provider) {
    case "cloudflare":
      return (
        <>
          {input("apiToken", "API Token", "CF API token", "password")}
          {input("zoneId", "Zone ID", "Zone ID from CF dashboard")}
        </>
      );
    case "digitalocean":
      return (
        <>
          {input("apiToken", "API Token", "dop_v1_...", "password", 2)}
          {input("region", "Region", "sfo3, nyc3, lon1…")}
          {input("size", "Size (optional)", "s-2vcpu-4gb")}
          {input("image", "Image (optional)", "docker-20-04")}
          {input("sshKeyId", "SSH Key ID", "numeric ID or fingerprint")}
        </>
      );
    case "docker":
      return (
        <>
          {input("hostIp", "Host IP or hostname", "1.2.3.4", "text", 2)}
          {input("sshUser", "SSH user (optional)", "root", "text", 2)}
          {textarea("sshPrivateKey", "SSH Private Key", "-----BEGIN OPENSSH PRIVATE KEY-----")}
        </>
      );
    case "dokploy":
      return (
        <>
          {input("baseUrl", "Base URL", "https://dokploy.example.com", "text", 2)}
          {input("apiToken", "API Token", "Dokploy API token", "password", 2)}
          {input("projectId", "Project ID", "proj_...")}
          {input("environmentId", "Environment ID", "env_...")}
          {input(
            "publicHost",
            "Public Host (optional)",
            "IP or hostname agents should point DNS at — leaves the baseUrl host as default",
            "text",
            2,
          )}
        </>
      );
    case "digitalocean-apps":
      return (
        <>
          {input("apiToken", "API Token", "dop_v1_... with app:* scopes", "password", 2)}
          {input("region", "Region (optional)", "nyc, sfo3, lon1 — defaults to nyc")}
        </>
      );
    case "github":
      return (
        <>
          <div className="col-span-2 text-xs text-yellow-400/90 bg-yellow-500/5 border border-yellow-500/20 rounded px-3 py-2">
            <strong>Deprecated — scheduled for removal on 2026-09-01.</strong>{" "}
            Use the <strong>GitHub App</strong> card at the top of this page instead:
            per-repo scoped, auto-rotating 1-hour tokens, revokes instantly on uninstall,
            no password management. The one remaining use case for this PAT form is
            creating brand-new repos (the App deliberately doesn't request{" "}
            <code>administration:write</code>). If you need that, open an issue so we
            can track it before removal.
          </div>
          {input(
            "pat",
            "Personal Access Token",
            "ghp_... or github_pat_... with contents:write + administration:write + pages:write",
            "password",
            2,
          )}
          {input("owner", "Owner (user or org)", "your-github-login", "text", 2)}
        </>
      );
    case "ai-anthropic":
      return (
        <>
          {input("apiKey", "API Key", "sk-ant-...", "password", 2)}
        </>
      );
    case "ai-minimax":
      return (
        <>
          {input("apiKey", "API Key", "your MiniMax API key", "password", 2)}
          {input(
            "baseUrl",
            "Base URL (optional)",
            "https://api.minimax.io/anthropic — defaults to this",
            "text",
            2,
          )}
        </>
      );
    case "ai-openai":
      return (
        <>
          {input("apiKey", "API Key", "sk-...", "password", 2)}
        </>
      );
  }
}

export function AddConfigForm({ onCreated }: { onCreated: () => void }) {
  const [provider, setProvider] = useState<Provider>("cloudflare");
  const [name, setName] = useState("");
  const [values, setValues] = useState<FieldValues>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  const setValue = (key: string, value: string) => {
    setValues((prev) => ({ ...prev, [key]: value }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) { setMessage({ text: "Name required", error: true }); return; }

    // Strip empty values so backend's validation sees only provided fields.
    const config: Record<string, string> = {};
    for (const [k, v] of Object.entries(values)) {
      if (k && v.trim()) config[k] = v.trim();
    }

    setSaving(true);
    setMessage(null);
    try {
      const res = await api("/api/infra", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), provider, config }),
      });
      if (res.ok) {
        setMessage({ text: "Created", error: false });
        setName("");
        setValues({});
        onCreated();
      } else {
        const body = (await res.json()) as { error?: string };
        setMessage({ text: body.error ?? "Failed", error: true });
      }
    } catch {
      setMessage({ text: "Failed", error: true });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-xs text-zinc-500 mb-1">Name</label>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. cf-prod, do-staging, home-docker"
            className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm focus:border-purple-500 focus:outline-none"
          />
        </div>
        <div>
          <label className="block text-xs text-zinc-500 mb-1">Provider</label>
          <select
            value={provider}
            onChange={(e) => {
              setProvider(e.target.value as Provider);
              setValues({});
              setMessage(null);
            }}
            className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm focus:border-purple-500 focus:outline-none"
          >
            <optgroup label="Compute">
              <option value="docker">Docker host</option>
              <option value="digitalocean">DigitalOcean (Droplets)</option>
              <option value="digitalocean-apps">DigitalOcean App Platform</option>
              <option value="dokploy">Dokploy</option>
            </optgroup>
            <optgroup label="DNS / VCS / Storage">
              <option value="cloudflare">Cloudflare DNS</option>
              <option value="github">GitHub</option>
            </optgroup>
            <optgroup label="AI Providers">
              <option value="ai-anthropic">Anthropic API</option>
              <option value="ai-minimax">MiniMax</option>
              <option value="ai-openai">OpenAI</option>
            </optgroup>
          </select>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        {renderFields(provider, values, setValue)}
      </div>

      {message && (
        <p className={`text-sm ${message.error ? "text-red-400" : "text-green-400"}`}>{message.text}</p>
      )}

      <button
        type="submit"
        disabled={saving || !name.trim()}
        className="w-full py-2 text-sm font-medium bg-purple-600 text-white rounded-lg hover:bg-purple-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
      >
        {saving ? "Creating..." : "Add integration"}
      </button>
    </form>
  );
}
