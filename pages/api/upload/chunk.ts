// One piece of a file being uploaded (see lib/uploadStage.ts).
//   POST   ?id=&offset=&total=&name=   body: the raw bytes of the piece
//          → { received } while more is wanted, { done: true } after the last piece,
//            409 { received } when offset isn't where the server is up to (the browser carries on from there)
//   DELETE ?id=   gives up on an upload and throws its pieces away
import type { NextApiRequest, NextApiResponse } from "next";
import { getApiSession } from "../../../lib/auth";
import { checkCsrf } from "../../../lib/csrf";
import { isUploadId, cleanUploadName } from "../../../lib/uploadStage";
import { uploadStage } from "../../../lib/importMedia";
import { ACCEPTED_EXT } from "../../../lib/mediaConvert";

export const config = { api: { bodyParser: false, responseLimit: false } };

/** Biggest single file: a 4K-scan omnibus PDF can get near this. */
const MAX_FILE = 8 * 1024 * 1024 * 1024;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  // Answering before the piece has been read: throw the rest of it away and close this connection,
  // or the unread bytes would be taken as the start of the next request on it.
  const reply = (status: number, body: object) => {
    if (!req.complete) {
      res.setHeader("Connection", "close");
      req.resume();
    }
    res.status(status).json(body);
  };

  if (req.method !== "POST" && req.method !== "DELETE") return reply(405, { message: "Method not allowed" });
  if (!checkCsrf(req)) return reply(403, { message: "Forbidden" });
  const session = await getApiSession(req, res);
  if (!session.user?.isAdmin) return reply(403, { message: "Forbidden" });

  const id = req.query.id;
  if (!isUploadId(id)) return reply(400, { message: "Bad upload id" });
  const stage = uploadStage();
  const meta = stage.readMeta(id);
  if (meta && meta.userId !== session.user.id) return reply(404, { message: "Upload not found" });

  if (req.method === "DELETE") {
    stage.cancel(id);
    return reply(200, { ok: true });
  }

  const name = cleanUploadName(req.query.name);
  if (!name || !ACCEPTED_EXT.test(name)) {
    return reply(400, { message: "Only CBZ, ZIP, CBR, RAR, PDF and JPG/PNG/WebP/GIF files can be uploaded" });
  }
  try {
    const r = await stage.receivePiece(id, {
      userId: session.user.id,
      name,
      offset: Number(req.query.offset),
      total: Number(req.query.total),
      maxTotal: MAX_FILE,
    }, req);
    if (!res.destroyed) reply(r.status, r.body);
  } catch (e) {
    console.error("[upload] piece failed:", e);
    if (!res.destroyed) reply(500, { message: (e as Error).message || "Upload failed" });
  }
}
