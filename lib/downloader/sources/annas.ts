// Anna's Archive. Its search pages sit behind DDoS-Guard for scripts, and its own free downloads have a
// countdown and a bot check, so without a membership this goes the way Anna's itself links to:
//   search  Anna's (directly, or through FlareSolverr if one is set) → else Library Genesis' comics section
//   files   a member key → Anna's fast_download API; otherwise each Libgen mirror in turn (ads.php → get.php)
// Every file is checked against its md5 before it's used.
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { getSiteConfig } from "../../db";
import { getText, sourceFetch, BROWSER_UA } from "../../sourceFetch";
import { safeDownloadToFile, isSafeExternalUrlResolved } from "../../safeUrl";
import { guessChapterNumber } from "../../chapterNumber";
import { workRoot } from "../../importMedia";
import { parseAnnasSearch, parseLibgenSearch, type LgHit, parseLibgenAds, isBotWall } from "./parsers";
import type { ChapterPayload, ChapterRef, ProgressFn, SearchResult, SeriesMetadata, Source } from "./types";

const MAX_FILE = 8 * 1024 * 1024 * 1024;
const COMIC_EXT = new Set(["cbz", "cbr", "zip", "rar", "pdf"]);

const host = (v: string) => v.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");

export function annasConfig() {
  const c = getSiteConfig();
  return {
    domain: host(c.ANNAS_DOMAIN || "annas-archive.gl"),
    mirrors: (c.LIBGEN_MIRRORS || "libgen.li,libgen.gl,libgen.vg,libgen.la,libgen.bz").split(/[\s,]+/).map(host).filter(Boolean),
    memberKey: (c.ANNAS_MEMBER_KEY || "").trim(),
    flaresolverr: (c.FLARESOLVERR_URL || "").trim().replace(/\/+$/, ""),
  };
}

/**
 * A result's address: Anna's page for the file, with its title riding along for numbering, and other
 * copies of the same thing (another scan of the same issue) to fall back on if this one can't be had.
 */
export function annasUrl(domain: string, md5: string, title: string, ext?: string, alts: string[] = []): string {
  const h = new URLSearchParams({ t: title.slice(0, 200), ...(ext ? { e: ext } : {}), ...(alts.length ? { a: alts.slice(0, 5).join(",") } : {}) });
  return `https://${domain}/md5/${md5}#${h.toString()}`;
}

export function parseAnnasUrl(url: string): { md5: string; title: string; ext: string; alts: string[] } {
  const u = new URL(url);
  const md5 = u.pathname.match(/\/md5\/([0-9a-f]{32})/i)?.[1]?.toLowerCase();
  if (!md5) throw new Error("That isn't an Anna's Archive file link");
  const h = new URLSearchParams(u.hash.replace(/^#/, ""));
  const alts = (h.get("a") || "").split(",").map((x) => x.trim().toLowerCase()).filter((x) => /^[0-9a-f]{32}$/.test(x) && x !== md5);
  return { md5, title: h.get("t") || md5, ext: h.get("e") || "", alts };
}

/** Pauses between full passes over the mirrors. */
export const RETRY_ROUNDS_MS = [60_000, 180_000];

const sameThing = (h: { title: string; series?: string; year?: string }) =>
  [h.title, h.series ?? "", h.year ?? ""].join("|").toLowerCase().replace(/[^a-z0-9|]+/g, "");

/**
 * Libgen's title field is sometimes just "#2" or an ISBN. Then the file name (which carries the series)
 * is the better title, minus scan-group noise in brackets.
 */
export function lgDisplayTitle(h: { title: string; series?: string; fileName?: string }): string {
  const weak = !/[a-z]{3}/i.test(h.title.replace(/\b(?:isbn|vol|no)\b/gi, "")) || /^\d{9,13}\b/.test(h.title.trim());
  if (!weak) return h.title;
  const fromFile = (h.fileName ?? "").replace(/\s*\([^)]*\)|\s*\[[^\]]*\]/g, "").replace(/\s+/g, " ").trim();
  if (/[a-z]{3}/i.test(fromFile)) return fromFile.slice(0, 160);
  return h.series ? `${h.series} ${h.title}`.trim() : h.title;
}

/** For each hit, the md5s of the other hits that are the same thing (other scans or formats of it). */
function alternatesOf<T extends { md5: string; title: string; series?: string; year?: string }>(hits: T[]): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const h of hits) {
    const k = sameThing(h);
    groups.set(k, [...(groups.get(k) ?? []), h.md5]);
  }
  const out = new Map<string, string[]>();
  for (const h of hits) out.set(h.md5, (groups.get(sameThing(h)) ?? []).filter((m) => m !== h.md5));
  return out;
}

