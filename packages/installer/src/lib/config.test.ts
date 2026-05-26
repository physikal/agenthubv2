import { describe, expect, it } from "vitest";
import {
  appUrl,
  applyEnvOverrides,
  emptyConfig,
  infisicalConsoleUrl,
  missingRequiredForHeadless,
  renderEnv,
  withPublicHostFallback,
} from "./config.js";

describe("withPublicHostFallback", () => {
  it("sets the LAN IP on a localhost install with no explicit publicHost", () => {
    const cfg = { ...emptyConfig(), domain: "localhost", publicHost: "" };
    expect(withPublicHostFallback(cfg, "192.168.4.70").publicHost).toBe("192.168.4.70");
  });

  it("leaves an explicit publicHost untouched", () => {
    const cfg = { ...emptyConfig(), domain: "localhost", publicHost: "10.0.0.9" };
    expect(withPublicHostFallback(cfg, "192.168.4.70").publicHost).toBe("10.0.0.9");
  });

  it("leaves real-domain installs alone (they already resolve)", () => {
    const cfg = { ...emptyConfig(), domain: "agents.acme.io", publicHost: "" };
    expect(withPublicHostFallback(cfg, "192.168.4.70").publicHost).toBe("");
  });

  it("is a no-op when the LAN IP can't be detected", () => {
    const cfg = { ...emptyConfig(), domain: "localhost", publicHost: "" };
    expect(withPublicHostFallback(cfg, null).publicHost).toBe("");
  });

  it("makes deploy URLs use the IP — renderEnv reflects the stamped host", () => {
    const cfg = withPublicHostFallback(
      { ...emptyConfig(), domain: "localhost", publicHost: "" },
      "192.168.4.70",
    );
    expect(renderEnv(cfg)).toContain("AGENTHUB_PUBLIC_HOST=192.168.4.70");
  });
});

describe("appUrl", () => {
  it("uses http for lan installs, even on a real IP/hostname", () => {
    expect(appUrl({ ...emptyConfig(), accessMode: "lan", domain: "192.168.4.70" })).toBe(
      "http://192.168.4.70",
    );
    expect(appUrl({ ...emptyConfig(), accessMode: "lan", domain: "agents.acme.io" })).toBe(
      "http://agents.acme.io",
    );
  });

  it("uses https for public installs", () => {
    expect(appUrl({ ...emptyConfig(), accessMode: "public", domain: "agents.acme.io" })).toBe(
      "https://agents.acme.io",
    );
  });

  it("matches the AGENTHUB_PUBLIC_URL written to .env", () => {
    const cfg = { ...emptyConfig(), accessMode: "lan" as const, domain: "192.168.4.70" };
    expect(renderEnv(cfg)).toContain(`AGENTHUB_PUBLIC_URL=${appUrl(cfg)}`);
  });
});

describe("infisicalConsoleUrl", () => {
  it("targets :8443 on the host with the access-mode scheme", () => {
    expect(
      infisicalConsoleUrl({ ...emptyConfig(), accessMode: "lan", domain: "192.168.4.70" }),
    ).toBe("http://192.168.4.70:8443");
    expect(
      infisicalConsoleUrl({ ...emptyConfig(), accessMode: "public", domain: "agents.acme.io" }),
    ).toBe("https://agents.acme.io:8443");
  });

  it("prefers publicHost over domain (localhost installs browsed via LAN IP)", () => {
    expect(
      infisicalConsoleUrl({
        ...emptyConfig(),
        accessMode: "lan",
        domain: "localhost",
        publicHost: "192.168.4.70",
      }),
    ).toBe("http://192.168.4.70:8443");
  });
});

