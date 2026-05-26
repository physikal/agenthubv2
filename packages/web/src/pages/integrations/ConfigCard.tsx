import { useEffect, useState } from "react";
import { api } from "../../lib/api.ts";
import {
  COMPUTE_PROVIDERS,
  PROVIDER_LABEL,
  STATUS_COLOR,
  STATUS_DOT,
  STATUS_LABEL,
  type InfraConfig,
  type StatusResponse,
} from "./types.ts";

export function ConfigCard({
  infra,
  onRefresh,
}: {
  infra: InfraConfig;
  onRefresh: () => void;
}) {
  const [current, setCurrent] = useState(infra);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [provisioning, setProvisioning] = useState(false);
  const isCompute = COMPUTE_PROVIDERS.has(current.provider);

  useEffect(() => setCurrent(infra), [infra]);

  // Poll while provisioning
  useEffect(() => {
    if (current.status !== "provisioning") return;
    const interval = setInterval(async () => {
      try {
        const res = await api(`/api/infra/${current.id}/status`);
        if (res.ok) {
          const data = (await res.json()) as StatusResponse;
          setCurrent((prev) => ({
            ...prev,
            status: data.status,
            statusDetail: data.statusDetail,
            hostingNodeIp: data.hostingNodeIp,
            hostingNodeId: data.hostingNodeId,
          }));
          if (data.status !== "provisioning") {
            setProvisioning(false);
            if (data.status === "ready") {
              setMessage({ text: "Hosting node ready", error: false });
              onRefresh();
            } else if (data.status === "error") {
              setMessage({ text: data.statusDetail ?? "Failed", error: true });
            }
          }
        }
      } catch { /* retry */ }
    }, 3_000);
    return () => clearInterval(interval);
  }, [current.id, current.status, onRefresh]);

  const handleVerify = async () => {
    setMessage(null);
    try {
      const res = await api(`/api/infra/${current.id}/verify`, { method: "POST" });
      const body = (await res.json()) as { ok?: boolean; issues?: string[]; error?: string };
      if (res.ok && body.ok) {
        setMessage({ text: "Verified", error: false });
      } else {
        setMessage({
          text: body.error ?? body.issues?.join(", ") ?? "Verify failed",
          error: true,
        });
      }
    } catch {
      setMessage({ text: "Verify failed", error: true });
    }
  };

  const handleProvision = async () => {
    setProvisioning(true);
    setMessage(null);
    try {
      const res = await api(`/api/infra/${current.id}/provision`, { method: "POST" });
      if (res.ok) {
        setCurrent((prev) => ({ ...prev, status: "provisioning", statusDetail: "Starting..." }));
      } else {
        const body = (await res.json()) as { error?: string };
        setMessage({ text: body.error ?? "Failed", error: true });
        setProvisioning(false);
      }
    } catch {
      setMessage({ text: "Failed", error: true });
      setProvisioning(false);
    }
  };

  const handleDestroyNode = async () => {
    if (!confirm(`Destroy hosting node for "${current.name}"? Apps deployed to it will be lost.`)) return;
    try {
      const res = await api(`/api/infra/${current.id}/hosting-node`, { method: "DELETE" });
      if (res.ok) {
        setMessage({ text: "Destroyed", error: false });
        onRefresh();
      } else {
        const body = (await res.json()) as { error?: string };
        setMessage({ text: body.error ?? "Failed", error: true });
      }
    } catch {
      setMessage({ text: "Failed", error: true });
    }
  };

  const handleDelete = async () => {
    if (!confirm(`Delete "${current.name}" integration?`)) return;
    try {
      const res = await api(`/api/infra/${current.id}`, { method: "DELETE" });
      if (res.ok) onRefresh();
      else {
        const body = (await res.json()) as { error?: string };
        setMessage({ text: body.error ?? "Failed", error: true });
      }
    } catch {
      setMessage({ text: "Failed", error: true });
    }
  };

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
      <div className="flex items-start justify-between mb-2">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className={`w-2 h-2 rounded-full ${STATUS_DOT[current.status] ?? "bg-zinc-500"} ${current.status === "provisioning" ? "animate-pulse" : ""}`} />
            <h3 className="font-medium text-zinc-100">{current.name}</h3>
          </div>
          <span className="text-xs text-zinc-500">{PROVIDER_LABEL[current.provider] ?? current.provider}</span>
        </div>
        {isCompute && (
          <span className={`text-xs ${STATUS_COLOR[current.status] ?? "text-zinc-500"}`}>
            {STATUS_LABEL[current.status] ?? current.status}
          </span>
        )}
      </div>

      {current.hostingNodeIp && (
        <p className="text-sm text-zinc-300 mb-1">
          {current.provider === "dokploy" ? "URL" : "IP"}: <code className="text-zinc-100">{current.hostingNodeIp}</code>
          {current.hostingNodeId && <span className="text-xs text-zinc-500 ml-2">ID: {current.hostingNodeId}</span>}
        </p>
      )}

      {current.statusDetail && current.status !== "ready" && (
        <p className={`text-xs mb-2 ${current.status === "error" ? "text-red-400" : "text-zinc-500"}`}>
          {current.statusDetail}
        </p>
      )}

      <div className="flex flex-wrap gap-2 mt-2">
        <button
          onClick={() => void handleVerify()}
          className="px-3 py-1.5 text-xs text-zinc-300 border border-zinc-700 rounded-lg hover:bg-zinc-800 transition-colors"
        >
          Verify
        </button>
        {isCompute && (current.status === "pending" || current.status === "error") && (
          <button
            onClick={() => void handleProvision()}
            disabled={provisioning}
            className="px-3 py-1.5 text-xs font-medium bg-green-600 text-white rounded-lg hover:bg-green-500 disabled:opacity-50 transition-colors"
          >
            {provisioning ? "Provisioning..." : current.status === "error" ? "Retry" : "Provision"}
          </button>
        )}
        {isCompute && current.status === "ready" && (
          <button
            onClick={() => void handleDestroyNode()}
            className="px-3 py-1.5 text-xs text-red-400 border border-zinc-700 rounded-lg hover:bg-zinc-800 transition-colors"
          >
            Destroy Node
          </button>
        )}
        <button
          onClick={() => void handleDelete()}
          className="px-3 py-1.5 text-xs text-zinc-400 border border-zinc-700 rounded-lg hover:text-zinc-200 transition-colors ml-auto"
        >
          Delete
        </button>
      </div>

      {message && (
        <p className={`mt-2 text-xs ${message.error ? "text-red-400" : "text-green-400"}`}>{message.text}</p>
      )}
    </div>
  );
}
