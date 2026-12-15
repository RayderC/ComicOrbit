// Files finished uploads into a series as chapters.
//   POST { seriesId, uploadIds: string[], number?, title?, replace? } → { jobId }
//        Loose images together make one chapter; an archive or PDF is one chapter, or several for a pack.
//   GET  ?job=  → { status: "queued" | "working" | "done" | "error", message, added, skipped }
// Converting a big PDF can take minutes, longer than Cloudflare waits for an answer, so it runs as a
// job the page checks on.
import type { NextApiRequest, NextApiResponse } from "next";
import crypto from "crypto";
import db from "../../../lib/db";
import { getApiSession } from "../../../lib/auth";
import { checkCsrf } from "../../../lib/csrf";
import { importIntoSeries, uploadStage, type ImportResult } from "../../../lib/importMedia";
import { isUploadId } from "../../../lib/uploadStage";

export const config = { api: { bodyParser: { sizeLimit: "64kb" } } };

interface Job {
  userId: number;
  status: "queued" | "working" | "done" | "error";
  message: string;
  result?: ImportResult;
  finishedAt?: number;
}

const g = globalThis as unknown as { __coImportJobs?: Map<string, Job>; __coImportChain?: Promise<void> };
const jobs = (g.__coImportJobs ??= new Map());

function prune() {
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const [k, j] of jobs) if (j.finishedAt && j.finishedAt < cutoff) jobs.delete(k);
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = await getApiSession(req, res);
  if (!session.user?.isAdmin) { res.status(403).json({ message: "Forbidden" }); return; }
  const userId = session.user.id;

  if (req.method === "GET") {
    const job = jobs.get(String(req.query.job ?? ""));
    if (!job || job.userId !== userId) { res.status(404).json({ message: "No such import" }); return; }
    res.json({ status: job.status, message: job.message, added: job.result?.added ?? [], skipped: job.result?.skipped ?? [] });
    return;
  }

  if (req.method !== "POST") { res.status(405).end(); return; }
  if (!checkCsrf(req)) { res.status(403).json({ message: "Forbidden" }); return; }

  const { seriesId, uploadIds, number, title, replace } = req.body ?? {};
  const sid = Number(seriesId);
  if (!Number.isInteger(sid) || !db.prepare("SELECT 1 FROM series WHERE id = ?").get(sid)) {
    res.status(400).json({ message: "Pick a series first" }); return;
  }
  if (!Array.isArray(uploadIds) || uploadIds.length === 0 || uploadIds.length > 5000 || !uploadIds.every(isUploadId)) {
    res.status(400).json({ message: "Nothing to import" }); return;
  }
  let num: number | null = null;
  if (number !== undefined && number !== null && number !== "") {
    num = Number(number);
    if (!Number.isFinite(num) || num < 0 || num > 1e6) { res.status(400).json({ message: "The chapter number isn't a number" }); return; }
  }
  const stage = uploadStage();
  const inputs: { file: string; name: string }[] = [];
  for (const id of uploadIds as string[]) {
    const f = stage.finished(id, userId);
    if (!f) { res.status(400).json({ message: "A file hasn't finished uploading" }); return; }
    inputs.push(f);
  }

  prune();
  const jobId = crypto.randomUUID();
  const job: Job = { userId, status: "queued", message: "Waiting its turn", };
  jobs.set(jobId, job);

  // One at a time: converting is heavy on CPU and disk.
  const run = async () => {
    job.status = "working";
    job.message = "Converting";
    try {
      job.result = await importIntoSeries(sid, inputs, {
        number: num,
        title: typeof title === "string" ? title.trim() : "",
        onExisting: replace === true ? "replace" : "error",
        consumeInputs: true,
      });
      job.status = "done";
      const n = job.result.added.length;
      job.message = n === 1 ? `Added chapter ${job.result.added[0].number}` : `Added ${n} chapters`;
    } catch (e) {
      job.status = "error";
      job.message = (e as Error).message || "Import failed";
      console.warn("[upload] import failed:", job.message);
    } finally {
      job.finishedAt = Date.now();
      // Whatever happened, the staged files are done with.
      for (const id of uploadIds as string[]) stage.cancel(id);
    }
  };
  g.__coImportChain = (g.__coImportChain ?? Promise.resolve()).then(run, run);
  res.status(202).json({ jobId });
}
