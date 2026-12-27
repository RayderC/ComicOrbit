// GetComics: comic issues, packs and collections as whole files (ZIP/CBZ/CBR), no page scraping.
// A series is either one post, or a tag page (e.g. /tag/saga/) that lists every issue, which is how
// "check for new chapters" finds new issues.
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { getSiteConfig } from "../../db";
import { getText, sourceFetch, BROWSER_UA } from "../../sourceFetch";
import { safeDownloadToFile, isSafeExternalUrlResolved } from "../../safeUrl";
import { slugify } from "../../url";
import { guessChapterNumber } from "../../chapterNumber";
import { workRoot } from "../../importMedia";
import { parseGcList, parseGcPost, gcDownloadPlan, gcBaseTitle, gcIssueRange, gcChaptersFromPosts, gcVolumesOf, isBotWall, type GcVolume } from "./parsers";
import type { ChapterPayload, ChapterRef, ProgressFn, SearchResult, SeriesMetadata, Source } from "./types";

const MAX_FILE = 8 * 1024 * 1024 * 1024;
const MAX_LIST_PAGES = 40;

export function gcBase(): string {
  const d = (getSiteConfig().GETCOMICS_DOMAIN || "getcomics.org").trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  return `https://${d}`;
}

const isListUrl = (url: string) => /\/(tag|cat)\/[^/]+/.test(new URL(url).pathname);

// GetComics puts up a short-lived bot check (or a 429/5xx) when it sees many requests close together,
// and now and then a page errors once. Both clear by themselves, so wait and try again before giving up.
const BUSY_WAITS_MS = [5_000, 15_000, 30_000];

async function page(url: string, signal?: AbortSignal): Promise<string> {
  let { status, text } = await getText(url, { signal, timeoutMs: 30_000 });
  for (const wait of BUSY_WAITS_MS) {
    if (!isBotWall(text) && status !== 429 && status < 500) break;
    await new Promise((r, j) => {
      const t = setTimeout(r, wait);
      signal?.addEventListener("abort", () => { clearTimeout(t); j(signal.reason); }, { once: true });
    });
    ({ status, text } = await getText(url, { signal, timeoutMs: 30_000 }));
  }
  if (isBotWall(text) || status === 429) throw new Error("GetComics answered with a bot check. Try again later, or turn on the download proxy.");
  if (status === 404) throw new Error("GetComics says that page doesn't exist any more");
  if (status >= 400) throw new Error(`GetComics returned ${status}`);
  return text;
}

/** Every post on a tag/category listing, following "older posts" links. */
async function listAll(url: string, signal?: AbortSignal) {
  const posts: { url: string; title: string }[] = [];
  let next: string | undefined = url;
  const seen = new Set<string>();
  for (let i = 0; next && i < MAX_LIST_PAGES && !seen.has(next); i++) {
    seen.add(next);
    const r = parseGcList(await page(next, signal));
    posts.push(...r.posts);
    next = r.nextPage;
  }
  return posts;
}

/** Follows a /dls/ link one hop to see where it really goes, and turns Pixeldrain pages into file links. */
export async function resolveDownload(url: string, signal?: AbortSignal): Promise<string> {
  let u = url;
  if (/\/dls\//.test(u)) {
    if (!(await isSafeExternalUrlResolved(u))) throw new Error("disallowed url");
    const hop = async () => {
      const r = await sourceFetch(u, { headers: { "User-Agent": BROWSER_UA, Referer: gcBase() + "/" }, redirect: "manual", signal });
      await r.body?.cancel();
      return r;
    };
    let res = await hop();
    // Too many requests close together: wait it out (it clears in seconds) rather than fail the issue.
    for (const wait of BUSY_WAITS_MS) {
      if (res.status !== 429 && res.status < 500) break;
      await new Promise((r) => setTimeout(r, Math.min(60_000, Number(res.headers.get("retry-after")) * 1000 || wait)));
      if (signal?.aborted) throw signal.reason;
      res = await hop();
    }
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) u = new URL(loc, u).toString();
    else if (!res.ok) throw new Error(`download link returned ${res.status}`);
  }
  const pd = u.match(/^https:\/\/pixeldrain\.[a-z]+\/u\/([A-Za-z0-9]+)/);
  if (pd) u = `https://pixeldrain.com/api/file/${pd[1]}?download`;
  return u;
}

/**
 * Volumes of a series found by searching the site. A series' own tag page can leave some out (the tag for
 * "Secret Wars - Battleworld Omnibus" lists only Vol. 3), and only a search turns up the rest.
 */
