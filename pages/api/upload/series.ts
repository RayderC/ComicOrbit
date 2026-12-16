// Makes a new series for uploaded files: POST { title, type: "manga" | "comic", readingMode, description } → { id }
import type { NextApiRequest, NextApiResponse } from "next";
import fs from "fs";
import db from "../../../lib/db";
import { getApiSession } from "../../../lib/auth";
import { checkCsrf } from "../../../lib/csrf";
import { slugify } from "../../../lib/url";
import { freeSeriesFolder } from "../../../lib/importMedia";

export const config = { api: { bodyParser: { sizeLimit: "64kb" } } };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") { res.status(405).end(); return; }
  if (!checkCsrf(req)) { res.status(403).json({ message: "Forbidden" }); return; }
  const session = await getApiSession(req, res);
  if (!session.user?.isAdmin) { res.status(403).json({ message: "Forbidden" }); return; }

  const { title, type, readingMode, description } = req.body ?? {};
  const t = typeof title === "string" ? title.trim() : "";
  if (!t) { res.status(400).json({ message: "Give the series a title" }); return; }
  if (t.length > 255) { res.status(400).json({ message: "Title must be under 255 characters" }); return; }
  const kind = type === "comic" ? "comic" : "manga";
  const mode = ["ltr", "rtl", "webtoon"].includes(readingMode) ? readingMode : kind === "manga" ? "rtl" : "ltr";
  const desc = typeof description === "string" ? description.slice(0, 10_000) : "";

  const folder = freeSeriesFolder(t, kind);
  fs.mkdirSync(folder, { recursive: true });
  const base = slugify(t) || "series";
  let slug = base;
  for (let n = 1; db.prepare("SELECT 1 FROM series WHERE slug = ?").get(slug); n++) slug = `${base}-${n}`;

  const info = db.prepare(`
    INSERT INTO series (slug, title, type, source, source_url, description, cover_path, status, series_folder, reading_mode)
    VALUES (?, ?, ?, 'upload', '', ?, '', 'unknown', ?, ?)
  `).run(slug, t, kind, desc, folder, mode);
  res.status(201).json({ id: Number(info.lastInsertRowid), slug });
}
