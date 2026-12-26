// Files converted chapters into a series: names them, moves them into the series folder, adds the
// chapter rows, sets a cover if there isn't one, and tells people who favorited the series.
// Used by uploads and by downloads that arrive as whole files (GetComics, Anna's Archive).
import fs from "fs";
import path from "path";
import crypto from "crypto";
import db from "./db";
import { convertInputs, ConvertError, type InputFile } from "./mediaConvert";
import { assignNumbers } from "./chapterNumber";
import { streamCbzImage, sniffImageExt } from "./cbz";
import { sanitizeFsName } from "./url";
import { safeFetch } from "./safeUrl";
import { sourceFetch, BROWSER_UA } from "./sourceFetch";
import { enqueueChapterNotification } from "./notificationOutbox";
import { createStage } from "./uploadStage";
import { mangaRoot, rootForType, libraryRoots } from "./libraryRoots";

/** The manga folder; upload staging and scratch space live here. */
export function libraryRoot(): string {
  return mangaRoot();
}

/** Scratch space for unpacking, on the library's disk so finished files are moved, not copied. */
export function workRoot(): string {
  return path.join(libraryRoot(), ".comicorbit-work");
}

let stageSingleton: ReturnType<typeof createStage> | null = null;
let stageDirFor = "";
export function uploadStage() {
  const dir = path.join(libraryRoot(), ".comicorbit-uploads");
  if (!stageSingleton || stageDirFor !== dir) {
    stageSingleton = createStage(dir);
    stageDirFor = dir;
  }
  return stageSingleton;
}

interface SeriesInfo { id: number; title: string; type: string; series_folder: string; cover_path: string; one_shot: number; }

function getSeries(id: number): SeriesInfo | null {
  return (db.prepare("SELECT id, title, type, series_folder, cover_path, one_shot FROM series WHERE id = ?").get(id) as SeriesInfo | undefined) ?? null;
}

/** The series' folder, made if it isn't there yet. */
export function ensureSeriesFolder(s: { id: number; title: string; type?: string; series_folder: string }): string {
  if (s.series_folder && fs.existsSync(s.series_folder)) return s.series_folder;
  const dir = s.series_folder || path.join(rootForType(s.type), sanitizeFsName(s.title));
  fs.mkdirSync(dir, { recursive: true });
  if (dir !== s.series_folder) db.prepare("UPDATE series SET series_folder = ? WHERE id = ?").run(dir, s.id);
  return dir;
}

