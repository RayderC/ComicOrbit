// AniDream (anidream.to): a manga reader that carries series MangaFreak is missing chapters of.
// Read like MangaFreak: its normal pages, no account and no private calls.
//  - Search: AniList's public search, kept to what AniDream has (anidream.to/manga/<AniList id>
//    redirects to the series when it's there, and 404s when it isn't).
//  - Series page (/manga/<id>): details in the page's embedded data.
//  - Chapter list and pages: the reader page (/read?id=<id>&n=<chapter>) embeds the whole chapter
//    list and that chapter's page images, served from img.anidream.to.
import pLimit from "p-limit";
import { getSiteConfig } from "../../db";
import { isSafeExternalUrl } from "../../safeUrl";
import { BROWSER_UA, sourceFetch } from "../../sourceFetch";
import type { ChapterPayload, ChapterRef, ProgressFn, SearchResult, SeriesMetadata, Source } from "./types";

const MAX_PAGE_BYTES = 50 * 1024 * 1024;
const HTML = { "User-Agent": BROWSER_UA, Accept: "text/html,application/xhtml+xml" };

export function anidreamBase(): string {
  const d = (getSiteConfig().ANIDREAM_DOMAIN || "anidream.to").trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  return `https://${d || "anidream.to"}`;
}

// ── Parsing the data the pages embed (a JavaScript object literal, not JSON) ──

/** A JavaScript string literal's contents (without quotes) as text. */
export function jsString(raw: string): string {
  const fixed = raw
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => `\\u00${h}`)
    .replace(/\\'/g, "'")
    .replace(/\\([^"\\/bfnrtu])/g, "$1");
  try { return JSON.parse(`"${fixed}"`); } catch { return raw; }
}

const STR = `"((?:[^"\\\\]|\\\\.)*)"`;

/** The series id ("u3xmm2uz") and AniList id from a series or reader page. */
export function parseIds(html: string): { id: string; anilistId: number } | null {
  const m = html.match(/id:"([a-z0-9]{6,12})",anilist_id:(\d+)/);
  return m ? { id: m[1], anilistId: Number(m[2]) } : null;
}

export function parseSeriesPage(html: string): SeriesMetadata & { id: string; anilistId: number; chaptersTotal: number | null } {
  const ids = parseIds(html);
  if (!ids) throw new Error("AniDream's page didn't have the series details (the site may have changed)");
  // The series' own object starts at its id; read fields from there.
  const at = html.indexOf(`id:"${ids.id}",anilist_id:`);
  const body = html.slice(at, at + 20000);
  const field = (name: string) => body.match(new RegExp(`[,{]${name}:${STR}`))?.[1];
  const titleBlock = body.match(/title:\$R\[\d+\]=\{([^}]*)\}/)?.[1] ?? "";
  const t = (k: string) => titleBlock.match(new RegExp(`${k}:${STR}`))?.[1];
  const title = jsString(t("english") || t("romaji") || t("native") || "");
  const genres = [...(body.match(/genres:\$R\[\d+\]=\[([^\]]*)\]/)?.[1] ?? "").matchAll(new RegExp(STR, "g"))].map((m) => jsString(m[1]));
  const cover = body.match(/cover_image:\$R\[\d+\]=\{[^}]*?(?:extra_large|large):"([^"]+)"/)?.[1];
  const status = field("status") ?? "";
  const description = jsString(field("description") ?? "")
    .replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").replace(/\n{3,}/g, "\n\n").trim();
  const total = body.match(/chapters_total:(\d+)/)?.[1];
  const format = field("format") ?? "";
  return {
    id: ids.id,
    anilistId: ids.anilistId,
    title: title || "Untitled",
    description,
    cover: cover && isSafeExternalUrl(cover) ? cover : undefined,
    status: status === "FINISHED" ? "completed" : status === "RELEASING" ? "ongoing" : status === "HIATUS" ? "hiatus" : "unknown",
    tags: genres,
    oneShot: format === "ONE_SHOT",
    chaptersTotal: total ? Number(total) : null,
  };
}