describe("emptyConfig", () => {
  it("generates distinct random passwords per call", () => {
    const a = emptyConfig();
    const b = emptyConfig();
    expect(a.infisicalDbPassword).not.toBe(b.infisicalDbPassword);
    expect(a.infisicalAuthSecret).not.toBe(b.infisicalAuthSecret);
    expect(a.infisicalEncryptionKey).not.toBe(b.infisicalEncryptionKey);
  });

  it("generates Infisical encryption key at 16 bytes hex (32 chars)", () => {
    const cfg = emptyConfig();
    expect(cfg.infisicalEncryptionKey).toMatch(/^[0-9a-f]{32}$/);
  });

  it("defaults mode=docker and domain=localhost", () => {
    const cfg = emptyConfig();
    expect(cfg.mode).toBe("docker");
    expect(cfg.domain).toBe("localhost");
  });
});

describe("renderEnv", () => {
  it("produces a complete docker-compose .env", () => {
    const cfg = emptyConfig();
    cfg.domain = "example.com";
    cfg.tlsEmail = "ops@example.com";
    cfg.mode = "docker";
    cfg.adminPassword = "hunter2";

    const env = renderEnv(cfg);

    expect(env).toContain("DOMAIN=example.com");
    expect(env).toContain("TLS_EMAIL=ops@example.com");
    expect(env).toContain("PROVISIONER_MODE=docker");
    expect(env).toContain("AGENTHUB_ADMIN_PASSWORD=hunter2");
    expect(env).toContain(`INFISICAL_ENCRYPTION_KEY=${cfg.infisicalEncryptionKey}`);
  });

  it("emits Dokploy fields even when blank (for remote mode toggling)", () => {
    const cfg = emptyConfig();
    const env = renderEnv(cfg);
    expect(env).toContain("DOKPLOY_URL=");
    expect(env).toContain("DOKPLOY_API_TOKEN=");
  });

  it("uses a permissive PathPrefix host rule for localhost installs", () => {
    const cfg = emptyConfig();
    cfg.domain = "localhost";
    const env = renderEnv(cfg);
    expect(env).toContain("AGENTHUB_HOST_RULE=PathPrefix(`/`)");
  });

  it("uses a strict Host() rule for real-domain installs", () => {
    const cfg = emptyConfig();
    cfg.domain = "agents.acme.io";
    const env = renderEnv(cfg);
    expect(env).toContain("AGENTHUB_HOST_RULE=Host(`agents.acme.io`)");
  });

  it("emits AGENTHUB_PUBLIC_HOST (blank by default — compose falls back to DOMAIN)", () => {
    const cfg = emptyConfig();
    const env = renderEnv(cfg);
    expect(env).toContain("AGENTHUB_PUBLIC_HOST=");
  });

  it("carries an explicit publicHost through to the env file", () => {
    const cfg = emptyConfig();
    cfg.publicHost = "192.168.1.42";
    const env = renderEnv(cfg);
    expect(env).toContain("AGENTHUB_PUBLIC_HOST=192.168.1.42");
  });

  it("emits AGENTHUB_OWNER blank by default", () => {
    const cfg = emptyConfig();
    const env = renderEnv(cfg);
    expect(env).toContain("AGENTHUB_OWNER=");
  });

  it("lan mode: emits plain-HTTP infisical URL + tls=false", () => {
    const cfg = emptyConfig();
    cfg.domain = "192.168.1.42";
    cfg.accessMode = "lan";
    const env = renderEnv(cfg);
    expect(env).toContain("AGENTHUB_INFISICAL_TLS=false");
    expect(env).toContain("AGENTHUB_INFISICAL_URL=http://192.168.1.42:8443");
  });

  it("public mode: emits https infisical URL + tls=true", () => {
    const cfg = emptyConfig();
    cfg.domain = "agents.acme.io";
    cfg.accessMode = "public";
    cfg.tlsEmail = "ops@acme.io";
    const env = renderEnv(cfg);
    expect(env).toContain("AGENTHUB_INFISICAL_TLS=true");
    expect(env).toContain("AGENTHUB_INFISICAL_URL=https://agents.acme.io:8443");
  });

  it("lan mode with DOMAIN=localhost + publicHost: uses publicHost for Infisical URL (CORS)", () => {
    const cfg = emptyConfig();
    cfg.domain = "localhost";
    cfg.publicHost = "192.168.1.42";
    cfg.accessMode = "lan";
    const env = renderEnv(cfg);
    // publicHost wins so the browser can actually open the page without
    // hitting Infisical's CORS Allow-Origin guard.
    expect(env).toContain("AGENTHUB_INFISICAL_URL=http://192.168.1.42:8443");
  });

  it("carries an explicit ownerUidGid through to the env file", () => {
    const cfg = emptyConfig();
    cfg.ownerUidGid = "1000:1000";
    const env = renderEnv(cfg);
    expect(env).toContain("AGENTHUB_OWNER=1000:1000");
  });
});

