// Amethyst manages this app's accounts through one signed address, POST /api/amethyst: it lists them, and makes,
// changes, signs out and deletes them. The same file is in every app; lib/amethystAccounts.ts says how this one
// stores its accounts. Nothing here touches the network.
//
// Each request is signed with the secret "Sign in with Amethyst" already uses. The signature covers the app's name,
// the time and the exact body, is good for a minute, and works once.
import crypto from "crypto";
import type { SsoAccount, SsoAccounts } from "./ssoCore";

export type ManagedAccount = SsoAccount & {
  /** The name shown in the app, where that's separate from the username. */
  name?: string;
  disabled?: boolean;
  /** False for an account Amethyst made that has no password yet. */
  hasPassword: boolean;
  /** Made by the person themselves on an open sign-up page, so its name proves nothing about who they are. */
  selfMade?: boolean;
};

export interface ManagedAccounts extends SsoAccounts {
  list(): ManagedAccount[];
  rename(id: number, username: string): void;
  /** `hash` is already hashed. Also signs the account out everywhere. */
  setPasswordHash(id: number, hash: string): void;
  passwordHash(id: number): string;
  signOut(id: number): void;
  remove(id: number): void;
  /** Runs `fn` so that a failure part way undoes all of it. */
  all<T>(fn: () => T): T;
  /** What a password hash looks like here. bcrypt unless the app says otherwise. */
  hashShape?: RegExp;
}

export class AccountsError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

const FRESH_MS = 60_000;
export const MAX_ACCOUNTS_BODY = 64_000;
export const BCRYPT = /^\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}$/;
const EXT = /^[\w-]{1,64}:\d{1,12}$/;

const mac = (secret: string, app: string, t: number, raw: string) =>
  crypto.createHmac("sha256", secret).update(`accounts:${app}:${t}:`).update(raw).digest("base64url");

/** The X-Amethyst header for a request with this exact body. The body needs something unique in it (`rid`). */
export const signAccounts = (secret: string, app: string, raw: string, now = Date.now()) => `${now}.${mac(secret, app, now, raw)}`;

// Signatures already used, so a request someone listened in on can't be sent again.
const used = new Map<string, number>();

