import type { NextApiRequest, NextApiResponse } from "next";
import { getApiSession } from "../../../../lib/auth";
import { checkCsrf } from "../../../../lib/csrf";
import { canHaveMissing, checkMissing, dismissMissing, listMissing, queueMissing } from "../../../../lib/missingVolumes";

export const config = { api: { bodyParser: { sizeLimit: "64kb" } } };

/** GET: volumes on offer. POST {action}: "check" searches again, "download" queues {urls}, "dismiss" stops offering. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET" && req.method !== "POST") { res.status(405).end(); return; }
  if (req.method === "POST" && !checkCsrf(req)) { res.status(403).json({ message: "Forbidden" }); return; }
  const session = await getApiSession(req, res);
  if (!session.user?.isAdmin) { res.status(403).json({ message: "Forbidden" }); return; }
  const id = Number(req.query.id);
  if (!Number.isInteger(id)) { res.status(400).json({ message: "Invalid id" }); return; }

  if (req.method === "GET") { res.json({ volumes: listMissing(id), canCheck: canHaveMissing(id) }); return; }

  const { action, urls } = req.body ?? {};
  if (action === "check") {
    try { res.json({ volumes: await checkMissing(id, { again: true }) }); }
    catch (e) { res.status(502).json({ message: (e as Error).message }); }
  } else if (action === "download" && Array.isArray(urls)) {
    res.json({ queued: queueMissing(id, urls.filter((u): u is string => typeof u === "string")) });
  } else if (action === "dismiss") {
    dismissMissing(id);
    res.json({ ok: true });
  } else {
    res.status(400).json({ message: "Unknown action" });
  }
}
