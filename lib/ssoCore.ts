// "Sign in with Amethyst": Amethyst vouches for who you are with a short-lived signed pass, and the other app
// checks it with the secret both were given. The same file is in every app. Nothing here touches the network.
//
// The pass says: this username, for this app at this address, for this one sign-in attempt (nonce), for two minutes.
// The receiving app also checks the nonce against a cookie it set when you clicked the button, so nobody can
// slip someone else a pass.
import crypto from "crypto";

export type SsoPass = {
  v: 1; sub: string; app: string; aud: string; nonce: string; iat: number; exp: number;
  /** Who this is in Amethyst ("<Amethyst's id>:<user id>"), so the account stays matched if either side is renamed. */
  ext?: string;
  /** Amethyst lets this app make the account if there isn't one. */
  create?: boolean;
  /** An admin picked `sub` as this person's username here: the link moves to that account if it's free. */
  exact?: boolean;
  /** The role Amethyst wants here, and when it was set there (ms). The newer of this and a change made in the app wins. */
  role?: string;
  roleAt?: number;
  /** Amethyst's own address when it signed this. Apps keep it, so they follow Amethyst when it moves. */
  iss?: string;
};

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const mac = (secret: string, data: string) => crypto.createHmac("sha256", secret).update(data).digest();

export const SSO_TTL_S = 120;

/** A random secret to paste into each app. */
export const newSecret = () => crypto.randomBytes(32).toString("base64url");

export function isGoodSecret(s: unknown): s is string {
  return typeof s === "string" && s.trim().length >= 32 && s.trim().length <= 200;
}

export function signPass(secret: string, p: Omit<SsoPass, "v" | "iat" | "exp">, now = Date.now()): string {
  const iat = Math.floor(now / 1000);
  const body = b64(JSON.stringify({ v: 1, ...p, iat, exp: iat + SSO_TTL_S } satisfies SsoPass));
  return `${body}.${b64(mac(secret, body))}`;
}

/** The pass, if it's genuine, unexpired and meant for `aud` and `nonce`. Throws a readable message otherwise. */
export function verifyPass(secret: string, token: unknown, want: { aud: string; nonce: string; app: string }, now = Date.now()): SsoPass {
  if (typeof token !== "string" || token.length > 4000) throw new Error("The sign-in pass is missing.");
  const [body, sig] = token.split(".");
  if (!body || !sig) throw new Error("The sign-in pass is damaged.");
  const expected = mac(secret, body);
  const got = Buffer.from(sig, "base64url");
  if (got.length !== expected.length || !crypto.timingSafeEqual(got, expected)) {
    throw new Error("The sign-in pass didn't check out. Make sure this app and Amethyst have the same shared secret.");
  }
  let p: SsoPass;
  try { p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")); } catch { throw new Error("The sign-in pass is damaged."); }
  const t = Math.floor(now / 1000);
  if (p.v !== 1 || typeof p.sub !== "string" || !p.sub) throw new Error("The sign-in pass is damaged.");
  if (p.exp < t || p.iat > t + 60) throw new Error("The sign-in pass expired. Try again.");
  if (p.app !== want.app) throw new Error("That sign-in pass was for a different app.");
  if (p.aud !== want.aud) throw new Error("That sign-in pass was for a different address.");
  if (!want.nonce || p.nonce !== want.nonce) throw new Error("That sign-in didn't start here. Try again.");
  // The newer, optional parts: anything odd is dropped rather than trusted.
  if (typeof p.ext !== "string" || !/^[\w-]{1,64}:\d{1,12}$/.test(p.ext)) delete p.ext;
  if (p.create !== true) delete p.create;
  if (p.exact !== true) delete p.exact;
  if (typeof p.role !== "string" || !/^[a-z]{1,20}$/.test(p.role)) delete p.role;
  if (typeof p.roleAt !== "number" || !Number.isFinite(p.roleAt) || p.roleAt < 0) p.roleAt = 0;
  if (typeof p.iss !== "string" || amethystOrigin(p.iss) !== p.iss) delete p.iss;
  return p;
}

/**
 * Amethyst's address, signed with the shared secret and dated, for the Hub's links into the apps (?via=…&vsig=…).
 * An app trusts an address with a good signature without anyone typing it in, so when Amethyst moves to a new
 * domain the apps follow it from the next Hub click or sign-in: nobody has to change each app.
 */
export function signVia(secret: string, origin: string, now = Date.now()): string {
  const t = Math.floor(now / 1000);
  return `${t}.${b64(mac(secret, `via:${origin}:${t}`))}`;
}

/** The address in a Hub link if its signature checks out with this app's secret and it's under a week old; else null. */
export function checkedVia(secret: string, via: unknown, vsig: unknown, now = Date.now()): string | null {
  const origin = amethystOrigin(via);
  if (!origin || origin !== via || typeof vsig !== "string" || vsig.length > 200) return null;
  const [ts, sig] = vsig.split(".");
  const t = Number(ts);
  if (!sig || !Number.isInteger(t) || Math.abs(now / 1000 - t) > 7 * 86400) return null;
  const want = mac(secret, `via:${origin}:${t}`);
  const got = Buffer.from(sig, "base64url");
  return got.length === want.length && crypto.timingSafeEqual(got, want) ? origin : null;
}

/** The address the browser used to reach this app, like http://192.168.1.5:7100. Tunnels and proxies are taken into account. */
export function originFrom(get: (name: string) => string | string[] | null | undefined, encrypted = false): string {
  const first = (v: string | string[] | null | undefined) => (Array.isArray(v) ? v[0] : v)?.split(",")[0].trim() || "";
  const proto = first(get("x-forwarded-proto")) || (encrypted ? "https" : "http");
  const host = first(get("x-forwarded-host")) || first(get("host"));
  return `${proto === "https" ? "https" : "http"}://${host}`;
}

/**
 * Amethyst's address as typed into the admin page or AMETHYST_URL: "example.com", "https://example.com/",
 * "http://192.168.1.5:3000/dashboard" all work. No scheme means https. Returns just the origin, or null.
 */
export function amethystOrigin(input: unknown): string | null {
  let s = typeof input === "string" ? input.trim() : "";
  if (!s || s.length > 500) return null;
  if (s.startsWith("//")) s = `https:${s}`;
  else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (!u.hostname || u.username || u.password) return null;
    return u.origin;
  } catch { return null; }
}

