import { describe, it, expect, beforeEach, beforeAll, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { hashSync } from "bcryptjs";
import { Hono } from "hono";
import { cookieSecureFromPublicUrl } from "./auth-cookie.js";
import { authRoutes } from "./auth.js";
import { db, schema, initDb } from "../db/index.js";
import { authMiddleware, requirePasswordChanged } from "../middleware/auth.js";
import { csrfProtection } from "../middleware/csrf.js";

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
   * Build a minimal composed app that faithfully mirrors the index.ts middleware chain:
   *  - CSRF protection guards /api/* (registered first, matching index.ts order)
   *  - /api/auth mounts before the global auth gate (public login/logout)
   *  - authMiddleware guards /api/*
   *  - requirePasswordChanged gates /api/* after auth
   *  - /api/protected is a trivial echo route representing any protected endpoint
   */
  function makeComposedApp() {
    const composed = new Hono();
    composed.use("/api/*", csrfProtection);
    composed.route("/api/auth", authRoutes());
    composed.use("/api/*", async (c, next) => {
      return (authMiddleware as unknown as (c: unknown, next: () => Promise<void>) => Promise<Response | void>)(c, next);
    });
    composed.use("/api/*", async (c, next) => {
      return (requirePasswordChanged as unknown as (c: unknown, next: () => Promise<void>) => Promise<Response | void>)(c, next);
    });
    composed.get("/api/protected", (c) => c.json({ ok: true }));
    composed.post("/api/protected", (c) => c.json({ ok: true }));
    return composed;
  }

  it("blocks protected API calls until password is changed, allows auth endpoints", async () => {
    const composed = makeComposedApp();

    const login = await composed.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000" },
      body: JSON.stringify({ username: "admin", password: ADMIN_PW }),
    });
    expect(login.status).toBe(200);
    expect((await login.json() as { mustChangePassword: boolean }).mustChangePassword).toBe(true);
    const setCookiesBlocked = login.headers.getSetCookie?.() ?? [login.headers.get("set-cookie") ?? ""];
    const joinedBlocked = setCookiesBlocked.join("; ");
    const sessionBlocked = /session_token=([^;]+)/.exec(joinedBlocked)?.[1] ?? "";
    const csrfBlocked = /csrf_token=([^;]+)/.exec(joinedBlocked)?.[1] ?? "";
    const cookie = `session_token=${sessionBlocked}; csrf_token=${csrfBlocked}`;

    const protectedRes = await composed.request("/api/protected", { headers: { cookie } });
    expect(protectedRes.status).toBe(403);
    expect((await protectedRes.json() as { error: string }).error).toMatch(/password change required/i);

    const me = await composed.request("/api/auth/me", { headers: { cookie } });
    expect(me.status).toBe(200);

    const change = await composed.request("/api/auth/change-password", {
      method: "POST",
      headers: { cookie, "content-type": "application/json", "x-csrf-token": csrfBlocked, origin: "http://localhost:3000" },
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

  it("requires a CSRF token on cookie-authed mutations; login itself is exempt", async () => {
    const app = makeComposedApp();

    // Login is a POST with NO session cookie yet → must succeed without X-CSRF-Token
    const login = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000" },
      body: JSON.stringify({ username: "admin", password: ADMIN_PW }),
    });
    expect(login.status).toBe(200);
    const setCookies = login.headers.getSetCookie?.() ?? [login.headers.get("set-cookie") ?? ""];
    const joined = setCookies.join("; ");
    expect(joined).toMatch(/session_token=/);
    expect(joined).toMatch(/csrf_token=/);
    const session = /session_token=([^;]+)/.exec(joined)?.[1] ?? "";
    const csrf = /csrf_token=([^;]+)/.exec(joined)?.[1] ?? "";
    const cookie = `session_token=${session}; csrf_token=${csrf}`;

    // Mutating request WITHOUT the CSRF header → 403 with CSRF error message
    const noTok = await app.request("/api/protected", {
      method: "POST",
      headers: { cookie, origin: "http://localhost:3000" },
    });
    expect(noTok.status).toBe(403);
    expect((await noTok.json() as { error: string }).error).toMatch(/csrf/i);

    // Change password with CSRF token so requirePasswordChanged won't block further POSTs
    const changed = await app.request("/api/auth/change-password", {
      method: "POST",
      headers: { cookie, "content-type": "application/json", "x-csrf-token": csrf, origin: "http://localhost:3000" },
      body: JSON.stringify({ currentPassword: ADMIN_PW, newPassword: "csrf-test-pw-123" }),
    });
    expect(changed.status).toBe(200);

    // WITH matching header → passes the CSRF gate (not a 403 for CSRF)
    const withTok = await app.request("/api/protected", {
      method: "POST",
      headers: { cookie, "x-csrf-token": csrf, origin: "http://localhost:3000" },
    });
    expect(withTok.status).not.toBe(403);

    // GET needs no token
    const get = await app.request("/api/protected", { headers: { cookie } });
    expect(get.status).not.toBe(403);

    // Restore admin state so subsequent tests can still log in with ADMIN_PW
    db.update(schema.users)
      .set({ passwordHash: hashSync(ADMIN_PW, 12), mustChangePassword: true })
      .where(eq(schema.users.username, "admin"))
      .run();
  });

  it("login succeeds despite a stale session_token cookie (no CSRF header)", async () => {
    const app = makeComposedApp();
    const res = await app.request("/api/auth/login", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
        cookie: "session_token=stale-leftover-cookie",
      },
      body: JSON.stringify({ username: "admin", password: ADMIN_PW }),
    });
    // Before the fix this 403'd with a CSRF error; login must be exempt.
    expect(res.status).not.toBe(403);
    expect(res.status).toBe(200);
    // and it re-issues a fresh session cookie
    expect(res.headers.get("set-cookie") ?? "").toMatch(/session_token=/);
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
