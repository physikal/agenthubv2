import { api } from "../../lib/api.ts";
import {
  type GithubAppAdminStatus,
  type GithubInstallation,
  type GithubIntegrationStatus,
} from "./types.ts";

export function GithubAppCard({
  status,
  adminStatus,
  isAdmin,
  onRefresh,
  onAdminRefresh,
  banner,
  onDismissBanner,
}: {
  status: GithubIntegrationStatus;
  adminStatus: GithubAppAdminStatus | null;
  isAdmin: boolean;
  onRefresh: () => void;
  onAdminRefresh: () => void;
  banner: { kind: "success" | "error"; text: string } | null;
  onDismissBanner: () => void;
}) {
  const handleInstall = () => {
    // Full-page navigation — the server issues a 302 to github.com. Using
    // window.location keeps the session cookie in the request so the
    // callback authenticates back to this user.
    window.location.href = "/api/integrations/github/install";
  };

  const handleRegister = () => {
    // Pass the browser's current origin to the server so the manifest's
    // webhook + callback URLs match what the user is actually accessing
    // AgentHub through. Matters for installs where compose has
    // DOMAIN=localhost but the admin is proxying via a tunnel —
    // window.location.origin is the tunnel URL, so the manifest uses
    // the tunnel URL, so GitHub can reach it. Inspired by Dokploy's
    // add-github-provider.tsx which builds its manifest client-side
    // the same way.
    //
    // Same reason as handleInstall for using window.location — cookie
    // has to ride along for the manifest-callback to authenticate the
    // admin back on return.
    const url = `/api/admin/github-app/register?origin=${encodeURIComponent(window.location.origin)}`;
    window.location.href = url;
  };

  const handleUnregister = async () => {
    if (
      !confirm(
        "Unregister the GitHub App from AgentHub? The App stays on GitHub's side — you must delete it at github.com/settings/apps/<slug> to fully tear down.",
      )
    )
      return;
    try {
      const res = await api("/api/admin/github-app", { method: "DELETE" });
      if (res.ok) onAdminRefresh();
    } catch {
      // ignore — surfaces as no state change
    }
  };

  const handleRemove = async (install: GithubInstallation) => {
    if (
      !confirm(
        `Remove local record of "${install.accountLogin}"? The App stays installed on GitHub — uninstall it there (GitHub Settings → Applications → Installed GitHub Apps) to fully revoke.`,
      )
    )
      return;
    try {
      const res = await api(`/api/integrations/github/${install.id}`, {
        method: "DELETE",
      });
      if (res.ok) onRefresh();
    } catch {
      // ignore — surfaces as no-op
    }
  };

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="font-medium text-zinc-100">GitHub App</h3>
          <p className="text-xs text-zinc-500">
            Per-repo access, 1-hour auto-rotating tokens. Preferred over the
            legacy Personal Access Token integration.
          </p>
        </div>
      </div>

      {banner && (
        <div
          className={`px-3 py-2 rounded text-sm flex items-start justify-between gap-2 ${
            banner.kind === "success"
              ? "bg-green-500/10 text-green-400 border border-green-500/30"
              : "bg-red-500/10 text-red-400 border border-red-500/30"
          }`}
        >
          <span>{banner.text}</span>
          <button
            onClick={onDismissBanner}
            className="text-xs opacity-70 hover:opacity-100"
          >
            dismiss
          </button>
        </div>
      )}

      {!status.registered ? (
        isAdmin ? (
          <div className="space-y-3">
            <p className="text-sm text-zinc-300">
              Register this AgentHub install as a GitHub App so users can
              authorize repos without per-user Personal Access Tokens.
            </p>
            <p className="text-xs text-zinc-500">
              You'll be redirected to GitHub to approve the App manifest.
              The manifest uses <b>the URL in your browser's address bar</b>
              for its webhook + callback URLs, so access AgentHub via a
              publicly-reachable address (real domain, Cloudflare Tunnel,
              ngrok) before clicking. GitHub will reject the registration
              if it can't reach that URL.
            </p>
            <button
              onClick={handleRegister}
              className="px-4 py-2 bg-purple-600 text-white rounded-lg text-sm font-medium hover:bg-purple-500 transition-colors"
            >
              Register GitHub App
            </button>
          </div>
        ) : (
          <p className="text-sm text-zinc-400">
            An admin needs to register the GitHub App here before you can
            install it on your account.
          </p>
        )
      ) : status.installations.length === 0 ? (
        <>
          <p className="text-sm text-zinc-400">
            Install the App on your GitHub account or organization. You'll be
            asked to pick exactly which repos AgentHub can see.
          </p>
          <button
            onClick={handleInstall}
            className="px-4 py-2 bg-purple-600 text-white rounded-lg text-sm font-medium hover:bg-purple-500 transition-colors"
          >
            Install on GitHub
          </button>
        </>
      ) : (
        <>
          <div className="space-y-2">
            {status.installations.map((install) => (
              <div
                key={install.id}
                className="flex items-center justify-between px-3 py-2 bg-zinc-800/60 border border-zinc-700/50 rounded-lg"
              >
                <div>
                  <p className="text-sm text-zinc-100">
                    <span className="font-mono">{install.accountLogin}</span>
                    <span className="text-xs text-zinc-500 ml-2">
                      {install.accountType === "Organization" ? "org" : "user"}
                    </span>
                    {install.suspendedAt && (
                      <span className="text-xs text-yellow-400 ml-2">
                        (suspended)
                      </span>
                    )}
                    {install.deletedAt && (
                      <span className="text-xs text-red-400 ml-2">
                        (deleted on GitHub)
                      </span>
                    )}
                  </p>
                  <p className="text-xs text-zinc-500">
                    {install.repositorySelection === "all"
                      ? "All repos"
                      : "Selected repos"}
                    {" · Installation "}
                    {install.installationId}
                  </p>
                </div>
                <button
                  onClick={() => void handleRemove(install)}
                  className="text-xs text-red-400 hover:text-red-300"
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
          <button
            onClick={handleInstall}
            className="px-3 py-1.5 text-xs text-zinc-300 border border-zinc-700 rounded-lg hover:bg-zinc-800 transition-colors"
          >
            Add another account
          </button>
        </>
      )}

      {status.registered && isAdmin && adminStatus?.registered && (
        <div className="pt-3 border-t border-zinc-800 text-xs text-zinc-500 flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>
            Admin:{" "}
            <span className="font-mono text-zinc-300">{adminStatus.name}</span>
            {adminStatus.appId && (
              <span className="text-zinc-600"> (App ID {adminStatus.appId})</span>
            )}
          </span>
          {adminStatus.htmlUrl && (
            <a
              href={adminStatus.htmlUrl}
              target="_blank"
              rel="noreferrer"
              className="underline hover:text-zinc-300"
            >
              View on GitHub
            </a>
          )}
          <button
            onClick={handleRegister}
            className="text-zinc-400 hover:text-zinc-200 underline"
          >
            Re-register
          </button>
          <button
            onClick={() => void handleUnregister()}
            className="text-red-400 hover:text-red-300 underline"
          >
            Unregister
          </button>
        </div>
      )}
    </div>
  );
}
