import type { NextApiRequest, NextApiResponse } from "next";
import { getApiSession } from "../../../lib/auth";
import { searchAnilist } from "../../../lib/anilistMeta";

/** GET ?q=: AniList matches for a title, for filling in a series' details. Admins only. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") return res.status(405).end();
  const session = await getApiSession(req, res);
  if (!session.user?.isAdmin) return res.status(403).json({ message: "Forbidden" });
  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
  if (!q) return res.json([]);
  try {
    res.json(await searchAnilist(q));
  } catch (e) {
    res.status(502).json({ message: `Couldn't search AniList: ${(e as Error).message}` });
  }
}
