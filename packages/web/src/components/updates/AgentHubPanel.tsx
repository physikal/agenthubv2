import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api.ts";
import {
  PHASE_RANK,
  UpdateProgressModal,
  type UpdatePhase,
} from "@/components/UpdateProgressModal.tsx";

interface VersionInfo {
  current: { sha: string; date: string; subject: string };
  latest: { sha: string };
  behind: number;
  pending: { sha: string; subject: string }[];
  serverStartedAt?: string;
  versionCheckError?: string;
}

interface UpdateProgressBase {
  readonly baseline: { sha: string; serverStartedAt: string | undefined };
  readonly targetSha: string;
  readonly startedAt: number;
  readonly modalOpen: boolean;
  readonly containerName?: string;
}
type UpdateProgress =
  | (UpdateProgressBase & { readonly phase: "pulling" | "building" | "restarting" })
  | (UpdateProgressBase & { readonly phase: "done" })
  | (UpdateProgressBase & {
      readonly phase: "failed";
      readonly errorMessage: string;
      // The step that was in progress when it failed, so the checklist marks
      // the right step with a ✗ instead of always blaming "pulling".
      readonly failedFrom?: "pulling" | "building" | "restarting";
    });

// Absolute safety cap — only trips if the updater hangs without exiting AND
// without emitting output. Generous because two cold-cache image builds plus
// recreate on a slow VM can legitimately run well past 20 min.
const UPDATE_HARD_CAP_MS = 45 * 60 * 1000;
// Stall detector — fail if the build produces no output for this long while
// we're still in pulling/building. Long enough that a slow-but-progressing
// build (which streams BuildKit step output) never trips it.
const UPDATE_STALL_MS = 15 * 60 * 1000;
const MAX_LOG_LINES = 200;

function stripAnsi(line: string): string {
  // eslint-disable-next-line no-control-regex
  return line.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "");
}

// The updater (scripts/agenthub `emit_phase`) prints these on its own line to
// drive the progress checklist deterministically — far more reliable than
// inferring phases from version-polling, which stalls when the box is busy.
// Returns the phase to advance to, or null for a normal log line.
function parsePhaseMarker(line: string): "pulling" | "building" | "restarting" | null {
  const m = /^AGENTHUB_PHASE::(pulling|building|restarting)$/.exec(line.trim());
  return m ? (m[1] as "pulling" | "building" | "restarting") : null;
}

type StreamState = "idle" | "connecting" | "live" | "ended" | "error";

