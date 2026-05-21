import React from "react";
import { Box, Text } from "ink";
import Spinner from "ink-spinner";
import type { TaskState } from "../lib/engine/task-store.js";
import { ProgressBar } from "./ProgressBar.js";

const glyph: Record<TaskState["status"], React.ReactNode> = {
  queued: <Text dimColor>·</Text>,
  running: <Text color="cyan"><Spinner type="dots" /></Text>,
  done: <Text color="green">✓</Text>,
  failed: <Text color="red">✗</Text>,
};

export const StepList: React.FC<{ tasks: TaskState[] }> = ({ tasks }) => (
  <Box flexDirection="column">
    {tasks.map((t) => (
      <Box key={t.id}>
        <Box width={2}>{glyph[t.status]}</Box>
        <Box width={22}><Text>{t.label}</Text></Box>
        {t.status === "running" && <ProgressBar {...(t.progress ? { progress: t.progress } : {})} />}
        {t.status === "done" && <Text dimColor>done</Text>}
        {t.status === "failed" && <Text color="red">{t.error ?? "failed"}</Text>}
      </Box>
    ))}
  </Box>
);
