import Docker from "dockerode";
import { existsSync } from "node:fs";
import { hostname } from "node:os";
import type {
  ProvisionerDriver,
  WorkspaceCreateRequest,
  WorkspaceRef,
  WorkspaceStatus,
} from "./types.js";

/** Label we stamp on every workspace so listAll() can find them. */
const MANAGED_LABEL = "io.agenthub.workspace";
const WORKSPACE_ID_LABEL = "io.agenthub.workspaceId";

const AGENT_PORT = 9876;
const TTYD_PORT = 7681;

function assertNoHostSocket(): void {
  if (process.env["AGENTHUB_ALLOW_SOCKET_MOUNT"] === "true") return;
  if (!existsSync("/var/run/docker.sock")) return;
  if (process.env["DOCKER_HOST"]) return; // explicit TCP host is fine

  throw new Error(
    "Refusing to start: /var/run/docker.sock is mounted into this " +
      "container, which gives AgentHub root-equivalent access to the host. " +
      "Connect to a rootless Docker daemon via DOCKER_HOST=tcp://...  " +
      "(set AGENTHUB_ALLOW_SOCKET_MOUNT=true to override — NOT recommended).",
  );
}

export interface DockerDriverOptions {
  /** Rootless daemon URI, e.g. tcp://127.0.0.1:2375 or unix:///run/user/1000/docker.sock. */
  dockerHost?: string;
  /** Legacy fallback network name (only read in status() for old workspaces). */
  network?: string;
  /** Hostname prefix for workspaces (for readability in `docker ps`). */
  namePrefix?: string;
  /** Host label stamped on every WorkspaceRef. Defaults from dockerHost or "local". */
  host?: string;
  /** Injected dockerode client (tests). When set, the real client is not built. */
  docker?: Docker;
}

export class DockerDriver implements ProvisionerDriver {
  readonly mode = "docker" as const;
  private readonly docker: Docker;
  private readonly network: string;
  private readonly namePrefix: string;
  private readonly host: string;
  /** Per-session networks the server has already joined (in-process cache). */
  private readonly connectedNets = new Set<string>();

  constructor(opts: DockerDriverOptions = {}) {
    assertNoHostSocket();
    const dockerHost = opts.dockerHost ?? process.env["DOCKER_HOST"];
    if (opts.docker) {
      this.docker = opts.docker;
      this.host = opts.host ?? dockerHost ?? "local";
    } else if (dockerHost) {
      const url = new URL(dockerHost);
      if (url.protocol === "tcp:") {
        this.docker = new Docker({
          host: url.hostname,
          port: Number(url.port || "2375"),
        });
      } else if (url.protocol === "unix:") {
        this.docker = new Docker({ socketPath: url.pathname });
      } else {
        throw new Error(`Unsupported DOCKER_HOST protocol: ${url.protocol}`);
      }
      this.host = opts.host ?? dockerHost;
    } else {
      // Fallback to dockerode's default (this will try to use the socket; the
      // assertNoHostSocket guard above ensures we don't do this on accident
      // when AgentHub itself runs in a container).
      this.docker = new Docker();
      this.host = opts.host ?? "local";
    }
    this.network = opts.network ?? "agenthub";
    this.namePrefix = opts.namePrefix ?? "agenthub-ws";
  }

  /** Deterministic per-session network name derived from the workspaceId. */
  private wsNetName(id: string): string {
    return `agenthub-ws-net-${id}`;
  }

  /**
   * DNS alias the server must answer to on the per-session network. Derived
   * from AGENTHUB_PORTAL_URL so the agent's `http://agenthub-server:3000`
   * resolves once the workspace is off the shared bridge.
   */
  private serverAlias(): string {
    const u = process.env["AGENTHUB_PORTAL_URL"];
    try {
      return u ? new URL(u).hostname : "agenthub-server";
    } catch {
      return "agenthub-server";
    }
  }

  /**
   * Join the AgentHub server container to a per-session network under the
   * `agenthub-server` alias so the workspace agent can reach it. Idempotent and
   * re-appliable after a `--force-recreate` drops manual connections.
   */
  private async ensureServerOnNet(netName: string): Promise<void> {
    if (this.connectedNets.has(netName)) return;
    try {
      await this.docker.getNetwork(netName).connect({
        Container: hostname(),
        EndpointConfig: { Aliases: [this.serverAlias()] },
      });
      this.connectedNets.add(netName);
    } catch (err) {
      // Already a member of the network — treat as connected.
      if (hasStatusCode(err, 403) || hasStatusCode(err, 409)) {
        this.connectedNets.add(netName);
        return;
      }
      // Network is gone — nothing to join.
      if (isNotFound(err)) return;
      throw err;
    }
  }

  /** Create the per-session bridge network. No-op if it already exists. */
  private async createSessionNet(id: string): Promise<string> {
    const name = this.wsNetName(id);
    try {
      await this.docker.createNetwork({ Name: name, Driver: "bridge" });
    } catch (err) {
      if (!hasStatusCode(err, 409)) throw err;
    }
    return name;
  }

  async create(req: WorkspaceCreateRequest): Promise<WorkspaceRef> {
    await this.ensureVolume(req.volumeName, req.userId);

    await this.ensureImage(req.image);

    const netName = await this.createSessionNet(req.workspaceId);

    const name = `${this.namePrefix}-${req.workspaceId}`;
    const envEntries = Object.entries(req.env).map(
      ([k, v]) => `${k}=${v}`,
    );

    const container = await this.docker.createContainer({
      Image: req.image,
      name,
      Env: envEntries,
      Labels: {
        [MANAGED_LABEL]: "true",
        [WORKSPACE_ID_LABEL]: req.workspaceId,
        "io.agenthub.userId": req.userId,
      },
      ExposedPorts: {
        [`${AGENT_PORT}/tcp`]: {},
        [`${TTYD_PORT}/tcp`]: {},
      },
      HostConfig: {
        NetworkMode: netName,
        Binds: [`${req.volumeName}:/home/coder`],
        RestartPolicy: { Name: "unless-stopped" },
        // No --privileged. No socket mount. Rootless friendly.
      },
    });

    await container.start();

    await this.ensureServerOnNet(netName);

    return {
      workspaceId: req.workspaceId,
      providerId: container.id,
      host: this.host,
    };
  }