describe("applyEnvOverrides", () => {
  it("pulls documented AGENTHUB_* vars onto the config", () => {
    const cfg = emptyConfig();
    const out = applyEnvOverrides(cfg, {
      AGENTHUB_MODE: "dokploy-remote",
      AGENTHUB_DOMAIN: "agents.acme.io",
      AGENTHUB_TLS_EMAIL: "foo@acme.io",
      AGENTHUB_ADMIN_PASSWORD: "shhh",
      AGENTHUB_DOKPLOY_URL: "https://dokploy.acme.io",
      AGENTHUB_DOKPLOY_API_TOKEN: "tok",
      AGENTHUB_DOKPLOY_PROJECT_ID: "proj",
      AGENTHUB_DOKPLOY_ENVIRONMENT_ID: "env",
      AGENTHUB_PUBLIC_HOST: "10.0.0.5",
      AGENTHUB_OWNER: "1000:1000",
    });
    expect(out.mode).toBe("dokploy-remote");
    expect(out.domain).toBe("agents.acme.io");
    expect(out.tlsEmail).toBe("foo@acme.io");
    expect(out.adminPassword).toBe("shhh");
    expect(out.dokployUrl).toBe("https://dokploy.acme.io");
    expect(out.dokployEnvironmentId).toBe("env");
    expect(out.publicHost).toBe("10.0.0.5");
    expect(out.ownerUidGid).toBe("1000:1000");
  });

  it("leaves unrelated fields alone", () => {
    const cfg = emptyConfig();
    const original = cfg.infisicalEncryptionKey;
    const out = applyEnvOverrides(cfg, { AGENTHUB_DOMAIN: "x" });
    expect(out.infisicalEncryptionKey).toBe(original);
  });
});

describe("missingRequiredForHeadless", () => {
  it("is empty for a valid docker+localhost config", () => {
    const cfg = emptyConfig();
    cfg.adminPassword = "x";
    expect(missingRequiredForHeadless(cfg)).toEqual([]);
  });

  it("demands TLS email when public mode + domain != localhost", () => {
    const cfg = emptyConfig();
    cfg.accessMode = "public";
    cfg.domain = "agents.acme.io";
    expect(missingRequiredForHeadless(cfg)).toContain("AGENTHUB_TLS_EMAIL");
  });

  it("does NOT demand TLS email in lan mode with a non-localhost domain", () => {
    // Lan mode serves plain HTTP and ignores TLS_EMAIL. Pre-fix this case
    // erroneously failed the headless gate, blocking lan-mode installs on
    // an IP/hostname.
    const cfg = emptyConfig();
    cfg.adminPassword = "x";
    cfg.accessMode = "lan";
    cfg.domain = "192.168.4.13";
    expect(missingRequiredForHeadless(cfg)).not.toContain("AGENTHUB_TLS_EMAIL");
  });

  it("demands all four Dokploy-remote vars", () => {
    const cfg = emptyConfig();
    cfg.mode = "dokploy-remote";
    const missing = missingRequiredForHeadless(cfg);
    expect(missing).toContain("AGENTHUB_DOKPLOY_URL");
    expect(missing).toContain("AGENTHUB_DOKPLOY_API_TOKEN");
    expect(missing).toContain("AGENTHUB_DOKPLOY_PROJECT_ID");
    expect(missing).toContain("AGENTHUB_DOKPLOY_ENVIRONMENT_ID");
  });
});

