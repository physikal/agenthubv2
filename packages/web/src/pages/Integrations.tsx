import { useEffect, useState, useCallback } from "react";
import { api, csrfToken } from "../lib/api.ts";
import { useAuthStore } from "../stores/auth.ts";
import { useAgentStatus } from "../components/agent-auth/useAgentStatus.js";
import { AgentCard } from "../components/agent-auth/AgentCard.js";
import { AgentLoginModal } from "../components/agent-auth/AgentLoginModal.js";
import { ConfigCard } from "./integrations/ConfigCard.tsx";
import { AddConfigForm } from "./integrations/AddConfigForm.tsx";
import { GithubAppCard } from "./integrations/GithubAppCard.tsx";
import type {
  InfraConfig,
  GithubIntegrationStatus,
  GithubAppAdminStatus,
} from "./integrations/types.ts";

export function Integrations() {
  const { user } = useAuthStore();
  const isAdmin = user?.role === "admin";
  const [configs, setConfigs] = useState<InfraConfig[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [ghStatus, setGhStatus] = useState<GithubIntegrationStatus | null>(null);
  const [ghAdminStatus, setGhAdminStatus] = useState<GithubAppAdminStatus | null>(null);
  const [ghBanner, setGhBanner] = useState<
    | { kind: "success"; text: string }
    | { kind: "error"; text: string }
    | null
  >(null);
  const { tools: agentTools, refresh: refreshAgents } = useAgentStatus();
  const [agentModalTool, setAgentModalTool] = useState<{ id: string; displayName: string } | null>(null);

  const onAgentDisconnect = async (id: string) => {
    await fetch(`/api/integrations/agents/${id}/disconnect`, {
      method: "POST",
      credentials: "include",
      headers: { "X-CSRF-Token": csrfToken() },
    });
    await refreshAgents();
  };

  const fetchConfigs = useCallback(async () => {
    try {
      const res = await api("/api/infra");
      if (res.ok) setConfigs((await res.json()) as InfraConfig[]);
    } catch { /* ignore */ }
    finally { setLoading(false); }
  }, []);

  const fetchGhStatus = useCallback(async () => {
    try {
      const res = await api("/api/integrations/github");
      if (res.ok) setGhStatus((await res.json()) as GithubIntegrationStatus);
    } catch {
      // ignore
    }
  }, []);

  const fetchGhAdminStatus = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const res = await api("/api/admin/github-app/status");
      if (res.ok) setGhAdminStatus((await res.json()) as GithubAppAdminStatus);
    } catch {
      // ignore — admin footer silently hides on failure
    }
  }, [isAdmin]);

  useEffect(() => {
    void fetchConfigs();
    void fetchGhStatus();
    void fetchGhAdminStatus();
  }, [fetchConfigs, fetchGhStatus, fetchGhAdminStatus]);

  useEffect(() => {
    const url = new URL(window.location.href);
    // Table-driven banner reader. The if/else-if chain this replaces
    // silently dropped any param after the first match — which would
    // bite when GitHub redirected with both an install param and a
    // register param (a re-register racing with an install). Now we
    // emit the first matching rule's banner and delete ALL matched
    // params from the URL so they don't stick around on refresh.
    const BANNER_RULES = [
      {
        param: "githubInstallAdded", match: "1",
        banner: { kind: "success" as const, text: "GitHub App installed." },
      },
      {
        param: "githubInstallUpdated", match: "1",
        banner: { kind: "success" as const, text: "GitHub App repos updated." },
      },
      {
        param: "githubAppRegistered", match: "1",
        banner: { kind: "success" as const, text: "GitHub App registered." },
      },
      {
        param: "githubInstallError",
        mkBanner: (v: string) => ({ kind: "error" as const, text: `GitHub App install failed: ${v}` }),
      },
      {
        param: "githubAppError",
        mkBanner: (v: string) => ({ kind: "error" as const, text: `GitHub App registration failed: ${v}` }),
      },
    ];
    let firstBanner: { kind: "success" | "error"; text: string } | null = null;
    for (const rule of BANNER_RULES) {
      const v = url.searchParams.get(rule.param);
      if (!v) continue;
      if ("match" in rule && v !== rule.match) continue;
      const banner = "mkBanner" in rule ? rule.mkBanner(v) : rule.banner;
      firstBanner ??= banner;
      url.searchParams.delete(rule.param);
    }
    if (firstBanner) {
      setGhBanner(firstBanner);
      window.history.replaceState({}, "", url.toString());
    }
  }, []);

  if (loading) {
    return (
      <div className="flex-1 overflow-auto p-6">
        <h2 className="text-2xl font-semibold mb-6">Integrations</h2>
        <p className="text-sm text-zinc-500">Loading...</p>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-auto p-6">
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-2xl font-semibold">Integrations</h2>
        <button
          onClick={() => setShowAdd(!showAdd)}
          className="px-4 py-2 text-sm font-medium bg-purple-600 text-white rounded-lg hover:bg-purple-500 transition-colors"
        >
          {showAdd ? "Cancel" : "Add integration"}
        </button>
      </div>
      <p className="text-sm text-zinc-500 mb-6">
        Credentials your agent can use: DNS providers, deploy targets, backup storage.
      </p>

      <div className="max-w-2xl space-y-4">
        <section>
          <h3 className="text-base font-semibold text-zinc-100 mb-1">Agent CLIs</h3>
          <p className="text-xs text-zinc-500 mb-3">
            One-click sign-in for coding-agent CLIs available in every workspace.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {agentTools.map((t) => (
              <AgentCard
                key={t.id}
                tool={t}
                onConnect={() => setAgentModalTool({ id: t.id, displayName: t.displayName })}
                onDisconnect={() => void onAgentDisconnect(t.id)}
              />
            ))}
          </div>
        </section>

        {ghStatus?.registered &&
          ghStatus.installations.length === 0 &&
          configs.some((c) => c.provider === "github") && (
            <div className="bg-purple-500/5 border border-purple-500/30 rounded-xl px-4 py-3 text-sm text-purple-200">
              You have a legacy GitHub PAT integration. Install the GitHub
              App below for per-repo scoping + auto-rotating tokens — both
              can coexist while you migrate.
            </div>
          )}

        {ghStatus && (
          <GithubAppCard
            status={ghStatus}
            adminStatus={ghAdminStatus}
            isAdmin={isAdmin}
            onRefresh={() => void fetchGhStatus()}
            onAdminRefresh={() => {
              void fetchGhStatus();
              void fetchGhAdminStatus();
            }}
            banner={ghBanner}
            onDismissBanner={() => setGhBanner(null)}
          />
        )}

        {showAdd && (
          <AddConfigForm onCreated={() => { setShowAdd(false); void fetchConfigs(); }} />
        )}

        {configs.length === 0 && !showAdd ? (
          <div className="text-center py-12">
            <p className="text-zinc-500 text-sm mb-2">No integrations configured</p>
            <p className="text-zinc-600 text-xs">Add Cloudflare DNS, a Docker host, DigitalOcean, or Dokploy.</p>
          </div>
        ) : (
          configs.map((c) => (
            <ConfigCard key={c.id} infra={c} onRefresh={() => void fetchConfigs()} />
          ))
        )}
      </div>

      {agentModalTool && (
        <AgentLoginModal
          toolId={agentModalTool.id}
          displayName={agentModalTool.displayName}
          onClose={(success) => {
            setAgentModalTool(null);
            if (success) void refreshAgents();
          }}
        />
      )}
    </div>
  );
}
