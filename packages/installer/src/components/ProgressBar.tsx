import React from "react";
import { Text } from "ink";

export const ProgressBar: React.FC<{ progress?: { current: number; total: number }; width?: number }> = ({ progress, width = 14 }) => {
  if (!progress || progress.total <= 0) {
    return <Text dimColor>working…</Text>;
  }
  const frac = Math.max(0, Math.min(1, progress.current / progress.total));
  const filled = Math.round(frac * width);
  const bar = "█".repeat(filled) + "░".repeat(width - filled);
  return <Text>{bar} {String(Math.round(frac * 100)).padStart(3)}%  [{progress.current}/{progress.total}]</Text>;
};