describe("renderEnv COMPOSE_FILE", () => {
  it("omits COMPOSE_FILE for lan mode installs", () => {
    const cfg = { ...emptyConfig(), accessMode: "lan" as const, domain: "192.168.1.5" };
    const env = renderEnv(cfg);
    expect(env).not.toContain("COMPOSE_FILE=");
  });

  it("omits COMPOSE_FILE for localhost (lan mode)", () => {
    const cfg = { ...emptyConfig(), accessMode: "lan" as const, domain: "localhost" };
    const env = renderEnv(cfg);
    expect(env).not.toContain("COMPOSE_FILE=");
  });

  it("sets COMPOSE_FILE for public mode installs", () => {
    const cfg = {
      ...emptyConfig(),
      accessMode: "public" as const,
      domain: "foo.com",
      tlsEmail: "x@y.com",
    };
    const env = renderEnv(cfg);
    expect(env).toContain(
      "COMPOSE_FILE=docker-compose.yml:traefik.override.yml",
    );
  });
});

describe("renderEnv ACCESS_MODE + PUBLIC_URL", () => {
  it("lan mode: PUBLIC_URL is http; TRAEFIK_ENTRYPOINT=web; no COMPOSE_FILE override", () => {
    const env = renderEnv({ ...emptyConfig(), accessMode: "lan", domain: "192.168.1.5" });
    expect(env).toContain("AGENTHUB_ACCESS_MODE=lan");
    expect(env).toContain("AGENTHUB_PUBLIC_URL=http://192.168.1.5");
    expect(env).toContain("AGENTHUB_TRAEFIK_ENTRYPOINT=web");
    expect(env).not.toContain("COMPOSE_FILE=");
  });

  it("public mode: PUBLIC_URL is https; TRAEFIK_ENTRYPOINT=websecure; COMPOSE_FILE includes override", () => {
    const env = renderEnv({
      ...emptyConfig(),
      accessMode: "public",
      domain: "agenthub.example.com",
    });
    expect(env).toContain("AGENTHUB_ACCESS_MODE=public");
    expect(env).toContain("AGENTHUB_PUBLIC_URL=https://agenthub.example.com");
    expect(env).toContain("AGENTHUB_TRAEFIK_ENTRYPOINT=websecure");
    expect(env).toContain("COMPOSE_FILE=docker-compose.yml:traefik.override.yml");
  });

  it("localhost still maps to lan", () => {
    const env = renderEnv({ ...emptyConfig(), accessMode: "lan", domain: "localhost" });
    expect(env).toContain("AGENTHUB_PUBLIC_URL=http://localhost");
  });
});

describe("AGENTHUB_LAN_IP env var", () => {
  it("renderEnv does not emit AGENTHUB_LAN_IP (lanIp removed from config)", () => {
    // lanIp was removed in the access-mode redesign; renderEnv must not emit it.
    expect(renderEnv(emptyConfig())).not.toContain("AGENTHUB_LAN_IP=");
  });
});

describe("dns-01 config fields", () => {
  it("defaults dnsProvider to empty + dnsEnvVars to empty object", () => {
    const cfg = emptyConfig();
    expect(cfg.tlsDnsProvider).toBe("");
    expect(cfg.tlsDnsEnvVars).toEqual({});
  });

  it("AGENTHUB_TLS_DNS_PROVIDER is read", () => {
    const cfg = applyEnvOverrides(emptyConfig(), {
      AGENTHUB_TLS_DNS_PROVIDER: "cloudflare",
    });
    expect(cfg.tlsDnsProvider).toBe("cloudflare");
  });

  it("AGENTHUB_CLOUDFLARE_API_TOKEN maps to CF_DNS_API_TOKEN in dnsEnvVars", () => {
    const cfg = applyEnvOverrides(emptyConfig(), {
      AGENTHUB_TLS_DNS_PROVIDER: "cloudflare",
      AGENTHUB_CLOUDFLARE_API_TOKEN: "tok-123",
    });
    expect(cfg.tlsDnsEnvVars).toEqual({ CF_DNS_API_TOKEN: "tok-123" });
  });

  it("dns-01 mode requires dnsProvider in headless validation", () => {
    const cfg = {
      ...emptyConfig(),
      domain: "foo.com",
      tlsMode: "dns-01" as const,
      tlsEmail: "x@y.com",
    };
    expect(missingRequiredForHeadless(cfg)).toContain("AGENTHUB_TLS_DNS_PROVIDER");
  });

  it("dns-01 cloudflare requires CF_DNS_API_TOKEN in dnsEnvVars", () => {
    const cfg = {
      ...emptyConfig(),
      domain: "foo.com",
      tlsMode: "dns-01" as const,
      tlsEmail: "x@y.com",
      tlsDnsProvider: "cloudflare",
    };
    expect(missingRequiredForHeadless(cfg)).toContain(
      "AGENTHUB_CLOUDFLARE_API_TOKEN (or CF_DNS_API_TOKEN)",
    );
  });
});

