import React, { useState } from "react";
import { Box, Text } from "ink";
import SelectInput from "ink-select-input";
import TextInput from "ink-text-input";
import type { InstallConfig } from "../lib/config.js";

export const TlsDnsStep: React.FC<{
  cfg: InstallConfig;
  onDone: (next: InstallConfig) => void;
  onAbort: (msg: string) => void;
}> = ({ cfg, onDone, onAbort }) => {
  type Sub = "provider" | "cloudflare-token" | "other-name";
  const [sub, setSub] = useState<Sub>("provider");
  const [token, setToken] = useState("");
  const [otherName, setOtherName] = useState("");

  if (sub === "provider") {
    return (
      <Box flexDirection="column" padding={1}>
        <Text bold>DNS provider for ACME challenge:</Text>
        <SelectInput
          items={[
            { label: "Cloudflare", value: "cloudflare" },
            { label: "Other (lego provider)", value: "other" },
          ]}
          onSelect={(item) => {
            if (item.value === "cloudflare") {
              setSub("cloudflare-token");
            } else {
              setSub("other-name");
            }
          }}
        />
      </Box>
    );
  }

  if (sub === "cloudflare-token") {
    return (
      <Box flexDirection="column" padding={1}>
        <Text>Cloudflare API token (DNS:Edit on the zone):</Text>
        <Box>
          <Text color="cyan">{"> "}</Text>
          <TextInput
            value={token}
            onChange={setToken}
            mask="•"
            onSubmit={(v) => {
              const t = v.trim();
              if (!t) return;
              const next: InstallConfig = {
                ...cfg,
                tlsDnsProvider: "cloudflare",
                tlsDnsEnvVars: { ...cfg.tlsDnsEnvVars, CF_DNS_API_TOKEN: t },
              };
              void (async () => {
                const { preflightCloudflare } = await import(
                  "../lib/tls/preflight.js"
                );
                const pf = await preflightCloudflare(t, cfg.domain);
                if (!pf.ok) {
                  onAbort(`Cloudflare pre-flight failed: ${pf.reason}`);
                  return;
                }
                onDone(next);
              })();
            }}
          />
        </Box>
      </Box>
    );
  }

  // other-name
  return (
    <Box flexDirection="column" padding={1}>
      <Text>lego provider name (e.g. route53, hetzner):</Text>
      <Box>
        <Text color="cyan">{"> "}</Text>
        <TextInput
          value={otherName}
          onChange={setOtherName}
          onSubmit={(v) => {
            const provider = v.trim().toLowerCase();
            if (!provider) return;
            void (async () => {
              const { requiredEnvVarsFor } = await import(
                "../lib/tls/lego-providers.js"
              );
              const required = requiredEnvVarsFor(provider);
              if (!required) {
                onAbort(
                  `'${provider}' isn't in our lego manifest. Set its env vars in your shell and re-run with AGENTHUB_TLS_DNS_PROVIDER=${provider}; we'll forward them verbatim.`,
                );
                return;
              }
              const present: Record<string, string> = {};
              const missing: string[] = [];
              for (const name of required) {
                const val = process.env[name];
                if (val) present[name] = val;
                else missing.push(name);
              }
              if (missing.length > 0) {
                onAbort(
                  `Missing env vars for ${provider}: ${missing.join(", ")}. ` +
                    `Export them in your shell and re-run the installer.`,
                );
                return;
              }
              onDone({
                ...cfg,
                tlsDnsProvider: provider,
                tlsDnsEnvVars: { ...cfg.tlsDnsEnvVars, ...present },
              });
            })();
          }}
        />
      </Box>
    </Box>
  );
};