/** Every chapter the reader page lists: number and name. */
export function parseChapterList(html: string): { number: number; name: string }[] {
  const seen = new Map<number, string>();
  const re = new RegExp(`slug:"[^"]*",number:(-?[0-9.]+),name:(?:${STR}|null)`, "g");
  for (const m of html.matchAll(re)) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && !seen.has(n)) seen.set(n, m[2] ? jsString(m[2]) : "");
  }
  return [...seen].map(([number, name]) => ({ number, name })).sort((a, b) => a.number - b.number);
}

/** This chapter's page images, in page order. */
export function parsePageImages(html: string): string[] {
  const pages = new Map<number, string>();
  for (const m of html.matchAll(/\{img:"([^"]+)",page:(\d+)\}/g)) {
    const url = jsString(m[1]);
    const n = Number(m[2]);
    if (!pages.has(n) && /^https:\/\//.test(url) && isSafeExternalUrl(url)) pages.set(n, url);
  }
  return [...pages].sort((a, b) => a[0] - b[0]).map(([, u]) => u);
}

/** Names like "Kapitel 3" or "Chapter 3" just repeat the number; keep only real titles. */
function chapterTitle(name: string, n: number): string | undefined {
  const plain = name.trim();
  if (!plain || new RegExp(`^(chapter|kapitel|ch\\.?|cap[ií]tulo|chapitre)\\s*${String(n).replace(".", "\\.")}$`, "i").test(plain)) return undefined;
  return plain.replace(/^(chapter|ch\.?)\s*[\d.]+\s*[:\-–]\s*/i, "") || undefined;
}

// ── Network ──

async function getHtml(url: string, signal?: AbortSignal, okStatuses: number[] = []): Promise<{ html: string; url: string; status: number }> {
  let last: unknown;
  for (let i = 0; i < 3; i++) {
    try {
      const s = AbortSignal.timeout(30_000);
      const r = await sourceFetch(url, { headers: HTML, signal: signal ? AbortSignal.any([signal, s]) : s });
      if (r.ok || okStatuses.includes(r.status)) return { html: await r.text(), url: r.url || url, status: r.status };
      if (r.status === 404) throw Object.assign(new Error("AniDream doesn't have that"), { notFound: true });
      last = new Error(`AniDream answered ${r.status}`);
    } catch (e) {
      if ((e as { name?: string }).name === "AbortError" && signal?.aborted) throw e;
      if ((e as { notFound?: boolean }).notFound) throw e;
      last = e;
    }
    await new Promise((res) => setTimeout(res, 1000 * 2 ** i));
  }
  throw last instanceof Error ? last : new Error("AniDream didn't answer");
}

/** The series' AniDream id from any URL we store: /manga/<id> or /manga/<AniList id>. */
async function seriesPage(url: string, signal?: AbortSignal) {
  const key = url.match(/\/manga\/([A-Za-z0-9]+)/)?.[1];
  if (!key) throw new Error(`Not an AniDream series link: ${url}`);
  const { html } = await getHtml(`${anidreamBase()}/manga/${key}`, signal);
  return parseSeriesPage(html);
}

const readerUrl = (id: string, n: number) => `${anidreamBase()}/read?id=${encodeURIComponent(id)}&n=${n}`;

async function anilistSearch(query: string): Promise<{ id: number; title: string; cover?: string; description: string; status: string; genres: string[]; chapters: number | null; format: string }[]> {
  const r = await fetch("https://graphql.anilist.co", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      query: `query($q:String){Page(perPage:15){media(search:$q,type:MANGA,format_not:NOVEL,sort:SEARCH_MATCH){id format status chapters genres description(asHtml:false) title{english romaji} coverImage{large}}}}`,
      variables: { q: query },
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!r.ok) throw new Error(`AniList search answered ${r.status}`);
  const d = await r.json() as { data?: { Page?: { media?: Array<{ id: number; format: string; status: string; chapters: number | null; genres: string[]; description: string | null; title: { english: string | null; romaji: string | null }; coverImage: { large?: string } }> } } };
  return (d.data?.Page?.media ?? []).map((m) => ({
    id: m.id, format: m.format, status: m.status, chapters: m.chapters, genres: m.genres ?? [],
    title: m.title.english || m.title.romaji || "Untitled",
    cover: m.coverImage?.large,
    description: (m.description ?? "").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").trim(),
  }));
}

export const anidreamSource: Source = {
  id: "anidream",
  type: "manga",
  label: "AniDream",

  async search(query) {
    const found = await anilistSearch(query);
    // Keep only what AniDream has: its /manga/<AniList id> redirects to the series, or 404s.
    const limit = pLimit(5);
    const checked = await Promise.all(found.map((m) => limit(async () => {
      try {
        const r = await sourceFetch(`${anidreamBase()}/manga/${m.id}`, { method: "HEAD", headers: HTML, redirect: "manual", signal: AbortSignal.timeout(15_000) });
        const loc = r.headers.get("location") || "";
        const id = loc.match(/\/manga\/([a-z0-9]{6,12})/)?.[1];
        return r.status >= 300 && r.status < 400 && id ? { m, id } : r.ok ? { m, id: String(m.id) } : null;
      } catch { return null; }
    })));
    return checked.filter((x): x is { m: (typeof found)[number]; id: string } => !!x).map(({ m, id }): SearchResult => ({
      source: "anidream",
      type: "manga",
      title: m.title,
      url: `${anidreamBase()}/manga/${id}`,
      cover: m.cover,
      description: m.description.slice(0, 400),
      status: m.status === "FINISHED" ? "completed" : m.status === "RELEASING" ? "ongoing" : m.status === "HIATUS" ? "hiatus" : "unknown",
      tags: m.genres,
      chapters_hint: m.chapters ? `${m.chapters} chapters` : m.format === "ONE_SHOT" ? "One-shot" : undefined,
    }));
  },

  async getMetadata(url) {
    const s = await seriesPage(url);
    return { title: s.title, description: s.description, cover: s.cover, status: s.status, tags: s.tags, oneShot: s.oneShot };
  },

  async listChapters(url) {
    const s = await seriesPage(url);
    // Any reader page lists every chapter, even one for a chapter that isn't there (a 404).
    const { html } = await getHtml(readerUrl(s.id, 0), undefined, [404]);
    const list = parseChapterList(html);
    if (list.length === 0 && (s.chaptersTotal ?? 0) > 0) throw new Error("AniDream's reader page didn't list the chapters (the site may have changed)");
    return list.map((c): ChapterRef => ({ externalId: readerUrl(s.id, c.number), number: c.number, title: chapterTitle(c.name, c.number) }));
  },

  async fetchChapter(ref: ChapterRef, onProgress: ProgressFn, signal?: AbortSignal): Promise<ChapterPayload> {
    if (!ref.externalId.startsWith(`${anidreamBase()}/read?`) && !/^https:\/\/[^/]+\/read\?id=/.test(ref.externalId)) {
      throw new Error(`Not an AniDream chapter link: ${ref.externalId}`);
    }
    const { html } = await getHtml(ref.externalId, signal);
    const urls = parsePageImages(html);
    if (urls.length === 0) throw new Error(`AniDream has no pages for chapter ${ref.number}`);

    const images: Buffer[] = new Array(urls.length);
    const limit = pLimit(5);
    let done = 0;
    await Promise.all(urls.map((u, i) => limit(async () => {
      let last: unknown;
      for (let a = 0; a < 4; a++) {
        try {
          const t = AbortSignal.timeout(45_000);
          const r = await sourceFetch(u, { headers: { "User-Agent": BROWSER_UA, Accept: "image/*", Referer: `${anidreamBase()}/` }, signal: signal ? AbortSignal.any([signal, t]) : t });
          if (!r.ok) throw new Error(`page ${i + 1}: HTTP ${r.status}`);
          if (!(r.headers.get("content-type") || "").startsWith("image/")) throw new Error(`page ${i + 1} isn't an image`);
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.length > MAX_PAGE_BYTES) throw new Error(`Page ${i + 1} is too large`);
          images[i] = buf;
          onProgress(++done, urls.length);
          return;
        } catch (e) {
          if (signal?.aborted) throw e;
          last = e;
          await new Promise((res) => setTimeout(res, 1000 * 2 ** a));
        }
      }
      throw last instanceof Error ? last : new Error(`page ${i + 1} failed`);
    })));
    return { kind: "images", images };
  },
};