export function AgentHubPanel() {
  const [info, setInfo] = useState<VersionInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [opMessage, setOpMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const progressRef = useRef<UpdateProgress | null>(null);
  useEffect(() => { progressRef.current = progress; }, [progress]);
  const [logLines, setLogLines] = useState<readonly string[]>([]);
  const [streamState, setStreamState] = useState<StreamState>("idle");
  // Timestamp of the last sign of life (log line or phase marker), used by the
  // stall detector. A ref so updating it doesn't re-render or restart timers.
  const lastActivityRef = useRef<number>(0);

  const fetchVersion = useCallback(async (): Promise<VersionInfo | null> => {
    try {
      const res = await api("/api/admin/version");
      if (res.ok) {
        const body = (await res.json()) as VersionInfo;
        setInfo(body);
        setLoadError(null);
        return body;
      }
      const body = (await res.json()) as { error?: string };
      setLoadError(body.error ?? `HTTP ${String(res.status)}`);
      return null;
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Version check failed");
      return null;
    }
  }, []);

  useEffect(() => { void fetchVersion(); }, [fetchVersion]);

  const advancePhase = useCallback((nextPhase: UpdatePhase, extra: Partial<UpdateProgress> = {}) => {
    setProgress((cur) => {
      if (!cur) return cur;
      if (PHASE_RANK[nextPhase] < PHASE_RANK[cur.phase]) return cur;
      if (nextPhase === "failed") {
        const errorMessage = (extra as { errorMessage?: string }).errorMessage ?? "Update failed";
        const failedFrom =
          cur.phase === "pulling" || cur.phase === "building" || cur.phase === "restarting"
            ? cur.phase
            : cur.phase === "failed"
              ? cur.failedFrom
              : undefined;
        return {
          ...cur,
          ...extra,
          phase: "failed",
          errorMessage,
          ...(failedFrom ? { failedFrom } : {}),
        };
      }
      if (nextPhase === "done") return { ...cur, ...extra, phase: "done" };
      return { ...cur, ...extra, phase: nextPhase };
    });
  }, []);

  useEffect(() => {
    if (!progressRef.current) return;

    const interval = setInterval(() => {
      void (async () => {
        const snap = progressRef.current;
        if (!snap) return;
        if (snap.phase === "done" || snap.phase === "failed") return;

        // Absolute safety net: only matters if the updater wedges without
        // exiting (no `fail` event) and without output (no stall trip).
        if (Date.now() - snap.startedAt > UPDATE_HARD_CAP_MS) {
          advancePhase("failed", {
            errorMessage:
              "Update didn't finish within 45 minutes. On the host, check `agenthub logs` and the updater container's logs to see where it wedged.",
          });
          return;
        }

        // Stall: no build output for a long stretch while still building.
        // (During "restarting" the server is down, so silence is expected —
        // don't stall-fail there; the restart/done detection below covers it.)
        if (
          (snap.phase === "pulling" || snap.phase === "building") &&
          lastActivityRef.current > 0 &&
          Date.now() - lastActivityRef.current > UPDATE_STALL_MS
        ) {
          advancePhase("failed", {
            errorMessage:
              "Update appears stalled — no build output for 15 minutes. Check the build log above, or the updater container's logs on the host.",
          });
          return;
        }

        // ?refresh=0 → cheap, non-blocking version read (no network git
        // fetch). Used only to detect the server recreate (→ done). Phase
        // progression itself is driven by markers in the log stream below.
        try {
          const res = await api("/api/admin/version?refresh=0");
          if (!res.ok) return;
          const next = (await res.json()) as VersionInfo;
          const shaMoved = next.current.sha !== snap.baseline.sha;
          const restarted =
            !!next.serverStartedAt &&
            next.serverStartedAt !== snap.baseline.serverStartedAt;
          if (restarted && (shaMoved || snap.phase === "restarting")) {
            setInfo(next);
            advancePhase("done");
            return;
          }
          // Fallbacks for an updater that predates phase markers.
          if (shaMoved && snap.phase === "pulling") advancePhase("building");
        } catch {
          // Server unreachable mid-recreate — expected once we're restarting.
          if (snap.phase === "building" || snap.phase === "restarting") {
            advancePhase("restarting");
          }
        }
      })();
    }, 2_000);

    return () => { clearInterval(interval); };
  }, [progress?.startedAt, advancePhase]);

  useEffect(() => {
    const container = progress?.containerName;
    if (!container) return;
    if (progress?.phase === "done" || progress?.phase === "failed") return;

    setStreamState("connecting");
    let aborted = false;
    const es = new EventSource(
      `/api/admin/update/logs?container=${encodeURIComponent(container)}`,
    );
    es.addEventListener("log", (e) => {
      if (aborted) return;
      setStreamState("live");
      lastActivityRef.current = Date.now();
      const line = stripAnsi((e as MessageEvent<string>).data);
      // Phase markers drive the checklist; don't show them as log noise.
      const marker = parsePhaseMarker(line);
      if (marker) {
        advancePhase(marker);
        return;
      }
      setLogLines((prev) => {
        const next = [...prev, line];
        return next.length > MAX_LOG_LINES ? next.slice(next.length - MAX_LOG_LINES) : next;
      });
    });
    es.addEventListener("fail", (e) => {
      if (aborted) return;
      const msg = stripAnsi((e as MessageEvent<string>).data) || "Update failed";
      advancePhase("failed", { errorMessage: msg });
      setStreamState("ended");
      es.close();
    });
    es.addEventListener("end", () => {
      if (aborted) return;
      setStreamState("ended");
      es.close();
    });
    es.addEventListener("error", () => {
      if (aborted) return;
      setStreamState((prev) => (prev === "live" ? "ended" : "error"));
      es.close();
    });
    return () => { aborted = true; es.close(); };
  }, [progress?.containerName, progress?.phase, advancePhase]);

  const handleCheck = async () => {
    setChecking(true);
    setOpMessage(null);
    const next = await fetchVersion();
    setChecking(false);
    if (!next) return;
    if (next.behind === 0) {
      setOpMessage({ text: "You're on the latest version.", error: false });
    } else {
      setOpMessage({
        text: `${String(next.behind)} update${next.behind === 1 ? "" : "s"} available.`,
        error: false,
      });
    }
  };

  const handleUpdate = async () => {
    if (!info) return;
    setOpMessage(null);
    setLogLines([]);
    setStreamState("idle");
    lastActivityRef.current = Date.now();
    setProgress({
      phase: "pulling",
      baseline: { sha: info.current.sha, serverStartedAt: info.serverStartedAt },
      targetSha: info.latest.sha,
      startedAt: Date.now(),
      modalOpen: true,
    });
    try {
      const res = await api("/api/admin/update", { method: "POST" });
      if (!res.ok) {
        const body = (await res.json()) as { error?: string };
        advancePhase("failed", {
          errorMessage: body.error ?? `HTTP ${String(res.status)}`,
        });
      } else {
        const body = (await res.json()) as { containerName?: string };
        const cn = body.containerName;
        if (cn) {
          setProgress((cur) => (cur ? { ...cur, containerName: cn } : cur));
        }
      }
    } catch (e) {
      advancePhase("failed", {
        errorMessage: e instanceof Error ? e.message : "Update failed",
      });
    }
  };

  const handleHide = () => {
    setProgress((cur) => (cur ? { ...cur, modalOpen: false } : cur));
  };

  const handleReload = () => {
    const url = new URL(window.location.href);
    url.searchParams.set("_r", String(Date.now()));
    window.location.href = url.toString();
  };

  const updating = progress !== null && progress.phase !== "done" && progress.phase !== "failed";

  if (loadError) {
    return (
      <section>
        <h3 className="text-sm font-semibold text-zinc-400 uppercase tracking-wider mb-4">Version</h3>
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
          <p className="text-sm text-red-400">{loadError}</p>
          <p className="text-xs text-zinc-600 mt-2">
            Version check needs the git checkout mounted at /repo. If this is a fresh install, the compose should have handled that — try <code>agenthub update</code> from the host shell.
          </p>
        </div>
      </section>
    );
  }

  if (!info) {
    return (
      <section>
        <h3 className="text-sm font-semibold text-zinc-400 uppercase tracking-wider mb-4">Version</h3>
        <p className="text-sm text-zinc-500">Loading...</p>
      </section>
    );
  }

  const isUpToDate = info.behind === 0;
  const dateLabel = new Date(info.current.date).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

  const showResumeBanner = progress !== null && !progress.modalOpen;
  const resumeModal = () =>
    setProgress((cur) => (cur ? { ...cur, modalOpen: true } : cur));

  return (
    <>
      <section>
        <h3 className="text-sm font-semibold text-zinc-400 uppercase tracking-wider mb-4">Version</h3>
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-3">
          <div className="flex items-center gap-2">
            <span className={`w-2 h-2 rounded-full ${isUpToDate ? "bg-green-400" : "bg-yellow-400"}`} />
            <span className="text-sm text-zinc-300">
              {isUpToDate ? "Up to date" : `${String(info.behind)} update${info.behind === 1 ? "" : "s"} available`}
            </span>
          </div>

          <div className="text-sm space-y-1">
            <div className="flex justify-between">
              <span className="text-zinc-500">Installed</span>
              <code className="text-zinc-200">{info.current.sha}</code>
            </div>
            <div className="flex justify-between">
              <span className="text-zinc-500">Date</span>
              <span className="text-zinc-200">{dateLabel}</span>
            </div>
            {!isUpToDate && (
              <div className="flex justify-between">
                <span className="text-zinc-500">Latest</span>
                <code className="text-zinc-200">{info.latest.sha}</code>
              </div>
            )}
          </div>

          {info.versionCheckError && (
            <div className="rounded-lg border border-yellow-500/30 bg-yellow-500/10 px-3 py-2">
              <p className="text-xs text-yellow-400">
                Update check warning: {info.versionCheckError}
              </p>
            </div>
          )}

          {!isUpToDate && info.pending.length > 0 && (
            <div className="border-t border-zinc-800 pt-3">
              <p className="text-xs text-zinc-500 mb-2">Pending commits</p>
              <ul className="space-y-1">
                {info.pending.map((c) => (
                  <li key={c.sha} className="text-xs flex gap-2">
                    <code className="text-zinc-500 shrink-0">{c.sha}</code>
                    <span className="text-zinc-300 truncate">{c.subject}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex gap-2 pt-2">
            <button
              onClick={() => void handleCheck()}
              disabled={updating || checking}
              className="px-3 py-1.5 text-xs text-zinc-300 border border-zinc-700 rounded-lg hover:bg-zinc-800 disabled:opacity-40 transition-colors"
            >
              {checking ? "Checking..." : "Check for updates"}
            </button>
            {!isUpToDate && (
              <button
                onClick={() => void handleUpdate()}
                disabled={updating}
                className="px-3 py-1.5 text-xs font-medium bg-purple-600 text-white rounded-lg hover:bg-purple-500 disabled:opacity-50 transition-colors"
              >
                {updating ? "Updating..." : "Update now"}
              </button>
            )}
          </div>

          {showResumeBanner && progress && (
            <button
              onClick={resumeModal}
              className="w-full text-left text-xs bg-purple-500/10 border border-purple-500/30 rounded-lg px-3 py-2 hover:bg-purple-500/20 transition-colors"
            >
              <span className="text-purple-300">
                {progress.phase === "done"
                  ? "Update finished — click to reload."
                  : progress.phase === "failed"
                    ? "Update failed — click to see details."
                    : "Update running in background — click to watch."}
              </span>
            </button>
          )}

          {opMessage && (
            <p className={`text-xs ${opMessage.error ? "text-red-400" : "text-green-400"}`}>
              {opMessage.text}
            </p>
          )}
        </div>
      </section>

      {progress && progress.modalOpen && (
        <UpdateProgressModal
          phase={progress.phase}
          fromSha={progress.baseline.sha}
          toSha={progress.targetSha}
          startedAt={progress.startedAt}
          logLines={logLines}
          streamState={streamState}
          {...(progress.phase === "failed" && { errorMessage: progress.errorMessage })}
          {...(progress.phase === "failed" && progress.failedFrom
            ? { failedStep: progress.failedFrom }
            : {})}
          onHide={handleHide}
          onReload={handleReload}
        />
      )}
    </>
  );
}
