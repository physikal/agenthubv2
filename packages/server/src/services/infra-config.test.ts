import { describe, it, expect } from "vitest";
import { parseInfraConfig } from "./infra-config.js";

describe("parseInfraConfig", () => {
  it("parses a JSON object into a record", () => {
    expect(parseInfraConfig('{"a":1,"b":"x"}')).toEqual({ a: 1, b: "x" });
  });
  it("throws a contextual error on malformed JSON", () => {
    expect(() => parseInfraConfig("{not json")).toThrow(/invalid infra config JSON/i);
  });
  it("rejects non-object JSON (array, null, scalar)", () => {
    expect(() => parseInfraConfig("[1,2]")).toThrow(/expected a JSON object/i);
    expect(() => parseInfraConfig("null")).toThrow(/expected a JSON object/i);
    expect(() => parseInfraConfig('"x"')).toThrow(/expected a JSON object/i);
  });
});
