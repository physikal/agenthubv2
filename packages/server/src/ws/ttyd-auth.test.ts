import { describe, it, expect } from "vitest";
import { ttydCredential } from "./ttyd-auth.js";

describe("ttydCredential", () => {
  it("is base64 of agenthub:<token>", () => {
    expect(ttydCredential("abc123")).toBe(Buffer.from("agenthub:abc123").toString("base64"));
  });
  it("changes with the token", () => {
    expect(ttydCredential("a")).not.toBe(ttydCredential("b"));
  });
});
