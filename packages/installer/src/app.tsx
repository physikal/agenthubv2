import React, { useEffect, useState } from "react";
import { Box, Text, useApp } from "ink";
import SelectInput from "ink-select-input";
import Spinner from "ink-spinner";
import {
  applyEnvOverrides,
  emptyConfig,
  infisicalConsoleUrl,
  type InstallConfig,
  type ProvisionerMode,
} from "./lib/config.js";
import type { AccessMode } from "./lib/access/types.js";
import { checkPrereqs, type PrereqResult } from "./lib/prereq.js";
import { resetRequested } from "./lib/idempotent.js";
import { TaskStore, type TaskState } from "./lib/engine/task-store.js";
import { openInstallLog } from "./lib/engine/log-file.js";
import {
  imageBuildSpecs,
  runBuilds,
  type InstallArtifacts,
  type ImageBuildSpec,
} from "./lib/engine/install-engine.js";
import { ExitAfter, WaitForKey, PromptStep } from "./components/StepHelpers.js";
import { WithBuilds } from "./components/WithBuilds.js";
import { TlsDnsStep } from "./components/TlsDnsStep.js";
import { DokployRemoteStep } from "./components/DokployRemoteStep.js";
import { RunStep } from "./components/RunStep.js";

type Step =
  | "welcome"
  | "prereq"
  | "mode"
  | "domain"
  | "access-mode"
  | "tls-strategy"
  | "tls-email"
  | "tls-dns"
  | "dokploy-remote"
  | "admin"
  | "confirm"
  | "run"
  | "done";

