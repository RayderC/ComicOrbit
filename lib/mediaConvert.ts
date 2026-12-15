// Turns whatever came in (an upload or a whole-file download) into CBZ chapters the reader can open.
//   cbz / zip of pages   → one chapter (the file is reused as it is)
//   zip of cbz/cbr/pdf   → one chapter per inner file (issue packs)
//   cbr / rar            → unpacked, then the same rules
//   pdf                  → each page rendered to a JPEG with poppler's pdftoppm
//   loose images         → packed into one chapter
// Nothing here touches the database: importMedia.ts files the results into a series.
import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { listZipEntries, extractZipEntries, writeCbzFromFiles, naturalCompare, listCbzImages } from "./cbz";
import { guessChapterNumber } from "./chapterNumber";

const run = promisify(execFile);

export const IMAGE_RE = /\.(jpe?g|png|webp|gif)$/i;
const ZIP_RE = /\.(cbz|zip)$/i;
const RAR_RE = /\.(cbr|rar)$/i;
const PDF_RE = /\.pdf$/i;
const INNER_RE = /\.(cbz|zip|cbr|rar|pdf)$/i;

export const ACCEPTED_EXT = /\.(cbz|zip|cbr|rar|pdf|jpe?g|png|webp|gif)$/i;

const LIMITS = {
  maxPageBytes: 60 * 1024 * 1024,        // one image
  maxInnerBytes: 4 * 1024 * 1024 * 1024, // one issue inside a pack
  maxTotalBytes: 16 * 1024 * 1024 * 1024,// everything unpacked from one input
  maxPages: 3000,
  maxDepth: 2,                           // pack → issue, no deeper
};

export type InputKind = "zip" | "rar" | "pdf" | "image";

