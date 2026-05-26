import { describe, it, expect } from "vitest";
import { safeEqual } from "./safe-compare.js";

describe("safeEqual", () => {
  it("true for equal strings", () => expect(safeEqual("abc", "abc")).toBe(true));
  it("false for different strings", () => expect(safeEqual("abc", "abd")).toBe(false));
  it("false for different lengths without throwing", () =>
    expect(safeEqual("abc", "abcd")).toBe(false));
  it("empty vs empty is true; empty vs non-empty is false", () => {
    expect(safeEqual("", "")).toBe(true);
    expect(safeEqual("", "x")).toBe(false);
  });
});
