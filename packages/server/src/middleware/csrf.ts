import { createMiddleware } from "hono/factory";
import { getCookie } from "hono/cookie";
import { isOriginAllowed } from "./origin.js";

/**
 * CSRF protection for `/api/*` state-changing requests:
 *  - skips GET/HEAD/OPTIONS and `Authorization: AgentToken` (bearer) requests;
 *  - requires a trusted Origin (or same-origin) — see isOriginAllowed;
 *  - exempts `/api/auth/login` + `/api/auth/logout` from the token check so a
 *    stale/expired `session_token` cookie can never block (re)authentication
 *    (the Origin check still guards them; login re-issues fresh cookies);
 *  - for every other cookie-authenticated request, double-submit: the
 *    `X-CSRF-Token` header must match the `csrf_token` cookie.
 */
export const csrfProtection = createMiddleware(async (c, next) => {
  const method = c.req.method;
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return next();
  if (c.req.header("Authorization")?.startsWith("AgentToken ")) return next();

  if (!isOriginAllowed(c.req.header("Origin"), c.req.header("Host"))) {
    return c.json({ error: "Invalid origin" }, 403);
  }

  if (c.req.path === "/api/auth/login" || c.req.path === "/api/auth/logout") {
    return next();
  }

  if (getCookie(c, "session_token")) {
    const header = c.req.header("X-CSRF-Token");
    const cookie = getCookie(c, "csrf_token");
    if (!cookie || !header || header !== cookie) {
      return c.json({ error: "CSRF token missing or invalid" }, 403);
    }
  }

  return next();
});
