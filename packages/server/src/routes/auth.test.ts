import { describe, it, expect, beforeEach, beforeAll, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { hashSync } from "bcryptjs";
import { Hono } from "hono";
import { cookieSecureFromPublicUrl } from "./auth-cookie.js";
import { authRoutes } from "./auth.js";
import { db, schema, initDb } from "../db/index.js";
import { authMiddleware, requirePasswordChanged } from "../middleware/auth.js";

describe("cookieSecureFromPublicUrl", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns false when NODE_ENV is not production", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("AGENTHUB_PUBLIC_URL", "https://agenthub.example.com");
    expect(cookieSecureFromPublicUrl()).toBe(false);
  });

  it("returns false when PUBLIC_URL is http (lan mode)", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AGENTHUB_PUBLIC_URL", "http://agenthub.local");
    expect(cookieSecureFromPublicUrl()).toBe(false);
  });

  it("returns true when prod + https PUBLIC_URL", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AGENTHUB_PUBLIC_URL", "https://agenthub.example.com");
    expect(cookieSecureFromPublicUrl()).toBe(true);
  });

  it("returns false when PUBLIC_URL is missing (defensive)", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AGENTHUB_PUBLIC_URL", "");
    expect(cookieSecureFromPublicUrl()).toBe(false);
  });
});

const ADMIN_PW = "AHub123*&";

describe("force password change on first login", () => {
  beforeAll(() => {
    vi.stubEnv("AGENTHUB_ADMIN_PASSWORD", ADMIN_PW);
    initDb(); // seeds the admin flagged to change its password
  });

  it("seeds the admin with mustChangePassword set", () => {
    const admin = db
      .select()
      .from(schema.users)
      .where(eq(schema.users.username, "admin"))
      .get();
    expect(admin?.mustChangePassword).toBe(true);
  });

  /**
   * Build a minimal composed app that mirrors the index.ts middleware chain:
   *  - /api/auth mounts before the global auth gate (public login/logout)
   *  - authMiddleware guards /api/*
   *  - requirePasswordChanged gates /api/* after auth
   *  - /api/protected is a trivial echo route representing any protected endpoint
   */
  function makeComposedApp() {
    const composed = new Hono();
    composed.route("/api/auth", authRoutes());
    composed.use("/api/*", async (c, next) => {
      return (authMiddleware as unknown as (c: unknown, next: () => Promise<void>) => Promise<Response | void>)(c, next);
    });
    composed.use("/api/*", async (c, next) => {
      return (requirePasswordChanged as unknown as (c: unknown, next: () => Promise<void>) => Promise<Response | void>)(c, next);
    });
    composed.get("/api/protected", (c) => c.json({ ok: true }));
    return composed;
  }

  it("blocks protected API calls until password is changed, allows auth endpoints", async () => {
    const composed = makeComposedApp();

    const login = await composed.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password: ADMIN_PW }),
    });
    expect(login.status).toBe(200);
    expect((await login.json() as { mustChangePassword: boolean }).mustChangePassword).toBe(true);
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    const protectedRes = await composed.request("/api/protected", { headers: { cookie } });
    expect(protectedRes.status).toBe(403);
    expect((await protectedRes.json() as { error: string }).error).toMatch(/password change required/i);

    const me = await composed.request("/api/auth/me", { headers: { cookie } });
    expect(me.status).toBe(200);

    const change = await composed.request("/api/auth/change-password", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ currentPassword: ADMIN_PW, newPassword: "newpw-123456" }),
    });
    expect(change.status).toBe(200);

    const protectedRes2 = await composed.request("/api/protected", { headers: { cookie } });
    expect(protectedRes2.status).toBe(200);

    // Restore admin state so subsequent tests in this describe block can still
    // log in with the original ADMIN_PW.
    db.update(schema.users)
      .set({ passwordHash: hashSync(ADMIN_PW, 12), mustChangePassword: true })
      .where(eq(schema.users.username, "admin"))
      .run();
  });

  it("login surfaces the flag; change-password clears it", async () => {
    const app = authRoutes();

    const login = await app.request("/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: ADMIN_PW }),
    });
    expect(login.status).toBe(200);
    const loginBody = (await login.json()) as { mustChangePassword: boolean };
    expect(loginBody.mustChangePassword).toBe(true);
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    const changed = await app.request("/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie },
      body: JSON.stringify({ currentPassword: ADMIN_PW, newPassword: "a-strong-new-password" }),
    });
    expect(changed.status).toBe(200);

    const login2 = await app.request("/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "a-strong-new-password" }),
    });
    const login2Body = (await login2.json()) as { mustChangePassword: boolean };
    expect(login2Body.mustChangePassword).toBe(false);
  });
});
