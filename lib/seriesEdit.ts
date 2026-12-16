// Editing a series after it's in the library: its cover, its type (which moves its folder between
// the manga and comics folders), and single chapters (number, title).
import fs from "fs";
import path from "path";
import db from "./db";
import { streamCbzImage, sniffImageExt } from "./cbz";
import { rootForType, libraryRoots } from "./libraryRoots";
import { sanitizeFsName } from "./url";

const customCoversDir = () => path.join(process.env.CONFIG_DIRECTORY || "/config", "covers");
export const COVER_EXTS = [".jpg", ".png", ".webp", ".gif"];

const isInside = (p: string, root: string) => {
  const rel = path.relative(path.resolve(root), path.resolve(p));
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
};

/** Saves an image as the series' own cover, keeping the original so it can be put back. */
export function saveCustomCover(seriesId: number, buf: Buffer, ext: string): string {
  const row = db.prepare("SELECT cover_path, original_cover_path FROM series WHERE id = ?").get(seriesId) as
    { cover_path: string; original_cover_path: string } | undefined;
  if (!row) throw new Error("Series not found");
  const dir = customCoversDir();
  fs.mkdirSync(dir, { recursive: true });
  for (const e of COVER_EXTS) fs.rmSync(path.join(dir, `${seriesId}${e}`), { force: true });
  const coverPath = path.join(dir, `${seriesId}${ext}`);
  fs.writeFileSync(coverPath, buf);
  // The original is whatever the cover was before the first custom one.
  const original = row.original_cover_path || (row.cover_path && !isInside(row.cover_path, dir) ? row.cover_path : "");
  db.prepare("UPDATE series SET cover_path = ?, original_cover_path = ?, updated_at = datetime('now') WHERE id = ?")
    .run(coverPath, original, seriesId);
  return coverPath;
}

/** Uses one page of one of the series' chapters as its cover. */
export async function coverFromPage(seriesId: number, chapterId: number, page: number): Promise<void> {
  const ch = db.prepare("SELECT file_path FROM chapters WHERE id = ? AND series_id = ?").get(chapterId, seriesId) as { file_path: string } | undefined;
  if (!ch) throw new Error("That chapter isn't in this series");
  const { buffer } = await streamCbzImage(ch.file_path, Math.max(0, Math.floor(page)));
  const ext = sniffImageExt(buffer);
  if (!COVER_EXTS.includes(ext)) throw new Error("That page isn't an image type a cover can be");
  saveCustomCover(seriesId, buffer, ext);
}

// ── Type change: the folder moves to the other library folder ──

export interface MoveState { status: "moving" | "done" | "error"; message?: string; done: number; total: number }
const moves = new Map<number, MoveState>();
export const moveState = (seriesId: number) => moves.get(seriesId) ?? null;

function freeFolder(root: string, title: string, seriesId: number): string {
  const base = path.join(root, sanitizeFsName(title));
  let dir = base;
  for (let i = 2; fs.existsSync(dir) || db.prepare("SELECT 1 FROM series WHERE series_folder = ? AND id != ?").get(dir, seriesId); i++) dir = `${base} (${i})`;
  return dir;
}

async function moveTree(from: string, to: string, onFile: () => void): Promise<void> {
  try {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    await fs.promises.rename(from, to);
    return;
  } catch (e) {
    // EXDEV: another disk or mount. EPERM/EBUSY: Windows won't rename a folder with a file open in it.
    if (!["EXDEV", "EPERM", "EBUSY"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
  }
  // Copy everything, then remove the old folder.
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, entry.name), b = path.join(to, entry.name);
    if (entry.isDirectory()) await moveTree(a, b, onFile);
    else { await fs.promises.copyFile(a, b); onFile(); }
  }
  fs.rmSync(from, { recursive: true, force: true });
}

/**
 * Changes a series between manga and comic. Its folder moves to the matching library folder
 * (in the background: a big series can take a while), and every path pointing into it follows.
 */
