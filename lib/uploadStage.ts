// Uploads in pieces (same scheme as SkyBit). Cloudflare refuses any single request over 100 MB, so the
// browser sends a big file as a run of smaller pieces, each appended to a staging file. If a piece
// fails, the browser asks again from where the server says it got to, so a dropped connection costs
// one piece, not the file. A finished file waits in the stage until /api/upload/import files it.
import fs from "fs";
import path from "path";
import { Transform, type Readable } from "stream";
import { pipeline } from "stream/promises";

export interface UploadMeta {
  userId: number;
  name: string;
  total: number;
  startedAt: string;
  done?: boolean;
}

/** Unfinished or unimported uploads untouched for this long are thrown away. */
export const STALE_MS = 24 * 60 * 60 * 1000;

export const isUploadId = (id: unknown): id is string =>
  typeof id === "string" && /^[A-Za-z0-9-]{16,64}$/.test(id);

/** A file name as the browser gave it, without any folder part, and safe to show and store. */
export function cleanUploadName(raw: unknown): string {
  const base = String(raw ?? "").replace(/\\/g, "/").split("/").pop() ?? "";
  return base.replace(/[\x00-\x1f]/g, "").trim().slice(0, 255);
}

export type PieceResult =
  | { status: 200; body: { received: number } | { done: true; received: number } }
  | { status: 400 | 404 | 409 | 423; body: { message?: string; received?: number } };

export function createStage(dir: string) {
  const partPath = (id: string) => path.join(dir, `${id}.part`);
  const metaPath = (id: string) => path.join(dir, `${id}.json`);
  const busy = new Set<string>();

  function readMeta(id: string): UploadMeta | null {
    try { return JSON.parse(fs.readFileSync(metaPath(id), "utf8")) as UploadMeta; } catch { return null; }
  }
  function receivedBytes(id: string): number {
    try { return fs.statSync(partPath(id)).size; } catch { return 0; }
  }
  function cancel(id: string) {
    if (busy.has(id)) return;
    fs.rmSync(partPath(id), { force: true });
    fs.rmSync(metaPath(id), { force: true });
  }

  /**
   * Takes one piece. The caller has already checked the user may upload.
   * Pieces must arrive in order; a piece that starts anywhere else gets 409 with where to carry on from.
   */
  async function receivePiece(
    id: string,
    p: { userId: number; name: string; offset: number; total: number; maxTotal: number },
    body: Readable,
  ): Promise<PieceResult> {
    const { userId, name, offset, total } = p;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(total) || total <= 0 || offset > total) {
      return { status: 400, body: { message: "Bad offset or size" } };
    }
    if (total > p.maxTotal) return { status: 400, body: { message: "That file is too large" } };
    const meta = readMeta(id);
    if (meta && meta.userId !== userId) return { status: 404, body: { message: "Upload not found" } };
    if (busy.has(id)) return { status: 423, body: { message: "Still writing the last piece", received: receivedBytes(id) } };

    let m = meta;
    if (!m) {
      // Only the first piece can start an upload. Anything later with nothing behind it was thrown away.
      if (offset !== 0) return { status: 404, body: { message: "Upload not found" } };
      m = { userId, name, total, startedAt: new Date().toISOString() };
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(metaPath(id), JSON.stringify(m));
      fs.writeFileSync(partPath(id), "");
    } else if (m.total !== total || m.name !== name) {
      return { status: 400, body: { message: "That doesn't match the upload it belongs to" } };
    }
    // The last piece got here before, but its answer was lost on the way back.
    if (m.done) return { status: 200, body: { done: true, received: total } };

    const have = receivedBytes(id);
    if (offset !== have) return { status: 409, body: { received: have } };

    busy.add(id);
    try {
      let written = 0;
      const limit = total - offset;
      const guard = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          written += chunk.length;
          if (written > limit) cb(new Error("More data than the file size"));
          else cb(null, chunk);
        },
      });
      try {
        await pipeline(body, guard, fs.createWriteStream(partPath(id), { flags: "a" }));
      } catch (err) {
        if ((err as Error).message === "More data than the file size") {
          // Drop the bad piece so the file stays exactly what was sent before it.
          await fs.promises.truncate(partPath(id), offset).catch(() => {});
          return { status: 400, body: { message: "More data than the file size", received: offset } };
        }
        // The connection dropped mid-piece. What arrived is kept; the browser resumes from there.
        return { status: 409, body: { received: receivedBytes(id) } };
      }
      const received = receivedBytes(id);
      if (received < total) return { status: 200, body: { received } };
      fs.writeFileSync(metaPath(id), JSON.stringify({ ...m, done: true }));
      return { status: 200, body: { done: true, received } };
    } finally {
      busy.delete(id);
    }
  }

  /** A finished upload belonging to this user: where it is on disk and its original name. */
  function finished(id: string, userId: number): { file: string; name: string } | null {
    if (!isUploadId(id)) return null;
    const m = readMeta(id);
    if (!m || !m.done || m.userId !== userId) return null;
    if (receivedBytes(id) !== m.total) return null;
    return { file: partPath(id), name: m.name };
  }

  /** Drops uploads nobody has touched for a day. */
  function purgeStale(now = Date.now()) {
    if (!fs.existsSync(dir)) return;
    for (const n of fs.readdirSync(dir)) {
      const f = path.join(dir, n);
      try {
        if (now - fs.statSync(f).mtimeMs > STALE_MS) fs.rmSync(f, { force: true, recursive: true });
      } catch { /* already gone */ }
    }
  }

  return { dir, readMeta, receivedBytes, receivePiece, finished, cancel, purgeStale, partPath };
}
