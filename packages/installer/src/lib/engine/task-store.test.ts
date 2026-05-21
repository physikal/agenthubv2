import { describe, it, expect, vi } from "vitest";
import { TaskStore } from "./task-store.js";

describe("TaskStore", () => {
  it("starts queued, transitions, and notifies subscribers", () => {
    const store = new TaskStore([{ id: "server", label: "Build server" }]);
    const cb = vi.fn();
    store.subscribe(cb);
    expect(store.snapshot()[0]?.status).toBe("queued");
    store.setStatus("server", "running");
    store.setProgress("server", 3, 9);
    expect(cb).toHaveBeenCalled();
    const s = store.snapshot()[0];
    expect(s?.status).toBe("running");
    expect(s?.progress).toEqual({ current: 3, total: 9 });
  });

  it("records failure with an error message", () => {
    const store = new TaskStore([{ id: "up", label: "Start services" }]);
    store.fail("up", "compose up exited 1");
    const s = store.snapshot()[0];
    expect(s?.status).toBe("failed");
    expect(s?.error).toBe("compose up exited 1");
  });

  it("snapshot is a copy (immutable to callers)", () => {
    const store = new TaskStore([{ id: "a", label: "A" }]);
    store.snapshot()[0]!.status = "done";
    expect(store.snapshot()[0]?.status).toBe("queued");
  });
});
