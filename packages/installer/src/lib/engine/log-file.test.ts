import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { openInstallLog } from "./log-file.js";

describe("openInstallLog", () => {
  it("writes lines to the file and keeps a per-task tail", () => {
    const log = openInstallLog();
    for (let i = 0; i < 50; i++) log.append("build", `line ${i}`);
    log.append("up", "compose up");
    const onDisk = readFileSync(log.path, "utf8");
    expect(onDisk).toContain("[build] line 49");
    expect(onDisk).toContain("[up] compose up");
    const tail = log.tail("build", 20);
    expect(tail).toHaveLength(20);
    expect(tail.at(-1)).toBe("line 49");
    expect(tail[0]).toBe("line 30");
  });
});
