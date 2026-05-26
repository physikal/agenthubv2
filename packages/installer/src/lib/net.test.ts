import { describe, expect, it } from "vitest";
import { parseLanIp } from "./net.js";

describe("parseLanIp", () => {
  it("extracts the src IP from a typical `ip route get` line", () => {
    const out = "1.1.1.1 via 192.168.4.1 dev eth0 src 192.168.4.70 uid 1000 \n    cache";
    expect(parseLanIp(out)).toBe("192.168.4.70");
  });

  it("handles output with no leading gateway (directly-connected)", () => {
    expect(parseLanIp("1.1.1.1 dev eth0 src 10.0.0.5 uid 0")).toBe("10.0.0.5");
  });

  it("returns null when there is no src field", () => {
    expect(parseLanIp("1.1.1.1 via 192.168.4.1 dev eth0")).toBeNull();
  });

  it("returns null on empty output", () => {
    expect(parseLanIp("")).toBeNull();
  });
});
