import { SessionOptions } from "iron-session";

/** `v` is the account's token_version at sign-in. Changing a password bumps it, which ends other sessions. */
export type User = { id: number; username: string; isAdmin?: boolean; v?: number };

declare module "iron-session" {
  interface IronSessionData {
    user?: User;
  }
}

const isBuild = process.env.NEXT_PHASE === "phase-production-build";
const isDev = process.env.NODE_ENV !== "production";

// In production: SESSION_SECRET is mandatory. In dev/build: fall back to a
// known placeholder so the build pipeline doesn't need the variable set.
const sessionPassword = process.env.SESSION_SECRET ||
  (isBuild || isDev ? "build_time_placeholder_secret_at_least_32_chars" : "");

if (!isBuild && !isDev && (!sessionPassword || sessionPassword === "build_time_placeholder_secret_at_least_32_chars")) {
  throw new Error(
    "SESSION_SECRET environment variable must be set to a random string of at least 32 characters in production"
  );
}

if (!sessionPassword || sessionPassword.length < 32) {
  throw new Error(
    "SESSION_SECRET must be at least 32 characters"
  );
}

// SESSION_COOKIE_SECURE=true/false forces it. Unset: secure whenever the request came over HTTPS
// (see sessionOptionsFor), so plain-HTTP LAN sign-in still works.
const secureCookieEnv = process.env.SESSION_COOKIE_SECURE;
const secureCookie = secureCookieEnv == null ? false : secureCookieEnv === "true";

if (!isBuild && !isDev && secureCookieEnv === "false") {
  console.warn(
    "[session] WARNING: SESSION_COOKIE_SECURE=false. " +
    "Session cookies will be sent over HTTP. " +
    "Only use this on a trusted local network."
  );
}

export const sessionOptions: SessionOptions = {
  password: sessionPassword,
  cookieName: "comicorbit_session",
  cookieOptions: {
    secure: secureCookie,
    httpOnly: true,
    sameSite: "lax",
  },
};

/**
 * Session settings for one request. With SESSION_COOKIE_SECURE unset, the cookie is marked secure when the
 * request came over HTTPS (Cloudflare sets X-Forwarded-Proto), and not over plain HTTP on the LAN, so
 * signing in works both ways and the cookie never travels unencrypted from outside.
 */
export function sessionOptionsFor(forwardedProto: string | string[] | null | undefined): SessionOptions {
  if (process.env.SESSION_COOKIE_SECURE != null) return sessionOptions;
  const proto = (Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto ?? "").split(",")[0].trim();
  return { ...sessionOptions, cookieOptions: { ...sessionOptions.cookieOptions, secure: proto === "https" } };
}

