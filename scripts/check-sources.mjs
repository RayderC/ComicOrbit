// Checks that each download source really hands out files, across many titles, using the app's own
// source code. For every item it asks for the first bytes of the file and checks they are a comic
// archive or PDF (PK / Rar! / %PDF), without downloading whole files.
//   node --import ./tests/register.mjs scripts/check-sources.mjs [--per 4] [--proxy http://host:8888] [--full]
// --full also downloads one whole item per source through the real download path (md5 checked for Anna's).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "co-check-"));
process.env.DATABASE_PATH = path.join(tmp, "check.db");
process.env.MANGA_DIRECTORY = path.join(tmp, "Manga");
const arg = (f, d) => { const i = process.argv.indexOf(f); return i > 0 ? process.argv[i + 1] : d; };
const PER = Number(arg("--per", "4"));

const { setSiteConfigKey } = await import("../lib/db.ts");
if (arg("--proxy")) setSiteConfigKey("DOWNLOAD_PROXY", arg("--proxy"));
const { getSource } = await import("../lib/downloader/sources/index.ts");
const { resolveDownload, gcBase } = await import("../lib/downloader/sources/getcomics.ts");
const { parseGcPost, gcDownloadPlan, parseLibgenAds } = await import("../lib/downloader/sources/parsers.ts");
const { getText, sourceFetch, BROWSER_UA } = await import("../lib/sourceFetch.ts");
const { annasConfig, parseAnnasUrl } = await import("../lib/downloader/sources/annas.ts");

const magic = (b) => b.subarray(0, 2).toString("latin1") === "PK" ? "zip" : b.subarray(0, 4).toString("latin1") === "Rar!" ? "rar" : b.subarray(0, 5).toString("latin1") === "%PDF-" ? "pdf" : null;

/** First 64 bytes of a URL (following redirects), and what kind of file they say it is. */
async function head(url, headers = {}) {
  const res = await sourceFetch(url, { headers: { "User-Agent": BROWSER_UA, Range: "bytes=0-63", ...headers }, redirect: "follow", signal: AbortSignal.timeout(45_000) });
  const reader = res.body?.getReader();
  let buf = Buffer.alloc(0);
  while (reader && buf.length < 64) { const { done, value } = await reader.read(); if (done) break; buf = Buffer.concat([buf, Buffer.from(value)]); }
  await reader?.cancel().catch(() => {});
  return { status: res.status, kind: magic(buf), type: res.headers.get("content-type") || "" };
}

const results = [];
function report(source, item, ok, detail) {
  results.push({ source, ok });
  console.log(`  ${ok ? "ok  " : "FAIL"} ${source.padEnd(10)} ${item.slice(0, 70).padEnd(70)} ${detail}`);
}

console.log(`Source check${arg("--proxy") ? ` through ${arg("--proxy")}` : ""}, ${PER} items per search\n`);

// ── GetComics: DOWNLOAD NOW and Pixeldrain links for posts across publishers ──
for (const q of ["batman", "spider-man", "saga", "invincible", "walking dead", "star wars", "x-men", "hellboy"]) {
  let hits = [];
  try { hits = await getSource("getcomics").search(q); } catch (e) { report("getcomics", `search "${q}"`, false, e.message); continue; }
  for (const h of hits.slice(0, PER)) {
    await new Promise((r) => setTimeout(r, 1500)); // be gentle; the app makes far fewer requests than this
    try {
      const post = parseGcPost((await getText(h.url)).text);
      if (!post.downloads.length) { report("getcomics", h.title, false, "no direct link on the post"); continue; }
      const parts = [];
      let any = false;
      // Every link the app would try, in its order (best version first, then spares).
      for (const d of gcDownloadPlan(post).flat()) {
        try {
          const real = await resolveDownload(d.url);
          const r = await head(real, { Referer: gcBase() + "/" });
          parts.push(`${d.host === "DOWNLOAD NOW" ? "main" : d.host.toLowerCase()}${post.blocks.length > 1 ? d.block : ""}:${r.kind ?? r.status}`);
          if (r.kind) any = true;
        } catch (e) { parts.push(`${d.host.toLowerCase()}:${e.message.slice(0, 30)}`); }
      }
      report("getcomics", h.title, any, parts.join(" "));
    } catch (e) { report("getcomics", h.title, false, e.message); }
  }
}