describe("applyEnvOverrides for other providers", () => {
  it("forwards Route53's lego env vars when provider=route53", () => {
    const cfg = applyEnvOverrides(emptyConfig(), {
      AGENTHUB_TLS_DNS_PROVIDER: "route53",
      AWS_ACCESS_KEY_ID: "AKIA...",
      AWS_SECRET_ACCESS_KEY: "secret",
      AWS_REGION: "us-east-1",
    });
    expect(cfg.tlsDnsEnvVars).toEqual({
      AWS_ACCESS_KEY_ID: "AKIA...",
      AWS_SECRET_ACCESS_KEY: "secret",
      AWS_REGION: "us-east-1",
    });
  });

  it("does not forward unrelated env vars", () => {
    const cfg = applyEnvOverrides(emptyConfig(), {
      AGENTHUB_TLS_DNS_PROVIDER: "route53",
      AWS_ACCESS_KEY_ID: "AKIA...",
      AWS_SECRET_ACCESS_KEY: "secret",
      AWS_REGION: "us-east-1",
      UNRELATED_VAR: "nope",
    });
    expect(cfg.tlsDnsEnvVars).not.toHaveProperty("UNRELATED_VAR");
  });

  it("missingRequiredForHeadless flags missing route53 vars", () => {
    const cfg = {
      ...emptyConfig(),
      domain: "foo.com",
      tlsMode: "dns-01" as const,
      tlsEmail: "x@y.com",
      tlsDnsProvider: "route53",
      tlsDnsEnvVars: { AWS_ACCESS_KEY_ID: "x" },
    };
    const missing = missingRequiredForHeadless(cfg);
    expect(missing).toContain("AWS_SECRET_ACCESS_KEY");
    expect(missing).toContain("AWS_REGION");
  });
});

describe("tlsMode", () => {
  it("defaults to 'public-alpn'", () => {
    expect(emptyConfig().tlsMode).toBe("public-alpn");
  });

  it("applies AGENTHUB_TLS_MODE override", () => {
    const cfg = applyEnvOverrides(emptyConfig(), {
      AGENTHUB_TLS_MODE: "dns-01",
    });
    expect(cfg.tlsMode).toBe("dns-01");
  });

  it("rejects unknown TLS mode at validation", () => {
    const cfg = applyEnvOverrides(emptyConfig(), {
      AGENTHUB_TLS_MODE: "wat",
    });
    expect(missingRequiredForHeadless(cfg)).toContain(
      "AGENTHUB_TLS_MODE (got 'wat'; valid: public-alpn, dns-01)",
    );
  });
});

describe("accessMode", () => {
  it("defaults to 'lan'", () => {
    expect(emptyConfig().accessMode).toBe("lan");
  });

  it("applies AGENTHUB_ACCESS_MODE override", () => {
    const cfg = applyEnvOverrides(emptyConfig(), {
      AGENTHUB_ACCESS_MODE: "public",
    });
    expect(cfg.accessMode).toBe("public");
  });

  it("rejects unknown access mode at validation", () => {
    const cfg = applyEnvOverrides(emptyConfig(), {
      AGENTHUB_ACCESS_MODE: "bogus",
    });
    expect(
      missingRequiredForHeadless(cfg).some((m) => m.startsWith("AGENTHUB_ACCESS_MODE")),
    ).toBe(true);
  });
});
