import type Docker from "dockerode";
import { hostname } from "node:os";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DockerDriver } from "./docker.js";

/**
 * Build a mock dockerode object. createContainer/getImage/getVolume are stubbed
 * so that create() skips image-pull / volume-create and reaches the network +
 * container wiring we care about.
 */
function buildMockDocker() {
  const networkConnect = vi.fn().mockResolvedValue(undefined);
  const networkDisconnect = vi.fn().mockResolvedValue(undefined);
  const networkRemove = vi.fn().mockResolvedValue(undefined);
  const containerStart = vi.fn().mockResolvedValue(undefined);

  const getNetwork = vi.fn(() => ({
    connect: networkConnect,
    disconnect: networkDisconnect,
    remove: networkRemove,
  }));

  const createContainer = vi.fn(async (_opts: unknown) => ({
    id: "cid",
    start: containerStart,
  }));

  const containerInspect = vi.fn();
  const getContainer = vi.fn(() => ({
    start: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn().mockResolvedValue(undefined),
    inspect: containerInspect,
    remove: vi.fn().mockResolvedValue(undefined),
  }));

  const createNetwork = vi.fn().mockResolvedValue(undefined);

  const docker = {
    createNetwork,
    getNetwork,
    createContainer,
    getContainer,
    getVolume: vi.fn(() => ({ inspect: vi.fn().mockResolvedValue({}) })),
    getImage: vi.fn(() => ({ inspect: vi.fn().mockResolvedValue({}) })),
    createVolume: vi.fn().mockResolvedValue(undefined),
    listNetworks: vi.fn().mockResolvedValue([]),
    listContainers: vi.fn().mockResolvedValue([]),
    pull: vi.fn(),
    modem: { followProgress: vi.fn() },
  };

  return {
    docker,
    createNetwork,
    networkConnect,
    networkDisconnect,
    networkRemove,
    createContainer,
    containerInspect,
    getNetwork,
  };
}

describe("DockerDriver per-session network isolation", () => {
  let allowSocketWasSet: string | undefined;

  beforeAll(() => {
    // assertNoHostSocket() runs in the constructor and may trip on a dev box
    // that has /var/run/docker.sock and no DOCKER_HOST. The test injects a mock
    // Docker, so allow the (unused) socket path here.
    allowSocketWasSet = process.env["AGENTHUB_ALLOW_SOCKET_MOUNT"];
    process.env["AGENTHUB_ALLOW_SOCKET_MOUNT"] = "true";
  });

  afterAll(() => {
    if (allowSocketWasSet === undefined) {
      delete process.env["AGENTHUB_ALLOW_SOCKET_MOUNT"];
    } else {
      process.env["AGENTHUB_ALLOW_SOCKET_MOUNT"] = allowSocketWasSet;
    }
  });

  it("creates a per-session network, attaches the container to it, and joins the server with the agenthub-server alias", async () => {
    const m = buildMockDocker();
    const driver = new DockerDriver({
      docker: m.docker as unknown as Docker,
      host: "local",
    });

    const ref = await driver.create({
      workspaceId: "W1",
      userId: "u",
      image: "img",
      env: {},
      volumeName: "v",
    });

    expect(ref.workspaceId).toBe("W1");

    expect(m.createNetwork).toHaveBeenCalledWith(
      expect.objectContaining({ Name: "agenthub-ws-net-W1", Driver: "bridge" }),
    );

    const createArg = m.createContainer.mock.calls[0]?.[0] as unknown as {
      HostConfig: { NetworkMode: string };
    };
    expect(createArg.HostConfig.NetworkMode).toBe("agenthub-ws-net-W1");

    expect(m.getNetwork).toHaveBeenCalledWith("agenthub-ws-net-W1");
    expect(m.networkConnect).toHaveBeenCalledTimes(1);
    const connectArg = m.networkConnect.mock.calls[0]?.[0] as unknown as {
      Container: string;
      EndpointConfig: { Aliases: string[] };
    };
    expect(connectArg.Container).toBe(hostname());
    expect(connectArg.EndpointConfig.Aliases).toContain("agenthub-server");
  });

  it("reads the workspace IP from the per-session network in status()", async () => {
    const m = buildMockDocker();
    m.containerInspect.mockResolvedValue({
      State: { Running: true, Status: "running" },
      NetworkSettings: {
        Networks: { "agenthub-ws-net-W1": { IPAddress: "172.30.0.5" } },
      },
    });
    const driver = new DockerDriver({
      docker: m.docker as unknown as Docker,
      host: "local",
    });

    const s = await driver.status({
      workspaceId: "W1",
      providerId: "cid",
      host: "local",
    });

    expect(s.state).toBe("running");
    expect(s.ip).toBe("172.30.0.5");
  });

  it("removes the per-session network in destroy()", async () => {
    const m = buildMockDocker();
    const driver = new DockerDriver({
      docker: m.docker as unknown as Docker,
      host: "local",
    });

    await driver.destroy({ workspaceId: "W1", providerId: "cid", host: "local" });

    expect(m.getNetwork).toHaveBeenCalledWith("agenthub-ws-net-W1");
    expect(m.networkRemove).toHaveBeenCalledTimes(1);
  });
});
