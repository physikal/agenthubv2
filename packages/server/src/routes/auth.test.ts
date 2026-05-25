import { describe, it, expect, beforeEach, beforeAll, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { cookieSecureFromPublicUrl } from "./auth-cookie.js";
import { authRoutes } from "./auth.js";
import { db, schema, initDb } from "../db/index.js";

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
