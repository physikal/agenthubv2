import { timingSafeEqual } from "node:crypto";

/**
 * Constant-time string comparison. A length mismatch returns false without an
 * early-exit timing leak (it still runs one equal-length comparison first).
 */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) {
    timingSafeEqual(ab, ab);
    return false;
  }
  return timingSafeEqual(ab, bb);
}