/** A folder for a new series that no other series is using, "Title", then "Title (2)"... */
export function freeSeriesFolder(title: string, type: string = "manga"): string {
  const base = path.join(rootForType(type), sanitizeFsName(title));
  const taken = (d: string) => fs.existsSync(d) || !!db.prepare("SELECT 1 FROM series WHERE series_folder = ?").get(d);
  if (!taken(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const d = `${base} (${i})`;
    if (!taken(d)) return d;
  }
  throw new Error("Couldn't find a free folder name");
}

/** error: refuse; replace: overwrite; skip: keep what we have; renumber: add it under the next free number. */
export type OnExisting = "error" | "replace" | "skip" | "renumber";

export interface ImportOptions {
  /** The number for a single chapter. With several (a pack), numbers come from the inner file names. */
  number?: number | null;
  title?: string;
  onExisting?: OnExisting;
  /** Delete the inputs when done (staged uploads, downloaded temp files). */
  consumeInputs?: boolean;
}

export interface ImportResult {
  added: { chapterId: number; number: number; pages: number; from: string }[];
  skipped: { number: number; from: string; reason: string }[];
}

export async function importIntoSeries(seriesId: number, inputs: InputFile[], opts: ImportOptions = {}): Promise<ImportResult> {
  const s = getSeries(seriesId);
  if (!s) throw new ConvertError("That series no longer exists");
  const folder = ensureSeriesFolder(s);
  const work = path.join(workRoot(), crypto.randomUUID());
  const onExisting = opts.onExisting ?? "error";
  try {
    const converted = await convertInputs(inputs, work, s.title);
    const existingRows = db.prepare("SELECT id, number, file_path FROM chapters WHERE series_id = ?").all(seriesId) as { id: number; number: number; file_path: string }[];
    const existing = new Map(existingRows.map((r) => [r.number, r]));

    // One chapter: the number asked for wins. A pack: each issue's own number, gaps filled in.
    let numbers: number[];
    if (converted.length === 1 && opts.number != null && Number.isFinite(opts.number) && !(onExisting === "renumber" && existing.has(opts.number))) {
      numbers = [opts.number];
    } else if (onExisting === "skip") {
      // Downloads: each issue keeps its own number, and one we already have is skipped below, not renumbered.
      const hints = converted.map((c, i) => c.numberHint ?? (opts.number != null ? opts.number + i : null));
      numbers = assignNumbers(hints, []);
    } else {
      numbers = assignNumbers(converted.map((c) => c.numberHint), onExisting === "replace" ? [] : [...existing.keys()]);
    }

    if (onExisting === "error") {
      const clash = numbers.find((n) => existing.has(n));
      if (clash != null) throw new ConvertError(`Chapter ${clash} is already in this series. Pick another number, or replace it.`);
    }

    const result: ImportResult = { added: [], skipped: [] };
    const insert = db.prepare(`
      INSERT INTO chapters (series_id, number, title, file_path, page_count, downloaded_at)
      VALUES (?, ?, ?, ?, ?, datetime('now'))
    `);
    const safeTitle = sanitizeFsName(s.title);
    for (let i = 0; i < converted.length; i++) {
      const c = converted[i];
      const num = numbers[i];
      const old = existing.get(num);
      if (old && onExisting === "skip") {
        result.skipped.push({ number: num, from: c.sourceName, reason: "already have it" });
        continue;
      }
      const label = String(num);
      let target = path.join(folder, `${safeTitle} - ${label}.cbz`);
      if (old) {
        // Replacing: the old file goes once the new one is safely in place.
        if (path.resolve(old.file_path) === path.resolve(target)) target = path.join(folder, `${safeTitle} - ${label}.new.cbz`);
      } else if (fs.existsSync(target)) {
        target = uniquePath(target);
      }
      await moveFile(c.cbz, target, c.isInput && !opts.consumeInputs);
      const title = converted.length === 1 && opts.title ? opts.title.slice(0, 255) : "";
      let chapterId: number;
      if (old) {
        db.prepare("UPDATE chapters SET title = ?, file_path = ?, page_count = ?, downloaded_at = datetime('now') WHERE id = ?")
          .run(title, target, c.pages, old.id);
        chapterId = old.id;
        if (path.resolve(old.file_path) !== path.resolve(target) && libraryRoots().some((r) => isInside(old.file_path, r))) {
          fs.rmSync(old.file_path, { force: true });
        }
        if (target.endsWith(".new.cbz")) {
          const finalPath = target.replace(/\.new\.cbz$/, ".cbz");
          fs.renameSync(target, finalPath);
          db.prepare("UPDATE chapters SET file_path = ? WHERE id = ?").run(finalPath, old.id);
        }
      } else {
        chapterId = Number(insert.run(seriesId, num, title, target, c.pages).lastInsertRowid);
        existing.set(num, { id: chapterId, number: num, file_path: target });
        try { enqueueChapterNotification(seriesId, num); } catch { /* non-fatal */ }
      }
      result.added.push({ chapterId, number: num, pages: c.pages, from: c.sourceName });
    }

    if (result.added.length) {
      db.prepare("UPDATE series SET updated_at = datetime('now') WHERE id = ?").run(seriesId);
      await setCoverIfMissing(seriesId, folder);
    }
    return result;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    if (opts.consumeInputs) for (const i of inputs) fs.rmSync(i.file, { force: true });
  }
}

/** Saves a web cover into the series folder, so it doesn't depend on the site staying up. False if it can't be had. */
async function saveRemoteCover(seriesId: number, folder: string, url: string): Promise<boolean> {
  try {
    const { buffer, contentType } = await safeFetch(url, {
      maxBytes: 10 * 1024 * 1024,
      timeoutMs: 15_000,
      headers: { "User-Agent": BROWSER_UA, Accept: "image/webp,image/apng,image/*;q=0.8" },
      fetchImpl: sourceFetch,
    });
    if (!contentType.startsWith("image/")) throw new Error(`got ${contentType || "no content type"}, not an image`);
    fs.mkdirSync(folder, { recursive: true });
    const target = path.join(folder, `cover_image${sniffImageExt(buffer)}`);
    fs.writeFileSync(target, buffer);
    db.prepare("UPDATE series SET cover_path = ?, updated_at = datetime('now') WHERE id = ?").run(target, seriesId);
    return true;
  } catch (e) {
    console.warn(`[cover] series ${seriesId}: web cover failed:`, (e as Error).message);
    return false;
  }
}

/**
 * Makes sure a series has a cover on disk. A cover that's only a web address is saved here; if that fails
 * (sites block hotlinking, or the picture is gone), or there's no cover at all, the first page of the
 * lowest-numbered chapter that opens is used.
 */
export async function setCoverIfMissing(seriesId: number, folder: string): Promise<void> {
  const s = getSeries(seriesId);
  if (!s) return;
  const remote = /^https?:/i.test(s.cover_path);
  if (s.cover_path && !remote && fs.existsSync(s.cover_path)) return;
  if (remote && await saveRemoteCover(seriesId, folder, s.cover_path)) return;
  const chapters = db.prepare("SELECT file_path FROM chapters WHERE series_id = ? ORDER BY number ASC LIMIT 5").all(seriesId) as { file_path: string }[];
  for (const ch of chapters) {
    try {
      const { buffer } = await streamCbzImage(ch.file_path, 0);
      const target = path.join(folder, `cover_image${sniffImageExt(buffer)}`);
      fs.writeFileSync(target, buffer);
      db.prepare("UPDATE series SET cover_path = ?, updated_at = datetime('now') WHERE id = ?").run(target, seriesId);
      return;
    } catch (e) {
      console.warn(`[cover] series ${seriesId}: couldn't use a page of ${path.basename(ch.file_path)}:`, (e as Error).message);
    }
  }
}

/** Gives every downloaded series without a working cover one. Run at startup, to mend what's already in the library. */
export async function repairCovers(): Promise<number> {
  const rows = db.prepare(`
    SELECT id, cover_path, series_folder FROM series s
    WHERE series_folder != '' AND EXISTS (SELECT 1 FROM chapters WHERE series_id = s.id)
  `).all() as { id: number; cover_path: string; series_folder: string }[];
  let fixed = 0;
  for (const r of rows) {
    // A folder that isn't there is more likely an unmounted disk than a lost cover: leave it alone.
    if (!fs.existsSync(r.series_folder)) continue;
    if (r.cover_path && !/^https?:/i.test(r.cover_path) && fs.existsSync(r.cover_path)) continue;
    await setCoverIfMissing(r.id, r.series_folder);
    if (getSeries(r.id)?.cover_path !== r.cover_path) fixed++;
  }
  if (fixed) console.log(`[cover] added ${fixed} missing cover${fixed === 1 ? "" : "s"}`);
  return fixed;
}

function isInside(file: string, dir: string): boolean {
  const r = path.resolve(file);
  return r.startsWith(path.resolve(dir) + path.sep);
}

function uniquePath(p: string): string {
  const ext = path.extname(p);
  const base = p.slice(0, -ext.length);
  for (let i = 2; i < 10000; i++) {
    const c = `${base} (${i})${ext}`;
    if (!fs.existsSync(c)) return c;
  }
  throw new Error("No free file name");
}

/** Moves a file, copying across disks when it has to. keepSource copies instead of moving. */
async function moveFile(from: string, to: string, keepSource: boolean) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  if (keepSource) { await fs.promises.copyFile(from, to); return; }
  try {
    await fs.promises.rename(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
    await fs.promises.copyFile(from, to);
    await fs.promises.unlink(from);
  }
}

/** Throws away scratch folders left by a crash. Called hourly. */
export function purgeWork(now = Date.now()) {
  const dir = workRoot();
  if (!fs.existsSync(dir)) return;
  for (const n of fs.readdirSync(dir)) {
    const f = path.join(dir, n);
    try { if (now - fs.statSync(f).mtimeMs > 6 * 60 * 60 * 1000) fs.rmSync(f, { recursive: true, force: true }); } catch { /* gone */ }
  }
}
