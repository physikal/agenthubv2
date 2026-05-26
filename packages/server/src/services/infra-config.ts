/**
 * Parse an `infrastructure_configs.config` JSON string into a record. Wraps
 * JSON.parse with a contextual error (instead of a bare SyntaxError) and
 * guards that the result is a non-null, non-array object.
 */
export function parseInfraConfig(json: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (err) {
    throw new Error(
      `invalid infra config JSON: ${err instanceof Error ? err.message : "unknown"}`,
      { cause: err },
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("invalid infra config: expected a JSON object");
  }
  return parsed as Record<string, unknown>;
}