export const App: React.FC = () => {
  const { exit } = useApp();
  const [step, setStep] = useState<Step>("welcome");
  // Seed from env so the TUI honors the AGENTHUB_* vars install.sh exports —
  // most importantly AGENTHUB_SERVER_IMAGE / AGENTHUB_WORKSPACE_IMAGE
  // (=:local). Without this the TUI built the :local images but wrote the
  // published-image defaults to .env, so the stack ran an image it never
  // pulled and session creation 404'd on "No such image".
  const [cfg, setCfg] = useState<InstallConfig>(() => applyEnvOverrides(emptyConfig()));
  const [prereq, setPrereq] = useState<PrereqResult | null>(null);
  const [artifacts, setArtifacts] = useState<InstallArtifacts | null>(null);
  const [error, setError] = useState<string>("");

  // Engine: one install log + one build store for the whole session.
  // Use the if-check pattern so openInstallLog() is called exactly once
  // (React.useRef(expr) evaluates expr on every render even though the
  // value is only used on the first call).
  const logRef = React.useRef<ReturnType<typeof openInstallLog> | null>(null);
  if (!logRef.current) logRef.current = openInstallLog();
  const buildSpecsRef = React.useRef<ImageBuildSpec[]>(imageBuildSpecs(process.env));
  const buildStoreRef = React.useRef(
    new TaskStore(buildSpecsRef.current.map((s) => ({ id: s.id, label: s.label }))),
  );
  const [buildTasks, setBuildTasks] = useState<TaskState[]>(() => buildStoreRef.current.snapshot());
  const [buildError, setBuildError] = useState<string>("");

  useEffect(() => {
    const unsub = buildStoreRef.current.subscribe(() =>
      setBuildTasks(buildStoreRef.current.snapshot()),
    );
    return unsub;
  }, []);

  // Start background builds once, after prereqs pass, using the repo checkout.
  const buildsStarted = React.useRef(false);
  useEffect(() => {
    if (step === "prereq" || step === "welcome") return;
    if (buildsStarted.current) return;
    buildsStarted.current = true;
    runBuilds(buildSpecsRef.current, buildStoreRef.current, logRef.current!, process.cwd()).catch(
      (err: unknown) =>
        setBuildError(err instanceof Error ? (err.message.split("\n")[0] ?? err.message) : "build failed"),
    );
  }, [step]);

  // Auto-advance the welcome step after a tick so the banner is visible.
  useEffect(() => {
    if (step === "welcome") {
      const t = setTimeout(() => setStep("prereq"), 800);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [step]);

  useEffect(() => {
    if (step !== "prereq") return;
    // Under --reset the old stack is about to be torn down, so don't fail the
    // port check on ports it's currently holding.
    const requirePorts = resetRequested(process.env) ? [] : [80, 443];
    void checkPrereqs({ requirePorts }).then((r) => {
      setPrereq(r);
    });
  }, [step]);

  // Set the process exit code on the final screen so the wrapper (index.tsx)
  // and scripts can tell success from failure — matches the headless contract
  // (3 = install failure).
  useEffect(() => {
    if (step === "done") process.exitCode = error ? 3 : 0;
  }, [step, error]);

  if (step === "welcome") {
    return (
      <Box flexDirection="column" padding={1}>
        <Text bold color="cyan">AgentHub v2 installer</Text>
        <Text dimColor>Self-hostable platform for coding-agent sessions.</Text>
      </Box>
    );
  }

  if (step === "prereq") {
    return (
      <Box flexDirection="column" padding={1}>
        <Text bold>Checking prerequisites…</Text>
        {!prereq ? (
          <Text>
            <Spinner type="dots" /> probing docker + ports 80/443
          </Text>
        ) : (
          <>
            {prereq.checks.map((c) => (
              <Text key={c.name}>
                {c.ok ? "✓" : "✗"} {c.name} — {c.detail}
              </Text>
            ))}
            <Box marginTop={1}>
              {prereq.ok ? (
                <SelectInput
                  items={[{ label: "Continue", value: "ok" }]}
                  onSelect={() => setStep("mode")}
                />
              ) : (
                <Text color="red">
                  Fix the items above and re-run. Exiting.
                </Text>
              )}
            </Box>
            {!prereq.ok && <ExitAfter exit={exit} />}
          </>
        )}
      </Box>
    );
  }

  if (step === "mode") {
    return (
      <WithBuilds tasks={buildTasks}>
        <Text bold>How should AgentHub provision workspace containers?</Text>
        <SelectInput
          items={[
            { label: "Local Docker (default, simplest)", value: "docker" },
            { label: "Remote Dokploy (URL + API token)", value: "dokploy-remote" },
          ]}
          onSelect={(item) => {
            setCfg({ ...cfg, mode: item.value as ProvisionerMode });
            setStep("domain");
          }}
        />
      </WithBuilds>
    );
  }

  if (step === "domain") {
    return (
      <WithBuilds tasks={buildTasks}>
        <PromptStep
          key="domain"
          prompt="Domain (use 'localhost' for local-only):"
          initial={cfg.domain}
          onSubmit={(v) => {
            const next = { ...cfg, domain: v.trim() || "localhost" };
            setCfg(next);
            setStep(next.domain === "localhost" ? "admin" : "access-mode");
          }}
        />
      </WithBuilds>
    );
  }

  if (step === "access-mode") {
    return (
      <Box flexDirection="column" padding={1}>
        <Text bold>How will you access this install?</Text>
        <Text dimColor>The default is "LAN only" — zero TLS setup.</Text>
        <SelectInput
          items={[
            { label: "I'll only access from my LAN (no TLS setup)", value: "lan" },
            { label: "I want my host directly reachable on the public internet (Let's Encrypt)", value: "public" },
          ]}
          onSelect={(item) => {
            setCfg((c) => ({ ...c, accessMode: item.value as AccessMode }));
            setStep(item.value === "lan" ? "admin" : "tls-strategy");
          }}
        />
      </Box>
    );
  }

  if (step === "tls-strategy") {
    return (
      <Box flexDirection="column" padding={1}>
        <Text bold>How should TLS work for {cfg.domain}?</Text>
        <Box marginTop={1}>
          <SelectInput
            items={[
              {
                label:
                  "Public ACME — Let's Encrypt cert. Needs port 443 reachable from the public internet.",
                value: "public-alpn",
              },
              {
                label:
                  "DNS challenge — Let's Encrypt cert via your DNS provider's API. Use this for internal-only hosts.",
                value: "dns-01",
              },
            ]}
            onSelect={(item) => {
              const tlsMode = item.value as "public-alpn" | "dns-01";
              setCfg({ ...cfg, tlsMode });
              setStep("tls-email");
            }}
          />
        </Box>
      </Box>
    );
  }

  if (step === "tls-email") {
    return (
      <PromptStep
        key="tls-email"
        prompt="Email for Let's Encrypt cert notifications:"
        initial={cfg.tlsEmail}
        onSubmit={(v) => {
          const next = { ...cfg, tlsEmail: v.trim() };
          setCfg(next);
          if (next.tlsMode === "dns-01") {
            setStep("tls-dns");
          } else if (cfg.mode === "dokploy-remote") {
            setStep("dokploy-remote");
          } else {
            setStep("admin");
          }
        }}
      />
    );
  }

  if (step === "tls-dns") {
    return (
      <TlsDnsStep
        cfg={cfg}
        onDone={(next) => {
          setCfg(next);
          setStep(cfg.mode === "dokploy-remote" ? "dokploy-remote" : "admin");
        }}
        onAbort={(msg) => {
          setError(msg);
          setStep("done");
        }}
      />
    );
  }

  if (step === "dokploy-remote") {
    return (
      <DokployRemoteStep
        cfg={cfg}
        onDone={(next) => {
          setCfg(next);
          setStep("admin");
        }}
      />
    );
  }

  if (step === "admin") {
    return (
      <WithBuilds tasks={buildTasks}>
        <PromptStep
          key="admin"
          prompt="Admin password (leave blank for the default — change it after first login):"
          initial={cfg.adminPassword}
          mask
          onSubmit={(v) => {
            setCfg({ ...cfg, adminPassword: v });
            setStep("confirm");
          }}
        />
      </WithBuilds>
    );
  }

  if (step === "confirm") {
    return (
      <WithBuilds tasks={buildTasks}>
        <Text bold>Ready to install with:</Text>
        <Text>  mode: {cfg.mode}</Text>
        <Text>  domain: {cfg.domain}</Text>
        <Text>
          {"  "}TLS:{" "}
          {cfg.domain === "localhost"
            ? "default cert (localhost)"
            : cfg.tlsMode === "dns-01"
              ? `dns-01 (${cfg.tlsDnsProvider || "?"})`
              : cfg.tlsMode}
        </Text>
        {cfg.tlsEmail && <Text>  TLS email: {cfg.tlsEmail}</Text>}
        {cfg.mode === "dokploy-remote" && (
          <Text>  Dokploy: {cfg.dokployUrl}</Text>
        )}
        {buildError ? (
          <Box flexDirection="column" marginTop={1}>
            <Text color="red" bold>Image build failed — cannot install:</Text>
            <Text color="red">{buildError}</Text>
            <Text dimColor>Full log: {logRef.current!.path}</Text>
            <Box marginTop={1}>
              <SelectInput items={[{ label: "Quit", value: "exit" }]} onSelect={() => exit()} />
            </Box>
          </Box>
        ) : (
          <Box marginTop={1}>
            <SelectInput
              items={[
                { label: "Install now", value: "go" },
                { label: "Quit", value: "exit" },
              ]}
              onSelect={(item) => {
                if (item.value === "exit") {
                  exit();
                } else if (buildError) {
                  setError(`Image build failed:\n${buildError}\n\nFull log: ${logRef.current!.path}`);
                  setStep("done");
                } else {
                  setStep("run");
                }
              }}
            />
          </Box>
        )}
      </WithBuilds>
    );
  }

  if (step === "run") {
    return (
      <RunStep
        cfg={cfg}
        log={logRef.current!}
        buildStore={buildStoreRef.current}
        buildSpecs={buildSpecsRef.current}
        onDone={(art) => {
          setArtifacts(art);
          setStep("done");
        }}
        onError={(msg) => {
          setError(msg);
          setStep("done");
        }}
      />
    );
  }

  if (step === "done") {
    if (error) {
      return (
        <Box flexDirection="column" padding={1}>
          <Text color="red" bold>Install failed:</Text>
          <Text>{error}</Text>
          <WaitForKey exit={exit} />
        </Box>
      );
    }
    return (
      <Box flexDirection="column" padding={1}>
        <Text bold color="green">AgentHub v2 is up.</Text>
        {artifacts && (
          <>
            <Text>URL: {artifacts.url}</Text>
            <Text>Admin user: admin</Text>
            <Text>Admin password: {artifacts.adminPassword}</Text>
            <Box marginTop={1} />
            <Text dimColor>Infisical console: {infisicalConsoleUrl(cfg)}/</Text>
            <Text dimColor>  email: {artifacts.infisicalAdminEmail}</Text>
            <Text dimColor>  password: {artifacts.infisicalAdminPassword}</Text>
            <Box marginTop={1} />
            <Text dimColor>Credentials also written to .env.</Text>
          </>
        )}
        <WaitForKey exit={exit} />
      </Box>
    );
  }

  return null;
};
