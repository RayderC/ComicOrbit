import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as P from "../lib/downloader/sources/parsers.ts";

const page = (f) => fs.readFileSync(new URL(`./fixtures/html/${f}`, import.meta.url), "utf8");

test("GetComics search: posts with url, title, cover, size, tags, and the next page", () => {
  const { posts, nextPage } = P.parseGcList(page("gc-search2.html"));
  assert.ok(posts.length >= 10);
  for (const p of posts) {
    assert.match(p.url, /^https:\/\/getcomics\.org\//);
    assert.ok(p.title.length > 3);
    assert.ok(!p.title.includes("&#"), "entities decoded");
  }
  assert.ok(posts.some((p) => p.cover?.startsWith("https://")));
  assert.ok(posts.some((p) => /\d+\s*MB/.test(p.size ?? "")));
  assert.match(nextPage, /page\/2\/\?s=saga/);
});

test("GetComics post: title, description, series tag and download links, DOWNLOAD NOW first", () => {
  const p = P.parseGcPost(page("gc-pack.html"));
  assert.equal(p.title, "Batman and the Mad Monk #1 - 6 (2006-2007)");
  assert.ok(p.description.startsWith("Written by Matt Wagner"));
  assert.equal(p.downloads[0].host, "DOWNLOAD NOW");
  assert.match(p.downloads[0].url, /getcomics\.org\/dls\//);
  assert.ok(p.downloads.some((d) => d.host === "PIXELDRAIN"));
  assert.ok(!p.downloads.some((d) => /terabox|vikingfile|datanodes/i.test(d.url)), "hosts we can't fetch are left out");
  assert.deepEqual(P.gcSeriesTag(p), { name: "Batman and the Mad Monk", url: "https://getcomics.org/tag/batman-and-the-mad-monk/", slug: "batman-and-the-mad-monk" });
});

test("GetComics tag page lists the series' posts", () => {
  const { posts } = P.parseGcList(page("gc-tag.html"));
  assert.deepEqual(posts.map((p) => p.title), ["Batman and the Mad Monk #1 - 6 (2006-2007)"]);
});

test("base titles and issue ranges", () => {
  assert.equal(P.gcBaseTitle("Batman and the Mad Monk #1 – 6 (2006-2007)"), "Batman and the Mad Monk");
  assert.equal(P.gcBaseTitle("Saga #54 (2018)"), "Saga");
  assert.equal(P.gcBaseTitle("Infinity Inc. Vol. 1 – The Generations Saga (TPB) (2011)"), "Infinity Inc.");
  assert.deepEqual(P.gcIssueRange("The Elektra Saga #1 – 4 (1984)"), [1, 4]);
  assert.deepEqual(P.gcIssueRange("Saga #54 (2018)"), [54, 54]);
  assert.equal(P.gcIssueRange("Saga Vol. 9 (TPB) (2018)"), null);
});

test("series tag: exact name wins, generic tags never count", () => {
  const t = (name) => ({ name, slug: name.toLowerCase().replace(/\W+/g, "-"), url: `https://getcomics.org/tag/${name.toLowerCase().replace(/\W+/g, "-")}/` });
  assert.equal(P.gcSeriesTag({ title: "Saga #54 (2018)", tags: [t("Image Comics"), t("Saga")] }).name, "Saga");
  assert.equal(P.gcSeriesTag({ title: "Some One-Shot (2024)", tags: [t("DC Comics"), t("Non 0-Day")] }), null);
});

test("chapters from a series' posts: packs swallow their singles, collections left out when issues exist", () => {
  const posts = [
    { url: "u/9", title: "Saga #9 (2013)" },
    { url: "u/1-6", title: "Saga #1 – 6 (2012)" },
    { url: "u/3", title: "Saga #3 (2012)" },
    { url: "u/7", title: "Saga #7 (2012)" },
    { url: "u/tpb", title: "Saga Vol. 1 (TPB) (2012)" },
    { url: "u/8", title: "Saga #8 (2013)" },
  ];
  const ch = P.gcChaptersFromPosts(posts, "Saga");
  assert.deepEqual(ch.map((c) => [c.number, c.url]), [[1, "u/1-6"], [7, "u/7"], [8, "u/8"], [9, "u/9"]]);
  const onlyTpbs = P.gcChaptersFromPosts([{ url: "a", title: "Saga Vol. 2 (TPB) (2013)" }, { url: "b", title: "Saga Vol. 1 (TPB) (2012)" }], "Saga");
  assert.deepEqual(onlyTpbs.map((c) => c.number), [1, 2]);
});

test("Libgen search: md5, title, file name, format and size for each row", () => {
  const hits = P.parseLibgenSearch(page("lg-search.html"));
  assert.ok(hits.length >= 20);
  const first = hits[0];
  assert.equal(first.md5, "6992859e12ecb26cb1ed18de5839fe56");
  assert.equal(first.title, "Batman - Year One 1");
  assert.equal(first.ext, "cbr");
  assert.equal(first.size, "14 MB");
  assert.match(first.fileName, /Year One 01 of 04/);
  for (const h of hits) assert.match(h.md5, /^[0-9a-f]{32}$/);
  assert.equal(new Set(hits.map((h) => h.md5)).size, hits.length, "no duplicates");
});

test("Libgen ads page gives the keyed get.php link", () => {
  assert.match(P.parseLibgenAds(page("lg-ads.html")), /^get\.php\?md5=6992859e12ecb26cb1ed18de5839fe56&key=\w+$/);
  assert.equal(P.parseLibgenAds("<html>nothing</html>"), null);
});

test("bot walls are recognised; real pages aren't", () => {
  assert.ok(P.isBotWall(page("aa-ddosguard.html")));
  assert.ok(P.isBotWall("<html><head><title>Just a moment...</title>"));
  assert.ok(!P.isBotWall(page("gc-pack.html")));
  assert.ok(!P.isBotWall(page("lg-search.html")));
});

test("Anna's search results: md5, title, format, size; duplicates dropped", () => {
  const hits = P.parseAnnasSearch(page("aa-search-sample.html"));
  assert.deepEqual(hits.map((h) => [h.md5, h.title, h.ext, h.size]), [
    ["6992859e12ecb26cb1ed18de5839fe56", "Batman - Year One 1", "cbr", "14.6MB"],
    ["bea775318109b72c77bd84f2cb3787d9", "Batman: Year One (Deluxe Edition)", "pdf", "120.3MB"],
  ]);
});

test("GetComics post with two versions of one issue (WebP and JPG): one part, JPG first, the rest as spares", () => {
  const post = P.parseGcPost(page("gc-versions.html"));
  assert.equal(post.blocks.length, 2);
  assert.deepEqual(post.blocks.map((b) => [b.size, b.format]), [["61 MB", "WebP"], ["42 MB", "JPG"]]);
  assert.ok(post.downloads.every((d) => d.host === "DOWNLOAD NOW" || d.host === "PIXELDRAIN"));
  const plan = P.gcDownloadPlan(post);
  assert.equal(plan.length, 1, "one part to fetch");
  assert.deepEqual(plan[0].map((d) => [d.block, d.host]), [[1, "DOWNLOAD NOW"], [1, "PIXELDRAIN"], [0, "DOWNLOAD NOW"], [0, "PIXELDRAIN"]]);
});

test("GetComics pack post: still one part", () => {
  const plan = P.gcDownloadPlan(P.parseGcPost(page("gc-pack.html")));
  assert.equal(plan.length, 1);
  assert.equal(plan[0][0].host, "DOWNLOAD NOW");
});

test("Libgen titles that are only a number or an ISBN borrow the file name", async () => {
  const { lgDisplayTitle } = await import("../lib/downloader/sources/annas.ts");
  assert.equal(lgDisplayTitle({ title: "Batman - Year One 1", fileName: "x" }), "Batman - Year One 1");
  assert.equal(lgDisplayTitle({ title: "#2", series: "Y", fileName: "Y - The Last Man 002 (2002) (Minutemen-DCP)" }), "Y - The Last Man 002");
  assert.equal(lgDisplayTitle({ title: "1401265561; 9781401265564", fileName: "Saga Vol. 1 (2012) [digital]" }), "Saga Vol. 1");
  assert.equal(lgDisplayTitle({ title: "#3", series: "Bone" }), "Bone #3");
});

// ── AniDream (saved 2026-12-15: Boruto: Two Blue Vortex) ──
import * as AD from "../lib/downloader/sources/anidream.ts";

test("AniDream series page: ids, title, status, genres, cover, description", () => {
  const s = AD.parseSeriesPage(page("ad-series.html"));
  assert.equal(s.id, "ftpsjyrr");
  assert.equal(s.anilistId, 168468);
  assert.match(s.title, /Boruto/i);
  assert.equal(s.status, "ongoing");
  assert.ok(s.tags.length > 0);
  assert.match(s.cover ?? "", /^https:\/\//);
  assert.ok(s.description.length > 40 && !/<br|\\x3C/i.test(s.description), s.description.slice(0, 80));
});

test("AniDream reader page: whole chapter list and this chapter's pages in order", () => {
  const html = page("ad-read16.html");
  const list = AD.parseChapterList(html);
  assert.ok(list.length >= 39, `${list.length} chapters`);
  assert.deepEqual(list.slice(0, 3).map((c) => c.number), [1, 2, 3]);
  assert.ok(list.some((c) => c.number === 16));
  assert.equal(new Set(list.map((c) => c.number)).size, list.length, "no repeats");
  const pages = AD.parsePageImages(html);
  assert.equal(pages.length, 42);
  for (const u of pages) assert.match(u, /^https:\/\/img\.anidream\.to\/manga\/image\//);
  assert.equal(new Set(pages).size, pages.length);
});

test("AniDream: text in the page's data is unescaped", () => {
  assert.equal(AD.jsString("a\\x3Cbr>b\\nc \\\"q\\\""), "a<br>b\nc \"q\"");
  assert.deepEqual(AD.parseIds('x id:"abc12345",anilist_id:42,mal'), { id: "abc12345", anilistId: 42 });
});
