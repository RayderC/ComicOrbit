// Volumes of a followed series that its GetComics page leaves out. They are found by searching, then offered
// on the series' page: omnibuses run to several GB each, so nothing here downloads without being asked to.
import db from "./db";
import { bookTitle, looksLikeCollection } from "./chapterNumber";
import { findVolumes } from "./downloader/sources/getcomics";
import type { GcVolume } from "./downloader/sources/parsers";

export type MissingVolume = GcVolume;

interface Row { id: number; title: string; source: string; }

/** Only series made of whole books: looking up "Batman" by issue would turn up every Batman there ever was. */
function bookSeries(id: number): Row | null {
  const s = db.prepare("SELECT id, title, source FROM series WHERE id = ?").get(id) as Row | undefined;
  if (!s || s.source !== "getcomics") return null;
  if (looksLikeCollection(s.title)) return s;
  const titles = db.prepare("SELECT title FROM chapters WHERE series_id = ?").all(id) as { title: string }[];
  return titles.length > 0 && titles.every((t) => bookTitle(t.title)) ? s : null;
}

export const canHaveMissing = (seriesId: number): boolean => bookSeries(seriesId) !== null;

/** What to offer: found, not turned down, not in the library, and not already on its way. */
export function listMissing(seriesId: number): MissingVolume[] {
  return db.prepare(`
    SELECT url, title, number, size FROM missing_volumes m
    WHERE series_id = ? AND dismissed = 0
      AND NOT EXISTS (SELECT 1 FROM chapters c WHERE c.series_id = m.series_id AND c.number = m.number)
      AND NOT EXISTS (SELECT 1 FROM download_queue q WHERE q.series_id = m.series_id AND q.source_url = m.url AND q.status IN ('queued', 'downloading'))
    ORDER BY number
  `).all(seriesId) as MissingVolume[];
}

/** Searches again. `again` also brings back volumes that were turned down before. */
export async function checkMissing(seriesId: number, opts: { again?: boolean; find?: typeof findVolumes } = {}): Promise<MissingVolume[]> {
  const s = bookSeries(seriesId);
  if (!s) return [];
  const found = await (opts.find ?? findVolumes)(s.title);
  db.transaction(() => {
    db.prepare(`DELETE FROM missing_volumes WHERE series_id = ?${opts.again ? "" : " AND dismissed = 0"}`).run(seriesId);
    const ins = db.prepare("INSERT OR IGNORE INTO missing_volumes (series_id, url, title, number, size) VALUES (?, ?, ?, ?, ?)");
    for (const v of found) ins.run(seriesId, v.url, v.title, v.number, v.size);
  })();
  return listMissing(seriesId);
}

/** Queues the chosen volumes. Only ones on offer count, so this can't be handed any other address. */
export function queueMissing(seriesId: number, urls: string[]): number {
  const chosen = listMissing(seriesId).filter((v) => urls.includes(v.url));
  const ins = db.prepare("INSERT INTO download_queue (series_id, status, source, source_url) VALUES (?, 'queued', 'getcomics', ?)");
  for (const v of chosen) ins.run(seriesId, v.url);
  return chosen.length;
}

export function dismissMissing(seriesId: number): void {
  db.prepare("UPDATE missing_volumes SET dismissed = 1 WHERE series_id = ?").run(seriesId);
}