/** An account in the app, as the Amethyst sign-in sees it. `roleAt` is when its role last changed (ms, 0 = never). */
export type SsoAccount = { id: number; username: string; role: string; ext: string | null; roleAt: number; selfMade?: boolean };

/** How an app looks up, makes and changes its accounts for an Amethyst sign-in. */
export interface SsoAccounts {
  app: string;
  /** The roles this app has, e.g. ["user", "admin"]. */
  roles: readonly string[];
  byExt(ext: string): SsoAccount | undefined;
  byName(name: string): SsoAccount | undefined;
  /** Makes an account nobody can sign in to with a password (an admin can set one later). Throws a readable message if the name won't do. */
  create(name: string, role: string, roleAt: number, byAdmin?: boolean): SsoAccount;
  /** Links an account to an Amethyst user, or unlinks it (null). */
  link(id: number, ext: string | null): void;
  setRole(id: number, role: string, roleAt: number): void;
  /** Whether an admin other than `id` exists, so demoting `id` still leaves one. */
  otherAdmin(id: number): boolean;
}

/**
 * The account a checked pass signs in to:
 * 1. the one already linked to this Amethyst user (moved to the account an admin named in Amethyst, if that one is free);
 * 2. else the one with the same name, which gets linked (unless it's linked to someone else);
 * 3. else a new one, if Amethyst allows it.
 * Then Amethyst's role is applied if it was set after the last change made in the app itself.
 * Throws a readable message when there's no account to use.
 */
export function accountForPass(p: SsoPass, a: SsoAccounts): SsoAccount {
  let acct = p.ext ? a.byExt(p.ext) : undefined;
  if (acct && p.ext && p.exact && acct.username.toLowerCase() !== p.sub.toLowerCase()) {
    const named = a.byName(p.sub);
    if (named && !named.ext) {
      a.link(acct.id, null);
      a.link(named.id, p.ext);
      acct = { ...named, ext: p.ext };
    }
  }
  if (!acct) {
    acct = a.byName(p.sub);
    if (acct && acct.ext && p.ext && acct.ext !== p.ext) {
      throw new Error(`The ${a.app} account "${acct.username}" belongs to a different Amethyst user. An admin can set which ${a.app} account to use in Amethyst under Users → Apps.`);
    }
    // Anyone can pick any name on an open sign-up page, so a matching name alone isn't enough there.
    if (acct?.selfMade && !acct.ext && !p.exact) {
      throw new Error(`Someone signed up to ${a.app} as "${acct.username}" themselves. If that's you, an admin can link it in Amethyst under Users.`);
    }
    if (!acct) {
      if (!p.create) throw new Error(`There's no ${a.app} account named "${p.sub}". An admin can make one, or let Amethyst make it (Amethyst → Users → Apps).`);
      const role = p.role && a.roles.includes(p.role) ? p.role : "user";
      acct = a.create(p.sub, role, p.role === role ? p.roleAt ?? 0 : 0);
    }
    if (p.ext && acct.ext !== p.ext) {
      a.link(acct.id, p.ext);
      acct = { ...acct, ext: p.ext };
    }
  }
  const roleAt = p.roleAt ?? 0;
  if (p.role && a.roles.includes(p.role) && roleAt > acct.roleAt && p.role !== acct.role) {
    // Never leave the app without an admin.
    if (acct.role !== "admin" || a.otherAdmin(acct.id)) {
      a.setRole(acct.id, p.role, roleAt);
      acct = { ...acct, role: p.role, roleAt };
    }
  }
  return acct;
}

/** A password hash nobody can sign in with: for accounts Amethyst makes. */
export const noPassword = () => `!sso-${crypto.randomBytes(18).toString("base64url")}`;
