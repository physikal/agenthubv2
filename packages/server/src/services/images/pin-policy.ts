import type { ImageKey } from "./types.js";

export interface SemverParts {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly raw: string;
  readonly variant: string | undefined;
  /**
   * How many numeric components the tag actually specified (1=major-only
   * like `16-alpine`, 2=major.minor like `v3.6`, 3=major.minor.patch).
   * Used to keep update suggestions in the same tag *style* as the pin:
   * a rolling `16-alpine` pin must NOT be offered `16.9-alpine` (the
   * rolling tag already tracks it) — only a higher-precision tag at the
   * same precision counts as a real update.
   */
  readonly precision: number;
}

export type PinPolicy =
  | {
      readonly mode: "semver";
      readonly matcher: RegExp;
      readonly extract: (m: RegExpMatchArray) => SemverParts;
    }
  | { readonly mode: "digest" };

const traefikMatcher = /^v(\d+)\.(\d+)(?:\.(\d+))?$/;
const pgRedisMatcher = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(-alpine)?$/;

export const PIN_POLICY: Record<ImageKey, PinPolicy> = {
  traefik: {
    mode: "semver",
    matcher: traefikMatcher,
    extract: (m) => ({
      major: Number(m[1]),
      minor: Number(m[2]),
      patch: m[3] ? Number(m[3]) : 0,
      raw: m[0],
      variant: undefined,
      // traefik tags always carry major.minor, patch optional.
      precision: m[3] ? 3 : 2,
    }),
  },
  postgres: {
    mode: "semver",
    matcher: pgRedisMatcher,
    extract: (m) => ({
      major: Number(m[1]),
      minor: m[2] ? Number(m[2]) : 0,
      patch: m[3] ? Number(m[3]) : 0,
      raw: m[0],
      variant: m[4] ?? undefined,
      precision: m[3] ? 3 : m[2] ? 2 : 1,
    }),
  },
  redis: {
    mode: "semver",
    matcher: pgRedisMatcher,
    extract: (m) => ({
      major: Number(m[1]),
      minor: m[2] ? Number(m[2]) : 0,
      patch: m[3] ? Number(m[3]) : 0,
      raw: m[0],
      variant: m[4] ?? undefined,
      precision: m[3] ? 3 : m[2] ? 2 : 1,
    }),
  },
  infisical: { mode: "digest" },
};

/** Returns `'unknown'` if the tag doesn't match the policy regex. */
export function classify(tag: string, policy: PinPolicy): SemverParts | "unknown" {
  if (policy.mode === "digest") return "unknown";
  const m = tag.match(policy.matcher);
  if (!m) return "unknown";
  return policy.extract(m);
}

function cmp(a: SemverParts, b: SemverParts): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

/**
 * Newest tag within the pinned major, preserving variant stickiness.
 * If `pinned` is provided, candidates are restricted to its precision (so a
 * rolling `16-alpine` pin isn't offered `16.9-alpine`) and the result must
 * be strictly newer than it.
 */
export function newestWithinMajor(
  tags: readonly SemverParts[],
  pinnedMajor: number,
  variant: string | undefined,
  pinned?: SemverParts,
): SemverParts | null {
  const inMajor = tags.filter(
    (t) =>
      t.major === pinnedMajor &&
      t.variant === variant &&
      (pinned ? t.precision === pinned.precision : true),
  );
  if (inMajor.length === 0) return null;
  const newest = inMajor.reduce((best, cur) => (cmp(cur, best) > 0 ? cur : best));
  if (pinned && cmp(newest, pinned) <= 0) return null;
  return newest;
}

/**
 * Newest tag with a higher major than the pin. When `variant`/`precision`
 * are supplied (the poller always does), candidates are restricted to the
 * pin's variant + precision so a major bump is offered in the same tag style
 * (e.g. `17-alpine` for a `16-alpine` pin, not `17.2-alpine` or bare `17`).
 */
export function newestAcrossMajor(
  tags: readonly SemverParts[],
  pinnedMajor: number,
  variant?: string | undefined,
  precision?: number,
): SemverParts | null {
  const above = tags.filter(
    (t) =>
      t.major > pinnedMajor &&
      (precision === undefined || t.precision === precision) &&
      (precision === undefined || t.variant === variant),
  );
  if (above.length === 0) return null;
  return above.reduce((best, cur) => (cmp(cur, best) > 0 ? cur : best));
}

export function parsePinnedRef(ref: string): { readonly image: string; readonly tag: string } {
  const idx = ref.lastIndexOf(":");
  // Guard against scheme-looking strings; only treat the last `:`-segment as
  // a tag if it doesn't contain `/` (registry hosts use `host:port/image`).
  if (idx === -1 || ref.slice(idx).includes("/")) {
    return { image: ref, tag: "latest" };
  }
  return { image: ref.slice(0, idx), tag: ref.slice(idx + 1) };
}
