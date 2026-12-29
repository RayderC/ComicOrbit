// How Amethyst's Users page reaches ComicOrbit's accounts (see accountsCore.ts).
import type { ManagedAccounts } from "./accountsCore";
import db from "./db";
import { signOutEverywhere } from "./signIns";
import { accounts } from "./sso";

type Row = { id: number; username: string; is_admin: number; amethyst_id: string | null; role_at: number; nopw: number };

export const managed: ManagedAccounts = {
  ...accounts,
  list: () => (db.prepare("SELECT id, username, is_admin, amethyst_id, role_at, (password = '' AND legacy_password = '') OR password LIKE '!sso-%' AS nopw FROM users ORDER BY id").all() as Row[])
    .map(r => ({ id: r.id, username: r.username, role: r.is_admin ? "admin" : "user", ext: r.amethyst_id, roleAt: r.role_at, hasPassword: !r.nopw })),
  rename(id, username) {
    const name = username.trim().toLowerCase();
    if (!/^[a-z0-9_.-]{2,50}$/.test(name)) throw new Error("Usernames are 2–50 letters, numbers, _ . or -");
    db.prepare("UPDATE users SET username = ? WHERE id = ?").run(name, id);
  },
  setPasswordHash: (id, hash) => { db.prepare("UPDATE users SET password = ?, legacy_password = '', token_version = token_version + 1 WHERE id = ?").run(hash, id); },
  passwordHash: id => (db.prepare("SELECT password FROM users WHERE id = ?").get(id) as { password: string }).password,
  signOut: id => { signOutEverywhere(id); },
  remove: id => { db.prepare("DELETE FROM users WHERE id = ?").run(id); },
  all: fn => db.transaction(fn)(),
};
