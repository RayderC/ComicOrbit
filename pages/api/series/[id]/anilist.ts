import type { NextApiRequest, NextApiResponse } from "next";
import { getApiSession } from "../../../../lib/auth";
import { checkCsrf } from "../../../../lib/csrf";
import db from "../../../../lib/db";
import { getAnilist, isAnilistImage, mapStatus } from "../../../../lib/anilistMeta";
import { safeFetch } from "../../../../lib/safeUrl";
import { COVER_EXTS, saveCustomCover } from "../../../../lib/seriesEdit";
import { sniffImageExt } from "../../../../lib/cbz";

type Fields = { description?: boolean; status?: boolean; tags?: boolean; cover?: boolean; title?: boolean };

/**
 * POST { anilistId, fields }: copies the picked parts of an AniList entry onto the series, and remembers the
 * AniList id (which reading-progress sync uses too). Genres are added to the tags already there, not swapped in.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") return res.status(405).end();
  if (!checkCsrf(req)) return res.status(403).json({ message: "Forbidden" });
  const session = await getApiSession(req, res);
  if (!session.user?.isAdmin) return res.status(403).json({ message: "Forbidden" });

  const id = Number(req.query.id);
  if (!Number.isInteger(id) || id < 1 || !db.prepare("SELECT 1 FROM series WHERE id = ?").get(id)) {
    return res.status(404).json({ message: "Not found" });
  }
  const anilistId = Number(req.body?.anilistId);
  const f: Fields = req.body?.fields ?? {};
  if (!Number.isInteger(anilistId) || anilistId < 1) return res.status(400).json({ message: "Pick an AniList entry" });

  let m;
  try { m = await getAnilist(anilistId); } catch (e) { return res.status(502).json({ message: `Couldn't reach AniList: ${(e as Error).message}` }); }
  if (!m) return res.status(404).json({ message: "AniList doesn't have that entry any more" });

  const done: string[] = [];
  const now = "updated_at = datetime('now')";
  db.prepare(`UPDATE series SET anilist_id = ?, ${now} WHERE id = ?`).run(m.id, id);
  if (f.title && m.title) {
    db.prepare(`UPDATE series SET title = ?, ${now} WHERE id = ?`).run(m.title.slice(0, 254), id);
    done.push("title");
  }
  if (f.description && m.description) {
    db.prepare(`UPDATE series SET description = ?, ${now} WHERE id = ?`).run(m.description.slice(0, 10_000), id);
    done.push("description");
  }
  if (f.status && mapStatus(m.status) !== "unknown") {
    db.prepare(`UPDATE series SET status = ?, ${now} WHERE id = ?`).run(mapStatus(m.status), id);
    done.push("status");
  }
  if (f.tags && m.genres.length) {
    const ins = db.prepare("INSERT OR IGNORE INTO series_tags (series_id, tag) VALUES (?, ?)");
    db.transaction(() => { for (const g of m.genres.slice(0, 30)) ins.run(id, g.slice(0, 100)); })();
    done.push("tags");
  }
  let coverError = "";
  if (f.cover && m.coverLarge && isAnilistImage(m.coverLarge)) {
    try {
      const { buffer } = await safeFetch(m.coverLarge, { maxBytes: 8 * 1024 * 1024, timeoutMs: 20_000 });
      const ext = sniffImageExt(buffer);
      if (!COVER_EXTS.includes(ext) || (ext === ".jpg" && !(buffer[0] === 0xff && buffer[1] === 0xd8))) throw new Error("not an image");
      saveCustomCover(id, buffer, ext);
      done.push("cover");
    } catch (e) {
      coverError = `The cover didn't download (${(e as Error).message}).`;
    }
  }
  res.json({ ok: true, done, coverError });
}