/** The body, if Amethyst really sent it, just now, to this app. Throws otherwise. */
export function checkAccounts(secret: string | null | undefined, app: string, header: unknown, raw: string, now = Date.now()): Record<string, unknown> {
  if (!secret) throw new AccountsError(403, "Sign in with Amethyst is off here.");
  const [ts, sig = ""] = (typeof header === "string" ? header : "").split(".");
  const t = Number(ts);
  const want = Buffer.from(mac(secret, app, t, raw)), got = Buffer.from(sig);
  if (!ts || !Number.isInteger(t) || got.length !== want.length || !crypto.timingSafeEqual(got, want)) throw new AccountsError(403, "This app and Amethyst have different shared secrets.");
  if (Math.abs(now - t) > FRESH_MS) throw new AccountsError(403, "That request is too old. Check that both clocks are right.");
  for (const [k, at] of used) if (now - at > 2 * FRESH_MS) used.delete(k);
  if (used.has(sig)) throw new AccountsError(403, "That request was already used.");
  used.set(sig, now);
  let body: unknown;
  try { body = JSON.parse(raw); } catch { throw new AccountsError(400, "Invalid JSON"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new AccountsError(400, "Invalid JSON");
  return body as Record<string, unknown>;
}

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Does what a checked request asks. Throws a readable message when it can't, having changed nothing. */
export function runAccounts(b: Record<string, unknown>, a: ManagedAccounts): Record<string, unknown> {
  const roleOf = () => {
    if (b.role === undefined) return undefined;
    if (typeof b.role !== "string" || !a.roles.includes(b.role)) throw new AccountsError(400, `${a.app} has no role "${String(b.role)}".`);
    return b.role;
  };
  const extOf = () => {
    if (typeof b.ext !== "string" || !EXT.test(b.ext)) throw new AccountsError(400, "Invalid Amethyst user");
    return b.ext;
  };
  const hashOf = () => {
    if (b.hash === undefined) return undefined;
    if (typeof b.hash !== "string" || !(a.hashShape ?? BCRYPT).test(b.hash)) throw new AccountsError(400, "Invalid password hash");
    return b.hash;
  };
  const roleAt = typeof b.roleAt === "number" && Number.isFinite(b.roleAt) && b.roleAt >= 0 ? b.roleAt : Date.now();

  /** By `ext` (whoever is linked to that Amethyst user), or by `id` with the username it's expected to have. */
  const target = (): ManagedAccount => {
    const list = a.list();
    const u = b.id !== undefined ? list.find(x => x.id === b.id && same(x.username, text(b.was))) : list.find(x => x.ext === extOf());
    if (!u) throw new AccountsError(404, `That account isn't in ${a.app} any more.`);
    return u;
  };
  const keepAnAdmin = (u: ManagedAccount) => {
    if (u.role === "admin" && !a.otherAdmin(u.id)) throw new AccountsError(400, `${u.username} is ${a.app}'s only admin, so it was left alone there. Make someone else an admin first.`);
  };
  const shown = (id: number) => ({ account: a.list().find(x => x.id === id) });

  const run = (): Record<string, unknown> => {
    switch (b.action) {
      case "list": return { app: a.app, roles: a.roles, accounts: a.list() };

      // `ext`: whose it is. If they have one already, that's the answer.
      case "create": {
        const ext = extOf(), role = roleOf() ?? "user", hash = hashOf(), username = text(b.username);
        if (!username) throw new AccountsError(400, "Missing username");
        const mine = a.byExt(ext);
        if (mine) return shown(mine.id);
        if (a.byName(username)) throw new AccountsError(409, `${a.app} already has an account named "${username}". Link it instead, or pick another username there.`);
        const made = a.create(username, role, roleAt, true);
        a.link(made.id, ext);
        if (hash) a.setPasswordHash(made.id, hash);
        return shown(made.id);
      }

      case "update": {
        const u = target(), role = roleOf(), hash = hashOf();
        if (b.link !== undefined) {
          if (b.link !== null && (typeof b.link !== "string" || !EXT.test(b.link))) throw new AccountsError(400, "Invalid Amethyst user");
          // `relink`: Amethyst checked that whoever it was linked to is gone.
          if (b.link && u.ext && u.ext !== b.link && b.relink !== true) throw new AccountsError(409, `"${u.username}" is linked to someone else in Amethyst.`);
          if (b.link !== u.ext) a.link(u.id, b.link as string | null);
        }
        const username = text(b.username);
        // `ifName`: only rename it if it still had the old name, so a different name picked for this app stays.
        if (username && username !== u.username && (b.ifName === undefined || same(u.username, text(b.ifName)))) {
          const taken = a.byName(username);
          if (taken && taken.id !== u.id) throw new AccountsError(409, `${a.app} already has an account named "${username}".`);
          a.rename(u.id, username);
        }
        if (role !== undefined && role !== u.role) {
          keepAnAdmin(u);
          a.setRole(u.id, role, roleAt);
        }
        if (hash) a.setPasswordHash(u.id, hash);
        else if (b.signOut === true) a.signOut(u.id);
        return shown(u.id);
      }

      // For giving someone an Amethyst account with the password they already use here.
      case "hash": {
        const h = a.passwordHash(target().id);
        return { hash: BCRYPT.test(h) ? h : null };
      }

      case "delete": {
        const u = target();
        keepAnAdmin(u);
        a.remove(u.id);
        return { deleted: u.username };
      }
      default: throw new AccountsError(400, "Unknown action");
    }
  };
  if (b.action === "list" || b.action === "hash") return run();
  return a.all(run);
}

/** The whole request: status and JSON to answer with. */
export function answerAccounts(secret: string | null | undefined, app: string, header: unknown, raw: string, a: ManagedAccounts): { status: number; json: Record<string, unknown> } {
  try {
    return { status: 200, json: runAccounts(checkAccounts(secret, app, header, raw), a) };
  } catch (e) {
    if (e instanceof AccountsError) return { status: e.status, json: { message: e.message, amethyst: true } };
    // The stores throw plain errors with a message meant for people ("That username is taken").
    const status = (e as { status?: unknown }).status;
    const db = /^SQLITE_/.test(String((e as { code?: unknown }).code ?? ""));
    if (db) console.error("[amethyst accounts]", e);
    return { status: typeof status === "number" ? status : 400, json: { message: db ? "The database refused that change." : (e as Error).message, amethyst: true } };
  }
}