// ── Anna's Archive / Libgen: every result's file via the mirrors ──
const cfg = annasConfig();
for (const q of ["batman year one", "saga vaughan", "watchmen", "sandman", "akira", "maus", "y the last man", "bone smith"]) {
  let hits = [];
  try { hits = await getSource("annas").search(q); } catch (e) { report("annas", `search "${q}"`, false, e.message); continue; }
  for (const h of hits.slice(0, PER)) {
    const { md5, alts } = parseAnnasUrl(h.url);
    let got = null;
    const tried = [];
    for (const m of [md5, ...alts]) {
      for (const mirror of cfg.mirrors) {
        try {
          const ads = await getText(`https://${mirror}/ads.php?md5=${m}`, { timeoutMs: 25_000 });
          const link = parseLibgenAds(ads.text);
          const r = await head(link ? new URL(link, `https://${mirror}/`).toString() : `https://${mirror}/get.php?md5=${m}`);
          if (r.kind) { got = `${r.kind} via ${mirror}${m === md5 ? "" : " (other copy)"}`; break; }
          tried.push(`${mirror}:${r.status}`);
        } catch (e) { tried.push(`${mirror}:${e.message.slice(0, 20)}`); }
      }
      if (got) break;
    }
    report("annas", `${h.title} [${h.chapters_hint ?? ""}]${h.via ? " " + h.via : ""}`, !!got, got ?? `none worked (${tried.slice(0, 3).join(", ")})`);
  }
}

// ── MangaFreak: a chapter's pages for a few series ──
for (const q of ["one piece", "naruto", "berserk", "chainsaw man"]) {
  try {
    const hits = await getSource("mangafreak").search(q);
    const h = hits[0];
    if (!h) { report("mangafreak", q, false, "no results"); continue; }
    const chs = await getSource("mangafreak").listChapters(h.url);
    if (!chs.length) { report("mangafreak", h.title, false, "no chapters listed"); continue; }
    const payload = await getSource("mangafreak").fetchChapter(chs[chs.length - 1], () => {});
    const n = payload.kind === "images" ? payload.images.length : 0;
    report("mangafreak", `${h.title} ch.${chs[chs.length - 1].number}`, n > 0, `${chs.length} chapters, newest has ${n} pages`);
  } catch (e) { report("mangafreak", q, false, e.message); }
}

if (process.argv.includes("--full")) {
  console.log("\nWhole downloads through the real path:");
  for (const [src, q, pick] of [["getcomics", "batman mad monk", (h) => /Mad Monk/.test(h.title)], ["annas", "saga vaughan", (h) => /cbr|cbz/i.test(h.chapters_hint || "")]]) {
    try {
      const h = (await getSource(src).search(q)).find(pick);
      const [ref] = await getSource(src).listChapters(h.url);
      const t = Date.now();
      const p = await getSource(src).fetchChapter(ref, () => {});
      const size = p.files.reduce((a, f) => a + fs.statSync(f.file).size, 0);
      report(src, `${h.title} (whole file)`, true, `${Math.round(size / 1048576)} MB in ${Math.round((Date.now() - t) / 1000)}s`);
      fs.rmSync(p.dir, { recursive: true, force: true });
    } catch (e) { report(src, `${q} (whole file)`, false, e.message.slice(0, 200)); }
  }
}

console.log("\nSummary:");
for (const s of ["getcomics", "annas", "mangafreak"]) {
  const r = results.filter((x) => x.source === s);
  console.log(`  ${s.padEnd(10)} ${r.filter((x) => x.ok).length} of ${r.length} work`);
}
try { (await import("../lib/db.ts")).getDb?.().close(); } catch {}
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
process.exit(0);
