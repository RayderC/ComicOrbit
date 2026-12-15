import type { NextApiRequest, NextApiResponse } from "next";
import { getApiSession } from "../../lib/auth";
import { multiSearch, SOURCES } from "../../lib/downloader/sources";
import { checkRateLimit } from "../../lib/rateLimit";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = await getApiSession(req, res);
  if (!session.user?.isAdmin) {
    res.status(403).json({ message: "Forbidden" });
    return;
  }

  // 20 searches per minute per user — each search fans out to multiple external sources.
  if (!checkRateLimit(`search:${session.user.id}`, 20, 60_000)) {
    res.status(429).json({ message: "Too many search requests. Try again in a minute." });
    return;
  }

  const q = (req.query.q || "").toString().trim();
  const source = (req.query.source || "mangafreak").toString();
  if (!SOURCES[source]) {
    res.status(400).json({ message: "Unknown source" });
    return;
  }
  if (!q) {
    res.json({ results: [] });
    return;
  }

  const errors: string[] = [];
  const results = await multiSearch([source], q.slice(0, 200), errors);
  res.json({ results, errors });
}
