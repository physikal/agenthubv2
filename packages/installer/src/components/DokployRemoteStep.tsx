import React, { useState } from "react";
import { Box, Text } from "ink";
import TextInput from "ink-text-input";
import type { InstallConfig } from "../lib/config.js";

export const DokployRemoteStep: React.FC<{
  cfg: InstallConfig;
  onDone: (next: InstallConfig) => void;
}> = ({ cfg, onDone }) => {
  const [sub, setSub] = useState<"url" | "token" | "project" | "env">("url");
  const [value, setValue] = useState(cfg.dokployUrl);
  const [scratch, setScratch] = useState<Partial<InstallConfig>>({});

  const prompts: Record<typeof sub, string> = {
    url: "Dokploy URL (https://...):",
    token: "Dokploy API token:",
    project: "Dokploy project ID:",
    env: "Dokploy environment ID:",
  };

  const submit = (v: string): void => {
    const val = v.trim();
    if (sub === "url") {
      setScratch({ ...scratch, dokployUrl: val });
      setValue(cfg.dokployApiToken);
      setSub("token");
    } else if (sub === "token") {
      setScratch({ ...scratch, dokployApiToken: val });
      setValue(cfg.dokployProjectId);
      setSub("project");
    } else if (sub === "project") {
      setScratch({ ...scratch, dokployProjectId: val });
      setValue(cfg.dokployEnvironmentId);
      setSub("env");
    } else {
      onDone({ ...cfg, ...scratch, dokployEnvironmentId: val });
    }
  };

  return (
    <Box flexDirection="column" padding={1}>
      <Text>{prompts[sub]}</Text>
      <Box>
        <Text color="cyan">{"> "}</Text>
        <TextInput
          value={value}
          onChange={setValue}
          onSubmit={submit}
          {...(sub === "token" ? { mask: "•" } : {})}
        />
      </Box>
    </Box>
  );
};
