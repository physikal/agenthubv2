import React from "react";
import { Box } from "ink";
import { BuildPanel } from "./BuildPanel.js";
import type { TaskState } from "../lib/engine/task-store.js";

export const WithBuilds: React.FC<{ children: React.ReactNode; tasks: TaskState[] }> = ({
  children,
  tasks,
}) => (
  <Box padding={1}>
    <Box flexDirection="column">{children}</Box>
    <BuildPanel tasks={tasks} />
  </Box>
);