export function changeType(seriesId: number, type: "manga" | "comic"): { moving: boolean } {
  const s = db.prepare("SELECT title, type, series_folder FROM series WHERE id = ?").get(seriesId) as { title: string; type: string; series_folder: string } | undefined;
  if (!s) throw new Error("Series not found");
  if (s.type === type) return { moving: false };
  if (moves.get(seriesId)?.status === "moving") throw new Error("This series is still being moved");
  const from = s.series_folder;
  const root = rootForType(type);
  const keepFolder = !from || !fs.existsSync(from) || !libraryRoots().some((r) => isInside(from, r)) || path.resolve(path.dirname(from)) === path.resolve(root);
  if (keepFolder) {
    db.prepare("UPDATE series SET type = ?, updated_at = datetime('now') WHERE id = ?").run(type, seriesId);
    return { moving: false };
  }
  const to = freeFolder(root, s.title, seriesId);
  const total = (db.prepare("SELECT COUNT(*) n FROM chapters WHERE series_id = ?").get(seriesId) as { n: number }).n;
  const state: MoveState = { status: "moving", done: 0, total };
  moves.set(seriesId, state);
  void (async () => {
    try {
      await moveTree(from, to, () => { state.done++; });
      const swap = (p: string) => (p && isInside(p, from) ? path.join(to, path.relative(from, p)) : p);
      db.transaction(() => {
        const chs = db.prepare("SELECT id, file_path FROM chapters WHERE series_id = ?").all(seriesId) as { id: number; file_path: string }[];
        const upd = db.prepare("UPDATE chapters SET file_path = ? WHERE id = ?");
        for (const c of chs) upd.run(swap(c.file_path), c.id);
        const cur = db.prepare("SELECT cover_path, original_cover_path FROM series WHERE id = ?").get(seriesId) as { cover_path: string; original_cover_path: string };
        db.prepare("UPDATE series SET type = ?, series_folder = ?, cover_path = ?, original_cover_path = ?, updated_at = datetime('now') WHERE id = ?")
          .run(type, to, swap(cur.cover_path), swap(cur.original_cover_path), seriesId);
      })();
      state.status = "done";
    } catch (e) {
      state.status = "error";
      state.message = `Couldn't move the folder: ${(e as Error).message}. The series stayed where it was.`;
      console.warn(`[series] move of ${seriesId} failed:`, (e as Error).message);
    }
  })();
  return { moving: true };
}

// ── Chapters ──

/** Renumbers or retitles a chapter. Its file is renamed to match the new number when that's free. */
export function updateChapter(chapterId: number, changes: { number?: number; title?: string }): void {
  const ch = db.prepare(`
    SELECT c.id, c.series_id, c.number, c.file_path, s.title AS series_title, s.series_folder
    FROM chapters c JOIN series s ON s.id = c.series_id WHERE c.id = ?
  `).get(chapterId) as { id: number; series_id: number; number: number; file_path: string; series_title: string; series_folder: string } | undefined;
  if (!ch) throw new Error("Chapter not found");

  if (changes.title !== undefined) {
    db.prepare("UPDATE chapters SET title = ? WHERE id = ?").run(String(changes.title).replace(/[\x00-\x1f]/g, "").trim().slice(0, 255), chapterId);
  }
  if (changes.number === undefined || changes.number === ch.number) return;

  const n = Number(changes.number);
  if (!Number.isFinite(n) || n < 0 || n > 1e6) throw new Error("The number must be 0 or more");
  const clash = db.prepare("SELECT 1 FROM chapters WHERE series_id = ? AND number = ? AND id != ?").get(ch.series_id, n, chapterId);
  if (clash) throw new Error(`Chapter ${n} is already in this series`);

  let file = ch.file_path;
  const folder = path.dirname(file);
  if (ch.file_path && fs.existsSync(ch.file_path) && libraryRoots().some((r) => isInside(ch.file_path, r))) {
    const target = path.join(folder, `${sanitizeFsName(ch.series_title)} - ${n}${path.extname(file) || ".cbz"}`);
    if (!fs.existsSync(target)) {
      try { fs.renameSync(file, target); file = target; } catch { /* keep the old name */ }
    }
  }
  db.prepare("UPDATE chapters SET number = ?, file_path = ? WHERE id = ?").run(n, file, chapterId);
}
