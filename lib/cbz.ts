import fs from "fs";
import path from "path";
import { ZipArchive } from "archiver";
import yauzl, { ZipFile, Entry } from "yauzl";
import { Transform } from "stream";
import { pipeline } from "stream/promises";

const IMG_EXT = /\.(jpg|jpeg|png|webp|gif)$/i;

// Hard caps to defend against malicious archives downloaded from third-party sources.
const MAX_ENTRIES_PER_CBZ = 2000;       // a single chapter listing more than this is suspicious
const MAX_DECOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MB per page — generous, but kills zip bombs

// Reject ZIP entries that could escape the extraction directory via path traversal.
function isSafeEntryName(name: string): boolean {
  if (path.isAbsolute(name)) return false;
  const normalized = path.normalize(name);
  if (normalized.startsWith("..")) return false;
  if (name.includes("../") || name.includes("..\\")) return false;
  return true;
}

export async function writeCbz(
  filePath: string,
  images: Buffer[],
  comicInfoXml?: string,
): Promise<void> {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.part`;

  await new Promise<void>((resolve, reject) => {
    const out = fs.createWriteStream(tmpPath);
    const archive = new ZipArchive({ zlib: { level: 0 } }); // images don't compress; stay fast

    out.on("close", () => resolve());
    out.on("error", reject);
    archive.on("error", reject);

    archive.pipe(out);
    const pad = String(images.length).length;
    images.forEach((buf, i) => {
      const ext = sniffImageExt(buf);
      const name = `${String(i + 1).padStart(pad, "0")}${ext}`;
      archive.append(buf, { name });
    });
    if (comicInfoXml) {
      archive.append(comicInfoXml, { name: "ComicInfo.xml" });
    }
    archive.finalize();
  });

  await fs.promises.rename(tmpPath, filePath);
}

export function sniffImageExt(buf: Buffer): string {
  if (buf.length < 4) return ".jpg";
  if (buf[0] === 0xff && buf[1] === 0xd8) return ".jpg";
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return ".png";
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return ".gif";
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46) return ".webp";
  return ".jpg";
}

export interface CbzEntry { name: string; index: number; }

// The page list of recently opened archives, so turning a page doesn't read the whole index again.
// An archive that changed on disk (other time or size) is read afresh.
const INDEX_CACHE_MAX = 40;
const indexCache = new Map<string, { mtimeMs: number; size: number; pages: Entry[] }>();

async function pageIndex(cbzPath: string): Promise<Entry[]> {
  const st = await fs.promises.stat(cbzPath);
  const hit = indexCache.get(cbzPath);
  indexCache.delete(cbzPath);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    indexCache.set(cbzPath, hit); // most recently used goes last
    return hit.pages;
  }
  const pages = await readPageIndex(cbzPath);
  indexCache.set(cbzPath, { mtimeMs: st.mtimeMs, size: st.size, pages });
  if (indexCache.size > INDEX_CACHE_MAX) indexCache.delete(indexCache.keys().next().value!);
  return pages;
}

function readPageIndex(cbzPath: string): Promise<Entry[]> {
  return new Promise((resolve, reject) => {
    yauzl.open(cbzPath, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(err || new Error("zip open failed"));
      const entries: Entry[] = [];
      let truncated = false;
      zip.on("error", reject);
      zip.on("entry", (entry: Entry) => {
        if (entries.length >= MAX_ENTRIES_PER_CBZ) {
          if (!truncated) {
            truncated = true;
            console.warn(`[cbz] entry list truncated at ${MAX_ENTRIES_PER_CBZ} for ${cbzPath}`);
          }
          zip.readEntry();
          return;
        }
        if (!entry.fileName.endsWith("/") && IMG_EXT.test(entry.fileName) && isSafeEntryName(entry.fileName)) {
          entries.push(entry);
        }
        zip.readEntry();
      });
      zip.on("end", () => {
        entries.sort((a, b) => naturalCompare(a.fileName, b.fileName));
        resolve(entries);
      });
      zip.readEntry();
    });
  });
}

// Returns sorted image entries inside a CBZ (read-only).
export async function listCbzImages(cbzPath: string): Promise<CbzEntry[]> {
  return (await pageIndex(cbzPath)).map((e, index) => ({ name: e.fileName, index }));
}

// Reads a single image (by index in the sorted list) from a CBZ.
export async function streamCbzImage(cbzPath: string, pageNumber: number): Promise<{ buffer: Buffer; name: string }> {
  const pages = await pageIndex(cbzPath);
  if (pageNumber < 0 || pageNumber >= pages.length) {
    throw new Error("Page out of range");
  }
  const entry = pages[pageNumber];

  return new Promise((resolve, reject) => {
    // yauzl only closes the file by itself after reading the whole index, so this closes it.
    yauzl.open(cbzPath, { lazyEntries: true, autoClose: false }, (err, zip: ZipFile | undefined) => {
      if (err || !zip) return reject(err || new Error("zip open failed"));
      const fail = (e: Error) => { zip.close(); reject(e); };
      zip.on("error", fail);
      zip.openReadStream(entry, (e, stream) => {
        if (e || !stream) return fail(e || new Error("read stream failed"));
        const chunks: Buffer[] = [];
        let total = 0;
        let aborted = false;
        stream.on("data", (c: Buffer) => {
          if (aborted) return;
          total += c.length;
          if (total > MAX_DECOMPRESSED_BYTES) {
            aborted = true;
            stream.destroy();
            fail(new Error(`CBZ page exceeds ${MAX_DECOMPRESSED_BYTES} bytes`));
            return;
          }
          chunks.push(c);
        });
        stream.on("end", () => {
          if (aborted) return;
          zip.close();
          resolve({ buffer: Buffer.concat(chunks), name: entry.fileName });
        });
        stream.on("error", (er) => { if (!aborted) { aborted = true; fail(er); } });
      });
    });
  });
}

export function countCbzPages(cbzPath: string): Promise<number> {
  return listCbzImages(cbzPath).then((e) => e.length).catch(() => 0);
}

// Natural sort so "page 2" comes before "page 10".
export function naturalCompare(a: string, b: string): number {
  const ax: (string | number)[] = [];
  const bx: (string | number)[] = [];
  a.replace(/(\d+)|(\D+)/g, (_, n, s) => { ax.push(n ? parseInt(n, 10) : s.toLowerCase()); return ""; });
  b.replace(/(\d+)|(\D+)/g, (_, n, s) => { bx.push(n ? parseInt(n, 10) : s.toLowerCase()); return ""; });
  while (ax.length && bx.length) {
    const av = ax.shift()!;
    const bv = bx.shift()!;
    if (av === bv) continue;
    return av > bv ? 1 : -1;
  }
  return ax.length - bx.length;
}


// ── Helpers for importing files people upload or that sources hand over whole ──

/** Packs image files from disk into a CBZ, page order = the order given. Streams, so a big volume isn't held in memory. */
export async function writeCbzFromFiles(
  filePath: string,
  images: string[],
  comicInfoXml?: string,
): Promise<void> {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.part`;
  await new Promise<void>((resolve, reject) => {
    const out = fs.createWriteStream(tmpPath);
    const archive = new ZipArchive({ zlib: { level: 0 } });
    out.on("close", () => resolve());
    out.on("error", reject);
    archive.on("error", reject);
    archive.pipe(out);
    const pad = Math.max(3, String(images.length).length);
    images.forEach((img, i) => {
      const head = Buffer.alloc(12);
      const fd = fs.openSync(img, "r");
      try { fs.readSync(fd, head, 0, 12, 0); } finally { fs.closeSync(fd); }
      archive.file(img, { name: `${String(i + 1).padStart(pad, "0")}${sniffImageExt(head)}` });
    });
    if (comicInfoXml) archive.append(comicInfoXml, { name: "ComicInfo.xml" });
    archive.finalize();
  });
  await fs.promises.rename(tmpPath, filePath);
}