/** What a file is, going by its first bytes (names can lie), falling back to the extension. */
export function sniffKind(file: string, name = file): InputKind | null {
  const head = Buffer.alloc(8);
  try {
    const fd = fs.openSync(file, "r");
    try { fs.readSync(fd, head, 0, 8, 0); } finally { fs.closeSync(fd); }
  } catch { return null; }
  if (head[0] === 0x50 && head[1] === 0x4b) return "zip";
  if (head.subarray(0, 4).toString("latin1") === "Rar!") return "rar";
  if (head.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  if (head[0] === 0xff && head[1] === 0xd8) return "image";
  if (head[0] === 0x89 && head.subarray(1, 4).toString("latin1") === "PNG") return "image";
  if (head.subarray(0, 4).toString("latin1") === "GIF8") return "image";
  if (head.subarray(0, 4).toString("latin1") === "RIFF") return "image"; // webp
  if (ZIP_RE.test(name)) return "zip";
  if (RAR_RE.test(name)) return "rar";
  if (PDF_RE.test(name)) return "pdf";
  return null;
}

export interface InputFile { file: string; name: string; }

export interface Converted {
  /** A finished CBZ: in workDir, or the input itself when it was already a clean CBZ. */
  cbz: string;
  /** True when cbz is the input file, so the caller moves it rather than leaving a copy. */
  isInput: boolean;
  pages: number;
  /** Where it came from, for messages and number guessing ("Batman 003.cbz" inside a pack). */
  sourceName: string;
  numberHint: number | null;
}

export class ConvertError extends Error {}

/**
 * Converts inputs into chapters. Loose images together make one chapter; each other file is
 * expanded on its own. workDir is scratch space the caller deletes afterwards.
 */
export async function convertInputs(
  inputs: InputFile[],
  workDir: string,
  seriesTitle = "",
): Promise<Converted[]> {
  fs.mkdirSync(workDir, { recursive: true });
  const images: InputFile[] = [];
  const others: { input: InputFile; kind: InputKind }[] = [];
  for (const i of inputs) {
    const kind = sniffKind(i.file, i.name);
    if (!kind) throw new ConvertError(`${i.name}: not a comic archive, PDF or image`);
    if (kind === "image") images.push(i); else others.push({ input: i, kind });
  }

  const out: Converted[] = [];
  let n = 0;
  if (images.length) {
    const sorted = [...images].sort((a, b) => naturalCompare(a.name, b.name));
    for (const im of sorted) {
      if (fs.statSync(im.file).size > LIMITS.maxPageBytes) throw new ConvertError(`${im.name} is too large for one page`);
    }
    const cbz = path.join(workDir, `out-${n++}.cbz`);
    await writeCbzFromFiles(cbz, sorted.map((s) => s.file));
    out.push({ cbz, isInput: false, pages: sorted.length, sourceName: sorted[0].name, numberHint: null });
  }
  for (const { input, kind } of others) {
    const sub = path.join(workDir, `in-${n++}`);
    out.push(...await expand(input, kind, sub, seriesTitle, 0));
  }
  if (out.length === 0) throw new ConvertError("Nothing to import");
  return out;
}

async function expand(input: InputFile, kind: InputKind, dir: string, seriesTitle: string, depth: number): Promise<Converted[]> {
  fs.mkdirSync(dir, { recursive: true });
  const hint = guessChapterNumber(input.name, seriesTitle);

  if (kind === "pdf") {
    const pages = await renderPdf(input.file, path.join(dir, "pdf"));
    return [await pack(pages, dir, input.name, hint)];
  }

  let files: { name: string; file: string }[];
  if (kind === "zip") {
    let entries;
    try {
      entries = await listZipEntries(input.file);
    } catch (e) {
      const msg = (e as Error).message || "";
      throw new ConvertError(/relative path|absolute path|invalid characters/i.test(msg)
        ? `${input.name} has unsafe file paths inside it`
        : `${input.name} isn't a readable zip/CBZ file`);
    }
    const imgs = entries.filter((e) => IMAGE_RE.test(e.name) && !isJunk(e.name));
    const inner = entries.filter((e) => INNER_RE.test(e.name) && !isJunk(e.name));
    const junkPages = entries.some((e) => IMAGE_RE.test(e.name) && isJunk(e.name));
    // Most common case: already a clean CBZ of pages. Keep the file as it is, if the reader can open it.
    if (imgs.length > 0 && inner.length === 0 && !junkPages) {
      if (imgs.length > LIMITS.maxPages) throw new ConvertError(`${input.name} has more than ${LIMITS.maxPages} pages`);
      const tooBig = imgs.find((e) => e.size > LIMITS.maxPageBytes);
      if (tooBig) throw new ConvertError(`${input.name}: page ${tooBig.name} is too large`);
      const readable = (await listCbzImages(input.file)).length;
      if (readable > 0) return [{ cbz: input.file, isInput: true, pages: readable, sourceName: input.name, numberHint: hint }];
    }
    if (imgs.length === 0 && inner.length === 0) throw new ConvertError(`${input.name} has no pages in it`);
    files = await extractZipEntries(
      input.file,
      (n) => (IMAGE_RE.test(n) || INNER_RE.test(n)) && !isJunk(n),
      path.join(dir, "x"),
      { maxEntryBytes: LIMITS.maxInnerBytes, maxTotalBytes: LIMITS.maxTotalBytes },
    );
  } else {
    files = await extractRar(input.file, path.join(dir, "x"));
  }

  const imgs = files.filter((f) => IMAGE_RE.test(f.name)).sort((a, b) => naturalCompare(a.name, b.name));
  const inner = files.filter((f) => INNER_RE.test(f.name)).sort((a, b) => naturalCompare(a.name, b.name));

  // A pack: issues inside. Loose images next to them (a cover, a credits page) are ignored.
  if (inner.length > 0) {
    if (depth >= LIMITS.maxDepth) throw new ConvertError(`${input.name}: archives nested too deep`);
    const out: Converted[] = [];
    let i = 0;
    for (const f of inner) {
      const k = sniffKind(f.file, f.name);
      if (!k || k === "image") continue;
      out.push(...await expand({ file: f.file, name: path.basename(f.name.replace(/\\/g, "/")) }, k, path.join(dir, `p${i++}`), seriesTitle, depth + 1));
    }
    if (out.length === 0) throw new ConvertError(`${input.name} has no readable issues in it`);
    return out;
  }
  if (imgs.length === 0) throw new ConvertError(`${input.name} has no pages in it`);
  for (const f of imgs) {
    if (fs.statSync(f.file).size > LIMITS.maxPageBytes) throw new ConvertError(`${input.name}: page ${f.name} is too large`);
  }
  return [await pack(imgs.map((f) => f.file), dir, input.name, hint)];
}

async function pack(pages: string[], dir: string, sourceName: string, hint: number | null): Promise<Converted> {
  if (pages.length === 0) throw new ConvertError(`${sourceName} has no pages in it`);
  if (pages.length > LIMITS.maxPages) throw new ConvertError(`${sourceName} has more than ${LIMITS.maxPages} pages`);
  const cbz = path.join(dir, "out.cbz");
  await writeCbzFromFiles(cbz, pages);
  return { cbz, isInput: false, pages: pages.length, sourceName, numberHint: hint };
}

/** macOS resource forks, thumbnails and the like that ride along in archives. */
function isJunk(name: string): boolean {
  return /(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db)|(^|\/)\._/i.test(name);
}

// ── RAR ──

async function extractRar(file: string, dest: string): Promise<{ name: string; file: string }[]> {
  fs.mkdirSync(dest, { recursive: true });
  const { createExtractorFromFile } = await import("node-unrar-js");
  let extractor;
  // Flat, safe names on disk: the original path only decides the order.
  const names: string[] = [];
  try {
    extractor = await createExtractorFromFile({
      filepath: file,
      targetPath: dest,
      filenameTransform: (n: string) => {
        const flat = `${String(names.length).padStart(5, "0")}_${n.replace(/[\\/]+/g, "__").replace(/[^\w.\- ]/g, "_")}`.slice(0, 180);
        names.push(n);
        return flat;
      },
    });
    const list = extractor.getFileList();
    let total = 0;
    const wanted: string[] = [];
    for (const h of list.fileHeaders) {
      if (h.flags.directory || isJunk(h.name)) continue;
      if (!(IMAGE_RE.test(h.name) || INNER_RE.test(h.name))) continue;
      if (h.flags.encrypted) throw new ConvertError("The RAR file is password-protected");
      const cap = IMAGE_RE.test(h.name) ? LIMITS.maxPageBytes : LIMITS.maxInnerBytes;
      if (h.unpSize > cap) throw new ConvertError(`${h.name} inside the RAR is too large`);
      total += h.unpSize;
      if (total > LIMITS.maxTotalBytes) throw new ConvertError("The RAR unpacks to more than is allowed");
      wanted.push(h.name);
    }
    if (wanted.length === 0) throw new ConvertError("The RAR file has no pages in it");
    const res = extractor.extract({ files: wanted });
    for (const f of res.files) void f; // the generator does the extracting as it's walked
    // Each file on disk starts with the index filenameTransform gave it, which leads back to its real name.
    return fs.readdirSync(dest).sort().map((f) => {
      const idx = Number(f.slice(0, 5));
      return { name: names[idx] ?? f, file: path.join(dest, f) };
    });
  } catch (e) {
    if (e instanceof ConvertError) throw e;
    const msg = (e as Error).message || String(e);
    throw new ConvertError(`Couldn't open the RAR file: ${msg}`);
  }
}

// ── PDF ──

let popplerChecked: boolean | null = null;

async function hasPoppler(): Promise<boolean> {
  if (popplerChecked != null) return popplerChecked;
  try { await run("pdftoppm", ["-v"], { timeout: 10_000 }); popplerChecked = true; }
  catch (e) { popplerChecked = (e as NodeJS.ErrnoException).code !== "ENOENT"; }
  return popplerChecked;
}

async function renderPdf(file: string, dest: string): Promise<string[]> {
  if (!(await hasPoppler())) throw new ConvertError("PDF support needs poppler (pdftoppm), which this install doesn't have");
  fs.mkdirSync(dest, { recursive: true });
  let pages = 0;
  try {
    const { stdout } = await run("pdfinfo", [file], { timeout: 60_000 });
    pages = Number(stdout.match(/^Pages:\s+(\d+)/m)?.[1] ?? 0);
  } catch (e) {
    throw new ConvertError(`That PDF can't be read: ${((e as { stderr?: string }).stderr || (e as Error).message).trim().split("\n")[0]}`);
  }
  if (pages === 0) throw new ConvertError("The PDF has no pages");
  if (pages > LIMITS.maxPages) throw new ConvertError(`The PDF has more than ${LIMITS.maxPages} pages`);
  try {
    // 2000 px on the long side: sharp on a tablet, ~0.5 MB a page.
    await run("pdftoppm", ["-jpeg", "-jpegopt", "quality=88", "-scale-to", "2000", file, path.join(dest, "p")], {
      timeout: Math.max(120_000, pages * 10_000),
      maxBuffer: 10 * 1024 * 1024,
    });
  } catch (e) {
    throw new ConvertError(`Rendering the PDF failed: ${((e as { stderr?: string }).stderr || (e as Error).message).trim().split("\n")[0]}`);
  }
  const out = fs.readdirSync(dest).filter((f) => /\.jpe?g$/i.test(f)).sort(naturalCompare).map((f) => path.join(dest, f));
  if (out.length === 0) throw new ConvertError("The PDF rendered no pages");
  return out;
}