/** Anna's search page through FlareSolverr, which runs a real browser and so gets past the bot check. */
async function viaFlareSolverr(endpoint: string, url: string): Promise<string> {
  const res = await fetch(`${endpoint}/v1`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cmd: "request.get", url, maxTimeout: 60_000 }),
    signal: AbortSignal.timeout(75_000),
  });
  const j = (await res.json()) as { status?: string; message?: string; solution?: { response?: string } };
  if (j.status !== "ok" || !j.solution?.response) throw new Error(`FlareSolverr: ${j.message || res.status}`);
  return j.solution.response;
}

async function searchAnnas(q: string, cfg: ReturnType<typeof annasConfig>): Promise<SearchResult[]> {
  const url = `https://${cfg.domain}/search?q=${encodeURIComponent(q)}&content=book_comic`;
  let html = "";
  try {
    // Without FlareSolverr this is nearly always the bot wall, so don't wait long for it.
    const r = await getText(url, { timeoutMs: cfg.flaresolverr ? 20_000 : 8_000 });
    html = r.status < 400 ? r.text : "";
  } catch { /* falls through */ }
  if ((!html || isBotWall(html)) && cfg.flaresolverr) html = await viaFlareSolverr(cfg.flaresolverr, url);
  if (!html || isBotWall(html)) throw new Error("bot wall");
  const hits = parseAnnasSearch(html).filter((h) => !h.ext || COMIC_EXT.has(h.ext));
  const alts = alternatesOf(hits);
  return hits
    .map((h) => ({
      source: "annas",
      type: "comic" as const,
      title: h.title,
      url: annasUrl(cfg.domain, h.md5, h.title, h.ext, alts.get(h.md5)),
      cover: h.cover,
      description: h.meta,
      status: "unknown" as const,
      tags: [],
      chapters_hint: [h.ext?.toUpperCase(), h.size].filter(Boolean).join(" · ") || undefined,
    }));
}

async function searchLibgen(q: string, cfg: ReturnType<typeof annasConfig>): Promise<SearchResult[]> {
  // Ask every mirror at once and take the first good answer: one is often slow or down, and asking
  // them one after another can use up the whole search time on a single dead mirror.
  const ask = async (m: string): Promise<LgHit[]> => {
    const url = `https://${m}/index.php?req=${encodeURIComponent(q)}&columns%5B%5D=t&columns%5B%5D=a&columns%5B%5D=s&objects%5B%5D=f&objects%5B%5D=e&objects%5B%5D=s&topics%5B%5D=c&res=50&filesuns=all`;
    const r = await getText(url, { timeoutMs: 35_000 });
    if (r.status >= 400 || isBotWall(r.text)) throw new Error(`${m} returned ${r.status}`);
    if (!/<table/i.test(r.text)) throw new Error(`${m} sent an unexpected page`);
    return parseLibgenSearch(r.text);
  };
  let all: LgHit[];
  try {
    all = await Promise.any(cfg.mirrors.map(ask));
  } catch (e) {
    const errs = (e as AggregateError).errors?.map((x: Error) => x.message) ?? [];
    throw new Error(`No Libgen mirror answered${errs.length ? ` (${errs.slice(0, 3).join("; ")})` : ""}`);
  }
  const hits = all.filter((h) => COMIC_EXT.has(h.ext));
  const alts = alternatesOf(hits);
  return hits.map((h) => ({
    source: "annas",
    type: "comic" as const,
    title: lgDisplayTitle(h),
    url: annasUrl(cfg.domain, h.md5, lgDisplayTitle(h), h.ext, alts.get(h.md5)),
    description: h.fileName,
    status: "unknown" as const,
    tags: [h.publisher, h.year].filter((x): x is string => !!x),
    chapters_hint: [h.ext.toUpperCase(), h.size, h.pages ? `${h.pages} pages` : ""].filter(Boolean).join(" · "),
    via: "via Libgen",
  }));
}

/** md5 of a file on disk. */
function md5File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("md5");
    fs.createReadStream(file).on("data", (c) => h.update(c)).on("end", () => resolve(h.digest("hex"))).on("error", reject);
  });
}

