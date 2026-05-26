import { execFileSync } from "node:child_process";

/**
 * Parse the source IP from `ip route get` output — the address of the
 * default-route interface. Using the default route (rather than scanning all
 * interfaces) avoids picking a Docker bridge IP (`docker0`, `br-*`) on a host
 * that already runs Docker.
 *
 * Example line:
 *   `1.1.1.1 via 192.168.4.1 dev eth0 src 192.168.4.70 uid 1000`
 */
export function parseLanIp(routeStdout: string): string | null {
  const m = /\bsrc\s+(\d{1,3}(?:\.\d{1,3}){3})\b/.exec(routeStdout);
  return m?.[1] ?? null;
}

/**
 * Best-effort detection of the host's primary LAN IPv4. Returns null if `ip`
 * is unavailable or the output can't be parsed — callers treat null as "leave
 * the host setting alone". Runs on the install host (not in a container), so it
 * sees the real LAN interface.
 */
export function detectLanIp(): string | null {
  try {
    const out = execFileSync("ip", ["route", "get", "1.1.1.1"], {
      timeout: 2000,
    }).toString();
    return parseLanIp(out);
  } catch {
    return null;
  }
}
