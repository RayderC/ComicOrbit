// Where series live on disk. Manga go under the manga folder (MANGA_DIRECTORY, default /Manga);
// comics under the comics folder (COMICS_DIRECTORY, default /Comics when that folder is mounted,
// otherwise the manga folder, so a setup without /Comics keeps working as before).
import fs from "fs";
import { getSiteConfig } from "./db";

type Cfg = Record<string, string>;

export function mangaRoot(cfg: Cfg = getSiteConfig()): string {
  return cfg.MANGA_DIRECTORY || process.env.MANGA_DIRECTORY || "/Manga";
}

export function comicsRoot(cfg: Cfg = getSiteConfig()): string {
  const set = cfg.COMICS_DIRECTORY || process.env.COMICS_DIRECTORY;
  if (set) return set;
  return fs.existsSync("/Comics") ? "/Comics" : mangaRoot(cfg);
}

export function rootForType(type: string | null | undefined, cfg: Cfg = getSiteConfig()): string {
  return type === "comic" ? comicsRoot(cfg) : mangaRoot(cfg);
}

/** Every folder series files may be in: used to check a path is ours before serving or deleting it. */
export function libraryRoots(cfg: Cfg = getSiteConfig()): string[] {
  return [...new Set([mangaRoot(cfg), comicsRoot(cfg)])];
}
