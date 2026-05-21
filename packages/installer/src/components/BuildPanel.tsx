import React from "react";
import { Box, Text } from "ink";
import type { TaskState } from "../lib/engine/task-store.js";
import { StepList } from "./StepList.js";

export const BuildPanel: React.FC<{ tasks: TaskState[] }> = ({ tasks }) => {
  if (tasks.length === 0) return null;
  return (
    <Box flexDirection="column" marginLeft={4}>
      <Text bold>Building images</Text>
      <Text dimColor>─────────────────────────────</Text>
      <StepList tasks={tasks} />
    </Box>
  );
};