/** Candidate direct links for one file, best first. */
async function* fileLinks(md5: string, cfg: ReturnType<typeof annasConfig>, signal?: AbortSignal): AsyncGenerator<{ label: string; url: string }> {
  if (cfg.memberKey) {
    try {
      const r = await getText(`https://${cfg.domain}/dyn/api/fast_download.json?md5=${md5}&key=${encodeURIComponent(cfg.memberKey)}`, { signal, timeoutMs: 30_000 });
      const j = JSON.parse(r.text) as { download_url?: string | null; error?: string };
      if (j.download_url) yield { label: "Anna's fast download", url: j.download_url };
      else console.warn("[annas] fast_download:", j.error);
    } catch (e) {
      if (signal?.aborted) throw e;
      console.warn("[annas] fast_download failed:", (e as Error).message);
    }
  }
  for (const m of cfg.mirrors) {
    let keyed: string | null = null;
    try {
      const r = await getText(`https://${m}/ads.php?md5=${md5}`, { signal, timeoutMs: 25_000 });
      if (r.status < 400 && !isBotWall(r.text)) keyed = parseLibgenAds(r.text);
    } catch (e) {
      if (signal?.aborted) throw e;
    }
    if (keyed) yield { label: m, url: new URL(keyed, `https://${m}/`).toString() };
    yield { label: `${m} (direct)`, url: `https://${m}/get.php?md5=${md5}` };
  }
}

export const annasSource: Source = {
  id: "annas",
  type: "comic",
  label: "Anna's Archive",
  checksForNew: false,

  async search(query: string): Promise<SearchResult[]> {
    const cfg = annasConfig();
    try {
      const hits = await searchAnnas(query, cfg);
      if (hits.length) return hits;
    } catch { /* bot wall or down: Libgen has the same comics */ }
    return searchLibgen(query, cfg);
  },

  async getMetadata(url: string): Promise<SeriesMetadata> {
    const { title } = parseAnnasUrl(url);
    // Nothing more to learn without a membership; the description given when it was added stays.
    return { title, description: "", status: "unknown", tags: [], oneShot: false };
  },

  async listChapters(url: string): Promise<ChapterRef[]> {
    const { title } = parseAnnasUrl(url);
    return [{ externalId: url, number: guessChapterNumber(title) ?? 1, title }];
  },

  async fetchChapter(ref: ChapterRef, onProgress: ProgressFn, signal?: AbortSignal): Promise<ChapterPayload> {
    const { md5: first, title, ext, alts } = parseAnnasUrl(ref.externalId);
    const cfg = annasConfig();
    const dir = path.join(workRoot(), `dl-${crypto.randomUUID()}`);
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, "file");
    const tried: string[] = [];
    const giveUp = new Set<string>();
    try {
      // This copy first, then other copies of the same thing. Libgen's file server often refuses a file
      // (500) for a while and then serves it, so go round again after a pause before giving up.
      for (let round = 0; round < RETRY_ROUNDS_MS.length + 1; round++) {
      if (round > 0) {
        await new Promise((r, j) => {
          const t = setTimeout(r, RETRY_ROUNDS_MS[round - 1]);
          signal?.addEventListener("abort", () => { clearTimeout(t); j(signal.reason); }, { once: true });
        });
      }
      for (const md5 of [first, ...alts].filter((m) => !giveUp.has(m))) for await (const link of fileLinks(md5, cfg, signal)) {
        try {
          if (!(await isSafeExternalUrlResolved(link.url))) throw new Error("disallowed url");
          const r = await safeDownloadToFile(link.url, dest, {
            maxBytes: MAX_FILE,
            signal,
            idleMs: 90_000,
            headers: { "User-Agent": BROWSER_UA },
            onProgress: (got, total) => { if (total) onProgress(got, total); },
            fetchImpl: sourceFetch,
          });
          if (r.contentType.startsWith("text/html")) throw new Error("got a web page, not the file");
          const sum = await md5File(dest);
          if (sum !== md5) throw new Error(`the file's checksum doesn't match (${sum})`);
          const name = `${title}.${path.extname(r.fileName).slice(1) || ext || "cbz"}`;
          return { kind: "files", dir, files: [{ file: dest, name }] };
        } catch (e) {
          if (signal?.aborted) throw e;
          tried.push(`${md5.slice(0, 6)} ${link.label}: ${(e as Error).message}`);
          fs.rmSync(dest, { force: true });
          // A checksum mismatch or a too-big file won't get better by asking again.
          if (/checksum|too large/.test((e as Error).message)) giveUp.add(md5);
        }
      }
      }
      throw new Error(`Couldn't get this file${alts.length ? ` or the ${alts.length} other cop${alts.length === 1 ? "y" : "ies"} of it` : ""} from any mirror. Open https://${cfg.domain}/md5/${first} in a browser and put it in through Upload. (${tried.slice(-3).join("; ")})`);
    } catch (e) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw e;
    }
  },
};