export async function findVolumes(seriesTitle: string): Promise<GcVolume[]> {
  const first = parseGcList(await page(`${gcBase()}/?s=${encodeURIComponent(gcBaseTitle(seriesTitle))}`));
  const posts = [...first.posts];
  if (first.nextPage) posts.push(...parseGcList(await page(first.nextPage)).posts);
  return gcVolumesOf(posts, seriesTitle);
}

export const getcomicsSource: Source = {
  id: "getcomics",
  type: "comic",
  label: "GetComics",
  checksForNew: true,

  async search(query: string): Promise<SearchResult[]> {
    const base = gcBase();
    const { posts } = parseGcList(await page(`${base}/?s=${encodeURIComponent(query)}`));
    return posts.map((p) => {
      // The series tag, if the post has one: its slug is the post's base title, slugified.
      const baseTitle = gcBaseTitle(p.title);
      const slug = p.tags.find((t) => t === slugify(baseTitle));
      return {
        source: "getcomics",
        type: "comic" as const,
        title: p.title,
        url: p.url,
        cover: p.cover,
        description: p.excerpt,
        status: "unknown" as const,
        tags: p.category ? [p.category] : [],
        chapters_hint: [p.size, p.year].filter(Boolean).join(" · ") || undefined,
        series_url: slug ? `${base}/tag/${slug}/` : undefined,
        series_title: slug ? baseTitle : undefined,
      };
    });
  },

  async getMetadata(url: string): Promise<SeriesMetadata> {
    if (isListUrl(url)) {
      const posts = await listAll(url);
      if (posts.length === 0) throw new Error("No posts on that GetComics page");
      // The oldest post usually has the series' own description and first cover.
      const first = parseGcPost(await page(posts[posts.length - 1].url));
      return {
        title: gcBaseTitle(first.title),
        description: first.description,
        cover: first.cover,
        status: "unknown",
        tags: first.category ? [first.category] : [],
        oneShot: false,
      };
    }
    const p = parseGcPost(await page(url));
    return {
      title: p.title,
      description: p.description,
      cover: p.cover,
      status: "unknown",
      tags: p.category ? [p.category] : [],
      oneShot: false,
    };
  },

  async listChapters(url: string): Promise<ChapterRef[]> {
    if (isListUrl(url)) {
      const posts = await listAll(url);
      const tagName = gcBaseTitle(posts[posts.length - 1]?.title ?? "");
      return gcChaptersFromPosts(posts, tagName).map((c) => ({ externalId: c.url, number: c.number, title: c.title }));
    }
    const p = parseGcPost(await page(url));
    const n = gcIssueRange(p.title)?.[0] ?? guessChapterNumber(p.title.replace(/\((?:[^)]*)\)/g, " "), gcBaseTitle(p.title));
    // No issue or volume number anywhere in the name: the post is a book of its own.
    return [{ externalId: url, number: n ?? 1, title: p.title, book: n == null }];
  },

  async fetchChapter(ref: ChapterRef, onProgress: ProgressFn, signal?: AbortSignal): Promise<ChapterPayload> {
    const post = parseGcPost(await page(ref.externalId, signal));
    if (post.downloads.length === 0) {
      return { kind: "unsupported_host", host: "GetComics (no direct download on this post)", url: ref.externalId };
    }
    // Parts to fetch, each with its links in the order to try them (see gcDownloadPlan).
    const groups = gcDownloadPlan(post);
    const dir = path.join(workRoot(), `dl-${crypto.randomUUID()}`);
    fs.mkdirSync(dir, { recursive: true });
    const files: { file: string; name: string }[] = [];
    try {
      for (let g = 0; g < groups.length; g++) {
        let lastErr: Error | null = null;
        for (const link of groups[g]) {
          const dest = path.join(dir, `part-${g}`);
          try {
            const real = await resolveDownload(link.url, signal);
            const r = await safeDownloadToFile(real, dest, {
              maxBytes: MAX_FILE,
              signal,
              headers: { "User-Agent": BROWSER_UA, Referer: gcBase() + "/" },
              onProgress: (got, total) => { if (total) onProgress((g + got / total), groups.length); },
              fetchImpl: sourceFetch,
            });
            if (r.contentType.startsWith("text/html")) throw new Error(`${link.label} gave a web page, not a file`);
            files.push({ file: dest, name: r.fileName || `${post.title}.cbz` });
            lastErr = null;
            break;
          } catch (e) {
            if ((e as { name?: string }).name === "AbortError" || signal?.aborted) throw e;
            lastErr = e as Error;
            console.warn(`[getcomics] ${link.label} failed for ${ref.externalId}:`, lastErr.message);
          }
        }
        if (lastErr) throw new Error(`Download failed: ${lastErr.message}`);
      }
      return { kind: "files", dir, files };
    } catch (e) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw e;
    }
  },
};
