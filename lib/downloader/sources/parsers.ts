// Page parsers for the comic sources, kept apart from the network code so they can be tested against
// saved copies of the pages. When a site changes its layout, the tests in tests/parsers.test.mjs fail
// first, instead of downloads quietly finding nothing.
import * as cheerio from "cheerio";
import { bookTitle, guessChapterNumber, looksLikeCollection } from "../../chapterNumber";

const clean = (s: string) => s.replace(/\s+/g, " ").replace(/[–—]/g, "-").trim();

// ── GetComics ──

export interface GcPost {
  url: string;
  title: string;
  cover?: string;
  excerpt?: string;
  size?: string;
  year?: string;
  category?: string;
  /** Tag slugs from the article's classes, e.g. "batman-and-the-mad-monk". */
  tags: string[];
}

/** Articles on a search, tag or category page. */
export function parseGcList(html: string): { posts: GcPost[]; nextPage?: string } {
  const $ = cheerio.load(html);
  const posts: GcPost[] = [];
  $("article.post, article.type-post").each((_, el) => {
    const $el = $(el);
    const a = $el.find("h1.post-title a, h2.post-title a").first();
    const url = a.attr("href") || "";
    const title = clean(a.text());
    if (!url || !title) return;
    // The excerpt is a <p> holding a <p>, which HTML parsers split apart, so read the whole info block.
    const info = $el.find(".post-info").first().clone();
    info.find(".post-category, .post-title, .post-meta").remove();
    const excerptText = clean(info.text());
    const cls = ($el.attr("class") || "").split(/\s+/);
    posts.push({
      url,
      title,
      cover: $el.find(".post-header-image img").first().attr("src") || undefined,
      excerpt: excerptText.replace(/^Year\s*:.*?\|\s*Size\s*:\s*[\d.]+\s*[KMGT]?B\s*/i, "") || undefined,
      size: excerptText.match(/Size\s*:\s*([\d.]+\s*[KMGT]?B)/i)?.[1],
      year: excerptText.match(/Year\s*:\s*([\d-]+)/i)?.[1],
      category: clean($el.find(".post-category").first().text()) || undefined,
      tags: cls.filter((c) => c.startsWith("tag-")).map((c) => c.slice(4)),
    });
  });
  const next = $("a.pagination-older, a.next.page-numbers, .pagination a.next").first().attr("href");
  return { posts, nextPage: next || undefined };
}

export interface GcDownload { host: string; url: string; label: string; block: number; }
export interface GcBlock { title: string; size?: string; format?: string; }

export interface GcPostPage {
  title: string;
  cover?: string;
  description: string;
  tags: { name: string; slug: string; url: string }[];
  category?: string;
  /** Download links by host, best first. `block` says which release block on the page it belongs to. */
  downloads: GcDownload[];
  /** The release blocks ("X-Men #42 (Empire) · WebP · 61 MB"), in page order. */
  blocks: GcBlock[];
}

const HOST_RANK: Record<string, number> = { "DOWNLOAD NOW": 0, "MAIN SERVER": 0, PIXELDRAIN: 1 };

