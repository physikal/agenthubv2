import React, { useEffect, useState } from "react";
import { Box, Text, useApp, useInput, useStdin } from "ink";
import SelectInput from "ink-select-input";
import TextInput from "ink-text-input";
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
import { openInstallLog, type InstallLog } from "./lib/engine/log-file.js";
import {
  imageBuildSpecs,
  runBuilds,
  runBringup,
  type InstallArtifacts,
  type ImageBuildSpec,
} from "./lib/engine/install-engine.js";
import { StepList } from "./components/StepList.js";
import { BuildPanel } from "./components/BuildPanel.js";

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
  const logRef = React.useRef<InstallLog | null>(null);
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

// ---------- step helpers ----------

const ExitAfter: React.FC<{ exit: () => void; ms?: number }> = ({ exit, ms = 300 }) => {
  useEffect(() => {
    const t = setTimeout(() => exit(), ms);
    return () => clearTimeout(t);
  }, [exit, ms]);
  return null;
};

// Final-screen exit: wait for a keypress so the admin password + URL stay on
// screen until the operator is ready. When stdin can't be put in raw mode
// (no keypress is capturable), don't strand the operator at a prompt that can
// never resolve — exit promptly instead. A safety-net timeout backstops both
// paths so the process can never hang forever.
const WaitForKey: React.FC<{ exit: () => void }> = ({ exit }) => {
  const { isRawModeSupported } = useStdin();
  useInput(() => exit(), { isActive: isRawModeSupported });
  useEffect(() => {
    const t = setTimeout(() => exit(), isRawModeSupported ? 600_000 : 300);
    return () => clearTimeout(t);
  }, [exit, isRawModeSupported]);
  return (
    <Box marginTop={1}>
      <Text dimColor>
        {isRawModeSupported ? "Press any key to finish." : "Finishing…"}
      </Text>
    </Box>
  );
};

const PromptStep: React.FC<{
  prompt: string;
  initial: string;
  mask?: boolean;
  onSubmit: (value: string) => void;
}> = ({ prompt, initial, mask, onSubmit }) => {
  const [value, setValue] = useState(initial);
  return (
    <Box flexDirection="column" padding={1}>
      <Text>{prompt}</Text>
      <Box>
        <Text color="cyan">{"> "}</Text>
        <TextInput value={value} onChange={setValue} onSubmit={onSubmit} {...(mask ? { mask: "•" } : {})} />
      </Box>
    </Box>
  );
};

const TlsDnsStep: React.FC<{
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
                  "./lib/tls/preflight.js"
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
                "./lib/tls/lego-providers.js"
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

const DokployRemoteStep: React.FC<{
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

const WithBuilds: React.FC<{ children: React.ReactNode; tasks: TaskState[] }> = ({
  children,
  tasks,
}) => (
  <Box padding={1}>
    <Box flexDirection="column">{children}</Box>
    <BuildPanel tasks={tasks} />
  </Box>
);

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

const RunStep: React.FC<{
  cfg: InstallConfig;
  log: InstallLog;
  buildStore: TaskStore;
  buildSpecs: { id: string; label: string }[];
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
