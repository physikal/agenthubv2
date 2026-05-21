/**
 * Parse a BuildKit `--progress=plain` line for its step marker. Lines look like
 * `#12 [ 7/15] RUN ...` or `#8 [stage-name 4/9] COPY ...`. Returns the current
 * step + total layer count, or null when the line carries no step marker.
 */
export function parseBuildkitProgress(line: string): { step: number; total: number } | null {
  // Match the LAST [..x/y] marker on the line (the active layer). The optional
  // leading word(s) is the stage name; \s* tolerates the `[ 7/15]` padding.
  const m = /\[[^\]]*?(\d+)\/(\d+)\]/.exec(line);
  if (!m || !m[1] || !m[2]) return null;
  const step = Number(m[1]);
  const total = Number(m[2]);
  if (!Number.isFinite(step) || !Number.isFinite(total) || total <= 0) return null;
  return { step, total };
}