export function parseGcPost(html: string): GcPostPage {
  const $ = cheerio.load(html);
  const title = clean($("h1.post-title").first().text());
  const contents = $("section.post-contents").first();
  const description = clean(contents.find("p").filter((_, p) => $(p).text().length > 60).first().text())
    .replace(/^.{0,200}?\)\s*:\s*/, "");
  const cover = contents.find("img").first().attr("src") || $("meta[property='og:image']").attr("content") || undefined;
  const tags = $("a[rel='tag']").map((_, a) => {
    const url = $(a).attr("href") || "";
    return { name: clean($(a).text()), url, slug: url.match(/\/tag\/([^/]+)/)?.[1] || "" };
  }).get().filter((t) => t.slug);

  // Walk the post in order. A paragraph with "Size :" starts a release block; the buttons after it belong to it.
  const blocks: GcBlock[] = [];
  const downloads: GcDownload[] = [];
  const seen = new Set<string>();
  contents.find("p, a").each((_, el) => {
    const $el = $(el);
    if (el.tagName === "p") {
      const text = clean($el.text());
      const size = text.match(/Size\s*:\s*([\d.]+\s*[KMGT]?B)/i)?.[1];
      if (!size) return;
      blocks.push({
        title: clean($el.find("strong").first().text()) || title,
        size,
        format: text.match(/Image Format\s*:\s*([A-Za-z]+)/i)?.[1],
      });
      return;
    }
    const href = $el.attr("href") || "";
    const label = clean($el.attr("title") || $el.text()).toUpperCase();
    if (!href || seen.has(href)) return;
    if (!(label in HOST_RANK) && !(/getcomics\.[a-z]+\/dls\//.test(href) && label !== "READ ONLINE")) return;
    seen.add(href);
    downloads.push({ host: label in HOST_RANK ? label : "DOWNLOAD NOW", url: href, label, block: Math.max(0, blocks.length - 1) });
  });
  if (blocks.length === 0) blocks.push({ title });
  downloads.sort((a, b) => a.block - b.block || (HOST_RANK[a.host] ?? 9) - (HOST_RANK[b.host] ?? 9));
  return {
    title,
    cover,
    description,
    tags,
    category: clean($(".post-categories .post-category").first().text()) || undefined,
    downloads,
    blocks,
  };
}

/**
 * What to fetch from a post: a list of parts, each a list of links to try in order.
 * Blocks with the same title are versions of one release (WebP and JPG, two scan groups): one part,
 * JPG first, the others as spares. Blocks with different titles are separate parts: all of them.
 */
export function gcDownloadPlan(post: GcPostPage): GcDownload[][] {
  const used = post.blocks.map((b, i) => ({ b, i, links: post.downloads.filter((d) => d.block === i) })).filter((x) => x.links.length);
  const key = (t: string) => t.toLowerCase().replace(/\([^)]*\)/g, "").replace(/[^a-z0-9#]+/g, "");
  const groups = new Map<string, typeof used>();
  for (const u of used) groups.set(key(u.b.title), [...(groups.get(key(u.b.title)) ?? []), u]);
  return [...groups.values()].map((versions) => {
    const ordered = [...versions].sort((x, y) => Number(/webp/i.test(x.b.format ?? "")) - Number(/webp/i.test(y.b.format ?? "")) || x.i - y.i);
    return ordered.flatMap((v) => v.links);
  });
}

/** Tags every post on the site carries, which say nothing about the series. */
const GENERIC_TAGS = /^(dc|dc-comics|marvel|marvel-comics|image|image-comics|dark-horse|idw|boom|dynamite|valiant|non-0-day|0-day|request|weekly-pack|tpb|omnibus|graphic-novel|manga|indie|vertigo)$/;

/** "Batman and the Mad Monk #1 - 6 (2006-2007)" → "Batman and the Mad Monk". */
export function gcBaseTitle(title: string): string {
  return clean(title)
    .replace(/\((?:[^)]*)\)/g, " ")
    .replace(/\s#\s*\d.*$/, "")
    .replace(/\s(?:Vol\.?|Volume|Book|TPB)\b.*$/i, "")
    .replace(/\s+\d+(?:\s*-\s*\d+)?\s*$/, "")
    .replace(/\s*-\s*$/, "")
    .trim();
}

const norm = (s: string) => s.toLowerCase().replace(/&#?\w+;/g, "").replace(/[^a-z0-9]+/g, "");

/** The tag that is this post's series, if there is one: its page lists every issue. */
export function gcSeriesTag(post: { title: string; tags: { name: string; slug: string; url: string }[] }): { name: string; url: string } | null {
  const base = norm(gcBaseTitle(post.title));
  if (!base) return null;
  const candidates = post.tags.filter((t) => !GENERIC_TAGS.test(t.slug));
  const exact = candidates.find((t) => norm(t.name) === base);
  if (exact) return exact;
  // "Saga" posts are tagged "saga-image" and the like: a tag that starts with the series name.
  const close = candidates.filter((t) => norm(t.name).startsWith(base) || base.startsWith(norm(t.name)))
    .sort((a, b) => Math.abs(norm(a.name).length - base.length) - Math.abs(norm(b.name).length - base.length))[0];
  return close && norm(close.name).length >= Math.min(4, base.length) ? close : null;
}

/** "#1 - 6" → [1, 6]; "#12" → [12, 12]; nothing → null. */
export function gcIssueRange(title: string): [number, number] | null {
  const t = clean(title);
  const m = t.match(/#\s*(\d+(?:\.\d+)?)\s*(?:-\s*#?\s*(\d+(?:\.\d+)?))?/);
  if (!m) return null;
  const a = parseFloat(m[1]);
  const b = m[2] ? parseFloat(m[2]) : a;
  return [a, Math.max(a, b)];
}

export interface GcChapter { url: string; title: string; number: number; range?: [number, number]; collection: boolean; }

/**
 * Turns a series' posts into chapters: issues numbered by their "#", packs by their first issue,
 * single issues already inside a pack dropped. Collections (TPB, omnibus) only count when the
 * series has nothing but collections, since their volume numbers would clash with issue numbers.
 */
export function gcChaptersFromPosts(posts: { url: string; title: string }[], seriesName: string): GcChapter[] {
  const all: GcChapter[] = posts.map((p) => {
    const range = gcIssueRange(p.title) ?? undefined;
    const collection = looksLikeCollection(p.title) || (!range && /\b(vol(?:ume)?\.?|book)\s*\d/i.test(p.title));
    const n = range ? range[0] : guessChapterNumber(p.title.replace(/\((?:[^)]*)\)/g, " "), seriesName);
    return { url: p.url, title: clean(p.title), number: n ?? 0, range, collection };
  });
  const issues = all.filter((c) => !c.collection);
  let chosen = issues.length ? issues : all;
  // Packs first so their ranges can swallow the single issues they contain.
  const packs = chosen.filter((c) => c.range && c.range[1] > c.range[0]);
  chosen = chosen.filter((c) => !(c.range && c.range[0] === c.range[1] && packs.some((p) => p !== c && p.range![0] <= c.number && c.number <= p.range![1])));
  const byNumber = new Map<number, GcChapter>();
  for (const c of chosen) {
    const had = byNumber.get(c.number);
    // Same number twice: keep the wider pack, else the first (newest) post.
    if (!had || ((c.range?.[1] ?? 0) - (c.range?.[0] ?? 0) > (had.range?.[1] ?? 0) - (had.range?.[0] ?? 0))) byNumber.set(c.number, c);
  }
  return [...byNumber.values()].sort((a, b) => a.number - b.number);
}

export interface GcVolume { url: string; title: string; number: number; size: string; }

/** The posts that are numbered volumes of this very series, one per number, in order. Single issues never count. */
export function gcVolumesOf(posts: { url: string; title: string; size?: string }[], seriesTitle: string): GcVolume[] {
  const base = norm(gcBaseTitle(seriesTitle));
  if (!base) return [];
  const byNumber = new Map<number, GcVolume>();
  for (const p of posts) {
    if (norm(gcBaseTitle(p.title)) !== base || !bookTitle(p.title)) continue;
    const n = guessChapterNumber(p.title.replace(/\((?:[^)]*)\)/g, " "), gcBaseTitle(p.title));
    if (n != null && !byNumber.has(n)) byNumber.set(n, { url: p.url, title: clean(p.title), number: n, size: p.size ?? "" });
  }
  return [...byNumber.values()].sort((a, b) => a.number - b.number);
}

// ── Library Genesis (libgen.li and its mirrors) ──

export interface LgHit {
  md5: string;
  title: string;
  series?: string;
  fileName?: string;
  publisher?: string;
  year?: string;
  pages?: number;
  size?: string;
  ext: string;
}

export function parseLibgenSearch(html: string): LgHit[] {
  const $ = cheerio.load(html);
  const out: LgHit[] = [];
  const seen = new Set<string>();
  $("tr").each((_, tr) => {
    const $tr = $(tr);
    const tds = $tr.children("td");
    if (tds.length < 8) return;
    const md5 = ($tr.html() || "").match(/md5[=/]([0-9a-fA-F]{32})/)?.[1]?.toLowerCase();
    if (!md5 || seen.has(md5)) return;
    seen.add(md5);
    const first = tds.eq(0);
    const editionLinks = first.find("a[href*='edition.php']");
    const titleText = clean(editionLinks.last().text()) || clean(first.find("a").first().text());
    const fileName = clean(first.find("font").first().contents().filter((__, n) => n.type === "text").first().text()) || undefined;
    const ext = clean(tds.eq(7).text()).toLowerCase();
    out.push({
      md5,
      title: titleText || fileName || md5,
      series: clean(first.find("a[href*='series.php']").first().text()) || undefined,
      fileName,
      publisher: clean(tds.eq(2).text()) || undefined,
      year: clean(tds.eq(3).text()) || undefined,
      pages: Number(clean(tds.eq(5).text())) || undefined,
      size: clean(tds.eq(6).text()) || undefined,
      ext,
    });
  });
  return out;
}

/** The download link on a mirror's ads.php page (a get.php with a one-time key). */
export function parseLibgenAds(html: string): string | null {
  const $ = cheerio.load(html);
  const href = $("a[href*='get.php?md5=']").first().attr("href");
  return href ? href.replace(/&amp;/g, "&") : null;
}

// ── Anna's Archive ──

/** True for a DDoS-Guard / Cloudflare check page instead of real content. */
export function isBotWall(html: string): boolean {
  return /<title>\s*(DDoS-Guard|Just a moment|Attention Required)/i.test(html) || /ddos-guard\/js-challenge|cf-chl-|challenge-platform/i.test(html.slice(0, 5000));
}

export interface AaHit { md5: string; title: string; ext?: string; size?: string; meta: string; cover?: string; }

/** Results on Anna's search page: every link to /md5/<hash>, with the line under it (language, format, size...). */
export function parseAnnasSearch(html: string): AaHit[] {
  const $ = cheerio.load(html);
  const out: AaHit[] = [];
  const seen = new Set<string>();
  $("a[href*='/md5/']").each((_, a) => {
    const href = $(a).attr("href") || "";
    const md5 = href.match(/\/md5\/([0-9a-f]{32})/i)?.[1]?.toLowerCase();
    if (!md5 || seen.has(md5)) return;
    // The result block is the link itself or its nearest container with a heading in it.
    let box = $(a);
    for (let i = 0; i < 4 && !box.find("h3, .js-vim-focus, div").length; i++) box = box.parent();
    const title = clean(box.find("h3").first().text() || $(a).attr("title") || $(a).text());
    if (!title) return;
    seen.add(md5);
    const meta = clean(box.text().replace(title, " "));
    out.push({
      md5,
      title,
      ext: meta.match(/(?:^|[\s,.])\.?(cbz|cbr|pdf|zip|rar|epub)\b/i)?.[1]?.toLowerCase(),
      size: meta.match(/([\d.]+\s?[KMG]B)\b/)?.[1],
      meta: meta.slice(0, 300),
      cover: box.find("img").first().attr("src") || undefined,
    });
  });
  return out;
}
