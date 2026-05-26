import React, { useEffect, useState } from "react";
import { Box, Text } from "ink";
import Spinner from "ink-spinner";
import { TaskStore, type TaskState } from "../lib/engine/task-store.js";
import type { InstallLog } from "../lib/engine/log-file.js";
import {
  runBringup,
  type InstallArtifacts,
  type ImageBuildSpec,
} from "../lib/engine/install-engine.js";
import { StepList } from "./StepList.js";

const BRINGUP: { id: string; label: string }[] = [
  { id: "config", label: "Write config" },
  { id: "pull", label: "Pull images" },
  { id: "up", label: "Start services" },
  { id: "bootstrap", label: "Bootstrap Infisical" },
  { id: "recreate", label: "Restart server" },
];

/**
 * Resolve once all build specs reach `done`; reject as soon as any reaches
 * `failed`. Subscribes to the store and tears the subscription down on settle
 * via a `settled` guard so it can neither fire twice nor leak the listener.
 */
function waitForBuilds(store: TaskStore, specs: { id: string }[]): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let unsub: (() => void) | null = null;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      if (unsub) unsub();
      fn();
    };
    const check = (): void => {
      const snap = store.snapshot();
      const status = (id: string): string | undefined => snap.find((t) => t.id === id)?.status;
      if (specs.some((s) => status(s.id) === "failed")) {
        finish(() => reject(new Error("image build failed — see log")));
        return;
      }
      if (specs.every((s) => status(s.id) === "done")) {
        finish(() => resolve());
      }
    };
    unsub = store.subscribe(check);
    check();
  });
}

function failureTail(err: unknown, log: InstallLog): string {
  const head = err instanceof Error ? err.message : String(err);
  return `${head}\n\nFull log: ${log.path}`;
}

import type { InstallConfig } from "../lib/config.js";

export const RunStep: React.FC<{
  cfg: InstallConfig;
  log: InstallLog;
  buildStore: TaskStore;
  buildSpecs: ImageBuildSpec[];
  onDone: (art: InstallArtifacts) => void;
  onError: (msg: string) => void;
}> = ({ cfg, log, buildStore, buildSpecs, onDone, onError }) => {
  const bringupRef = React.useRef(new TaskStore(BRINGUP));
  const startedRef = React.useRef(false);
  const [tasks, setTasks] = useState<TaskState[]>([
    ...buildStore.snapshot(),
    ...bringupRef.current.snapshot(),
  ]);
  useEffect(() => {
    const refresh = (): void =>
      setTasks([...buildStore.snapshot(), ...bringupRef.current.snapshot()]);
    const u1 = buildStore.subscribe(refresh);
    const u2 = bringupRef.current.subscribe(refresh);
    // Launch the bringup exactly once. The effect re-runs whenever the inline
    // onDone/onError props change identity on a parent re-render (which happens
    // on every build-progress tick while images are still building). Without
    // this guard each re-run spawns another concurrent runBringup, and the
    // parallel Infisical-CLI installs clobber each other in /tmp
    // (ENOTEMPTY / uv_cwd) while one flow reports a spurious failure.
    if (!startedRef.current) {
      startedRef.current = true;
      void (async () => {
        try {
          await waitForBuilds(buildStore, buildSpecs);
          const art = await runBringup(cfg, bringupRef.current, log);
          onDone(art);
        } catch (err) {
          onError(failureTail(err, log));
        }
      })();
    }
    return () => {
      u1();
      u2();
    };
  }, [cfg, log, buildStore, buildSpecs, onDone, onError]);

  return (
    <Box flexDirection="column" padding={1}>
      <Text bold>
        <Spinner type="dots" /> Installing AgentHub…
      </Text>
      <StepList tasks={tasks} />
      <Box marginTop={1}>
        <Text dimColor>logs → {log.path}</Text>
      </Box>
    </Box>
  );
};