  /**
   * Make sure the workspace image is present locally, pulling it if not. A
   * registry-backed WORKSPACE_IMAGE (e.g. ghcr.io/.../agenthubv2-workspace) is
   * never fetched by the compose stack — it's only referenced at session
   * create — so without this `createContainer` 404s with "No such image".
   * Locally-built `:local` images are already present, so inspect succeeds and
   * no pull is attempted.
   */
  private async ensureImage(image: string): Promise<void> {
    try {
      await this.docker.getImage(image).inspect();
      return;
    } catch {
      // Not present locally — pull it below.
    }
    await new Promise<void>((resolve, reject) => {
      this.docker.pull(image, (err: Error | null, stream: NodeJS.ReadableStream | undefined) => {
        if (err || !stream) {
          reject(
            err ??
              new Error(
                `Cannot pull workspace image "${image}" — no stream returned. ` +
                  "Check the image reference and registry access.",
              ),
          );
          return;
        }
        this.docker.modem.followProgress(stream, (doneErr: Error | null) => {
          if (doneErr) reject(doneErr);
          else resolve();
        });
      });
    });
  }

  private async ensureVolume(name: string, userId: string): Promise<void> {
    try {
      await this.docker.getVolume(name).inspect();
      return;
    } catch {
      // fall through to create
    }
    await this.docker.createVolume({
      Name: name,
      Labels: {
        [MANAGED_LABEL]: "true",
        "io.agenthub.userId": userId,
      },
    });
  }

  async start(ref: WorkspaceRef): Promise<void> {
    const c = this.docker.getContainer(ref.providerId);
    try {
      await c.start();
    } catch (err) {
      if (isAlreadyStarted(err)) return;
      throw err;
    }
  }

  async stop(ref: WorkspaceRef): Promise<void> {
    const c = this.docker.getContainer(ref.providerId);
    try {
      await c.stop({ t: 10 });
    } catch (err) {
      if (isAlreadyStopped(err)) return;
      throw err;
    }
  }

  async destroy(
    ref: WorkspaceRef,
    opts?: { keepVolume?: boolean },
  ): Promise<void> {
    const c = this.docker.getContainer(ref.providerId);
    try {
      await c.remove({ force: true, v: opts?.keepVolume === false });
    } catch (err) {
      if (!isNotFound(err)) throw err;
    }

    // Best-effort teardown of the per-session network. Never let cleanup
    // failures escape destroy().
    const net = this.wsNetName(ref.workspaceId);
    this.connectedNets.delete(net);
    try {
      await this.docker
        .getNetwork(net)
        .disconnect({ Container: hostname(), Force: true });
    } catch {
      // server may already be detached, or the network is gone
    }
    try {
      await this.docker.getNetwork(net).remove();
    } catch {
      // network not found or still in use — leave it
    }
  }

  async status(ref: WorkspaceRef): Promise<WorkspaceStatus> {
    const wsNet = this.wsNetName(ref.workspaceId);
    // Re-apply the server connection on the reconnect path (a --force-recreate
    // of the server drops manual network joins). Never crash status() on it.
    try {
      await this.ensureServerOnNet(wsNet);
    } catch {
      // ignore — status must report container state regardless
    }
    try {
      const info = await this.docker.getContainer(ref.providerId).inspect();
      const running = info.State.Running;
      const ip =
        info.NetworkSettings.Networks[wsNet]?.IPAddress ||
        info.NetworkSettings.Networks[this.network]?.IPAddress ||
        null;
      return {
        workspaceId: ref.workspaceId,
        state: running ? "running" : "stopped",
        ip,
        detail: info.State.Status ?? "",
      };
    } catch (err) {
      if (isNotFound(err)) {
        return {
          workspaceId: ref.workspaceId,
          state: "destroyed",
          ip: null,
          detail: "container not found",
        };
      }
      throw err;
    }
  }

  async waitForIp(ref: WorkspaceRef, timeoutMs = 60_000): Promise<string> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const s = await this.status(ref);
      if (s.state === "running" && s.ip) return s.ip;
      if (s.state === "destroyed") {
        throw new Error(`Workspace ${ref.workspaceId} was destroyed`);
      }
      await sleep(1_000);
    }
    throw new Error(
      `Workspace ${ref.workspaceId} did not report an IP within ${String(timeoutMs)}ms`,
    );
  }

  async listAll(): Promise<WorkspaceRef[]> {
    const containers = await this.docker.listContainers({
      all: true,
      filters: { label: [`${MANAGED_LABEL}=true`] },
    });
    return containers.map((c) => ({
      workspaceId: c.Labels[WORKSPACE_ID_LABEL] ?? c.Id,
      providerId: c.Id,
      host: this.host,
    }));
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function isNotFound(err: unknown): boolean {
  return hasStatusCode(err, 404);
}
function isAlreadyStarted(err: unknown): boolean {
  return hasStatusCode(err, 304);
}
function isAlreadyStopped(err: unknown): boolean {
  return hasStatusCode(err, 304);
}
function hasStatusCode(err: unknown, code: number): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "statusCode" in err &&
    (err as { statusCode: unknown }).statusCode === code
  );
}