export interface ZipFileEntry { name: string; size: number; }

/** Every file in a zip (folders left out), with its unpacked size. Unsafe names are dropped. */
export function listZipEntries(zipPath: string, maxEntries = 20_000): Promise<ZipFileEntry[]> {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(err || new Error("That isn't a readable zip file"));
      const out: ZipFileEntry[] = [];
      zip.on("error", reject);
      zip.on("entry", (e: Entry) => {
        if (out.length >= maxEntries) { zip.close(); return reject(new Error(`The archive has more than ${maxEntries} files`)); }
        if (!e.fileName.endsWith("/") && isSafeEntryName(e.fileName)) out.push({ name: e.fileName, size: e.uncompressedSize });
        zip.readEntry();
      });
      zip.on("end", () => resolve(out));
      zip.readEntry();
    });
  });
}

/**
 * Unpacks the chosen entries into destDir under flat, safe names (folders become "a__b.jpg").
 * Stops with an error past maxEntryBytes for one file or maxTotalBytes in all, whatever the
 * zip's headers claim, so a zip bomb can't fill the disk.
 */
export function extractZipEntries(
  zipPath: string,
  want: (name: string) => boolean,
  destDir: string,
  limits: { maxEntryBytes: number; maxTotalBytes: number },
): Promise<{ name: string; file: string }[]> {
  fs.mkdirSync(destDir, { recursive: true });
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(err || new Error("That isn't a readable zip file"));
      const out: { name: string; file: string }[] = [];
      let total = 0;
      let failed = false;
      const fail = (e: Error) => { if (!failed) { failed = true; zip.close(); reject(e); } };
      zip.on("error", fail);
      zip.on("entry", (e: Entry) => {
        if (e.fileName.endsWith("/") || !isSafeEntryName(e.fileName) || !want(e.fileName)) { zip.readEntry(); return; }
        const flat = `${String(out.length).padStart(5, "0")}_${e.fileName.replace(/[\\/]+/g, "__").replace(/[^\w.\- ]/g, "_")}`.slice(0, 180);
        const file = path.join(destDir, flat);
        zip.openReadStream(e, (e2, stream) => {
          if (e2 || !stream) return fail(e2 || new Error("Couldn't read a file in the archive"));
          let n = 0;
          // One pipeline with a byte-counting step: it handles back-pressure properly, which a
          // "data" listener next to pipe() doesn't (the stream stalled mid-file on big packs).
          const guard = new Transform({
            transform(c: Buffer, _enc, cb) {
              n += c.length;
              total += c.length;
              if (n > limits.maxEntryBytes || total > limits.maxTotalBytes) cb(new Error("The archive unpacks to more than is allowed (possible zip bomb)"));
              else cb(null, c);
            },
          });
          pipeline(stream, guard, fs.createWriteStream(file)).then(() => {
            if (failed) return;
            out.push({ name: e.fileName, file });
            zip.readEntry();
          }, (x: Error) => fail(x));
        });
      });
      zip.on("end", () => { if (!failed) resolve(out); });
      zip.readEntry();
    });
  });
}
