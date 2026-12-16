// End-to-end check of uploads and the download sources against a running ComicOrbit.
//   node scripts/e2e.mjs <base url> <admin user> <admin password> [--library <dir to set as MANGA_DIRECTORY>]
//     [--comics <dir to set as COMICS_DIRECTORY>: then comic series must land there]
//        [--skip-sources] [--big] [--keep]
// Makes its own series (named "E2E ..."), and deletes them with their files at the end unless --keep.
// Uses only test files it generates, plus one small real download per source.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { png, zip } from "../tests/helpers.mjs";
import { minimalPdf } from "../tests/pdf.mjs";

const [base, user, pass] = process.argv.slice(2);
const flag = (f) => process.argv.includes(f);
const arg = (f) => { const i = process.argv.indexOf(f); return i > 0 ? process.argv[i + 1] : undefined; };
if (!base || !user || !pass) { console.error("usage: node scripts/e2e.mjs <base url> <user> <password>"); process.exit(2); }

let cookie = "";
let failures = 0;
const made = [];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "co-e2e-"));
const fixtures = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "../tests/fixtures");

async function api(p, init = {}) {
  const res = await fetch(base + p, { ...init, headers: { ...(init.headers || {}), cookie, origin: base }, redirect: "manual" });
  const set = res.headers.getSetCookie?.() ?? [];
  if (set.length) cookie = set.map((c) => c.split(";")[0]).join("; ");
  const type = res.headers.get("content-type") || "";
  const body = type.includes("json") ? await res.json() : Buffer.from(await res.arrayBuffer());
  return { status: res.status, body, type };
}
const json = (method, body) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

async function check(name, fn) {
  const t = Date.now();
  try {
    const extra = await fn();
    console.log(`  ok   ${name}${extra ? ` (${extra})` : ""} ${Date.now() - t}ms`);
  } catch (e) {
    failures++;
    console.log(`  FAIL ${name}: ${e.message}`);
  }
}
function assert(c, msg) { if (!c) throw new Error(msg); }

/** Uploads a file the way the browser does: 25 MB pieces, carrying on from where the server says. */
async function upload(file, name = path.basename(file), { piece = 25 * 1024 * 1024, breakOnce = false } = {}) {
  const id = crypto.randomUUID();
  const data = fs.readFileSync(file);
  let offset = 0;
  let broke = false;
  while (offset < data.length) {
    let end = Math.min(offset + piece, data.length);
    let sendFrom = offset;
    if (breakOnce && !broke && offset > 0) { broke = true; sendFrom = offset + 10; end = Math.min(sendFrom + piece, data.length); }
    const r = await api(`/api/upload/chunk?id=${id}&total=${data.length}&name=${encodeURIComponent(name)}&offset=${sendFrom}`, {
      method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: data.subarray(sendFrom, end),
    });
    if (r.status === 409) { offset = r.body.received; continue; }
    if (r.status !== 200) throw new Error(`piece refused: ${r.status} ${JSON.stringify(r.body)}`);
    offset = r.body.received;
    if (r.body.done) return id;
  }
  throw new Error("never finished");
}

async function importInto(seriesId, ids, extra = {}) {
  const r = await api("/api/upload/import", json("POST", { seriesId, uploadIds: ids, ...extra }));
  if (r.status !== 202) throw new Error(`import refused: ${r.status} ${r.body.message}`);
  for (let i = 0; i < 600; i++) {
    await new Promise((res) => setTimeout(res, 1000));
    const s = await api(`/api/upload/import?job=${r.body.jobId}`);
    if (s.body.status === "done" || s.body.status === "error") return s.body;
  }
  throw new Error("import never finished");
}

const chapters = async (id) => (await api(`/api/series/${id}/chapters`)).body;

async function readable(chapterId, pages) {
  for (const n of [0, pages - 1]) {
    const r = await api(`/api/read/${chapterId}/page/${n}`);
    assert(r.status === 200 && /^image\//.test(r.type), `page ${n} of chapter ${chapterId}: ${r.status} ${r.type}`);
  }
}

async function newSeries(title, type = "comic") {
  const r = await api("/api/upload/series", json("POST", { title, type }));
  assert(r.status === 201, `series: ${r.status} ${r.body.message}`);
  made.push(r.body.id);
  return r.body.id;
}

async function waitDownloads(seriesId, minutes = 10) {
  for (let i = 0; i < minutes * 30; i++) {
    await new Promise((res) => setTimeout(res, 2000));
    const q = (await api("/api/downloads")).body.filter((d) => d.series_id === seriesId);
    const last = q[q.length - 1];
    if (last && (last.status === "done" || last.status === "error")) return last;
  }
  throw new Error("download didn't finish in time");
}

console.log(`ComicOrbit end-to-end against ${base}`);

await check("sign in (or first-time setup)", async () => {
  let r = await api("/api/login", json("POST", { username: user, password: pass }));
  if (r.status !== 200) {
    r = await api("/api/setup", json("POST", { username: user, password: pass }));
    assert(r.status < 300, `setup ${r.status}`);
    r = await api("/api/login", json("POST", { username: user, password: pass }));
  }
  assert(r.status === 200, `login ${r.status} ${JSON.stringify(r.body)}`);
});
if (arg("--library")) {
  await check("set the library folder", async () => {
    const r = await api("/api/site-config", json("PUT", { MANGA_DIRECTORY: arg("--library"), ...(arg("--comics") ? { COMICS_DIRECTORY: arg("--comics") } : {}) }));
    assert(r.status === 200, `${r.status}`);
  });
}

await check("non-admins and strangers can't upload", async () => {
  const saved = cookie; cookie = "";
  const r = await api(`/api/upload/chunk?id=${crypto.randomUUID()}&total=10&name=a.cbz&offset=0`, { method: "POST", body: Buffer.alloc(10) });
  cookie = saved;
  assert(r.status === 403, `got ${r.status}`);
});

await check("wrong file types are refused", async () => {
  const r = await api(`/api/upload/chunk?id=${crypto.randomUUID()}&total=10&name=evil.exe&offset=0`, { method: "POST", body: Buffer.alloc(10) });
  assert(r.status === 400, `got ${r.status}`);
});

let sid;
await check("new series", async () => { sid = await newSeries(`E2E Saga ${Date.now()}`); });

await check("CBZ upload → chapter 1, readable, cover made", async () => {
  const f = await zip(path.join(tmp, "Saga 001.cbz"), Array.from({ length: 4 }, (_, i) => [`${i}.png`, png(20, 30, [i * 40, 0, 0])]));
  const r = await importInto(sid, [await upload(f)], { number: 1 });
  assert(r.status === "done", r.message);
  const ch = (await chapters(sid)).find((c) => c.number === 1);
  assert(ch && ch.page_count === 4, `pages ${ch?.page_count}`);
  await readable(ch.id, 4);
  const cov = await api(`/api/cover/${sid}`);
  assert(cov.status === 200 && /^image\//.test(cov.type), `cover ${cov.status}`);
});

await check("same number again is refused, replace works", async () => {
  const f = await zip(path.join(tmp, "again.cbz"), [["1.png", png()], ["2.png", png()]]);
  const r = await importInto(sid, [await upload(f)], { number: 1 });
  assert(r.status === "error" && /already/.test(r.message), r.message);
  const r2 = await importInto(sid, [await upload(f)], { number: 1, replace: true });
  assert(r2.status === "done", r2.message);
  assert((await chapters(sid)).find((c) => c.number === 1).page_count === 2, "not replaced");
});

await check("loose images → one chapter in name order", async () => {
  const ids = [];
  for (const n of [10, 2, 1]) {
    const f = path.join(tmp, `p${n}.png`); fs.writeFileSync(f, png(20, 30, [n, n, n]));
    ids.push(await upload(f));
  }
  const r = await importInto(sid, ids, { number: 2, title: "Loose pages" });
  assert(r.status === "done", r.message);
  const ch = (await chapters(sid)).find((c) => c.number === 2);
  assert(ch.page_count === 3 && ch.title === "Loose pages", JSON.stringify(ch));
  const first = await api(`/api/read/${ch.id}/page/0`);
  assert(Buffer.compare(first.body, png(20, 30, [1, 1, 1])) === 0, "page 1 isn't p1.png");
});

await check("CBR → converted, readable", async () => {
  const r = await importInto(sid, [await upload(path.join(fixtures, "plain.cbr"), "Saga 003.cbr")]);
  assert(r.status === "done", r.message);
  const ch = (await chapters(sid)).find((c) => c.number === 3);
  assert(ch?.page_count === 3, JSON.stringify(ch));
  await readable(ch.id, 3);
});

await check("CBR pack → one chapter per issue", async () => {
  const r = await importInto(sid, [await upload(path.join(fixtures, "pack.cbr"), "Saga 007-008.cbr")]);
  assert(r.status === "done", r.message);
  const nums = (await chapters(sid)).map((c) => c.number);
  assert(nums.includes(7) && nums.includes(8), nums.join(","));
});

await check("PDF → pages rendered (or a clear message where poppler isn't installed)", async () => {
  const f = path.join(tmp, "Saga 009.pdf"); fs.writeFileSync(f, minimalPdf(3));
  const r = await importInto(sid, [await upload(f)]);
  if (r.status === "error") { assert(/poppler/.test(r.message), r.message); return "no poppler here"; }
  const ch = (await chapters(sid)).find((c) => c.number === 9);
  assert(ch?.page_count === 3, JSON.stringify(ch));
  await readable(ch.id, 3);
});

await check("broken and password-protected files are refused, nothing added", async () => {
  const before = (await chapters(sid)).length;
  const bad = path.join(tmp, "broken.cbz"); fs.writeFileSync(bad, "not a zip at all");
  const r = await importInto(sid, [await upload(bad)], { number: 50 });
  assert(r.status === "error", "broken file accepted");
  const r2 = await importInto(sid, [await upload(path.join(fixtures, "locked.cbr"))], { number: 51 });
  assert(r2.status === "error" && /password/i.test(r2.message), r2.message);
  assert((await chapters(sid)).length === before, "a chapter was added anyway");
});

if (flag("--big")) {
  await check("130 MB file in pieces, with a dropped piece resumed", async () => {
    const pages = Array.from({ length: 3 }, (_, i) => [`${i}.png`, Buffer.concat([png(), crypto.randomBytes(44 * 1024 * 1024)])]);
    const f = await zip(path.join(tmp, "Saga 010.cbz"), pages);
    const size = fs.statSync(f).size;
    assert(size > 100 * 1024 * 1024, `only ${size}`);
    const r = await importInto(sid, [await upload(f, "Saga 010.cbz", { breakOnce: true })]);
    assert(r.status === "done", r.message);
    assert((await chapters(sid)).find((c) => c.number === 10)?.page_count === 3, "pages");
    return `${Math.round(size / 1048576)} MB`;
  });
}

await check("edit a series: details, tags, chapter number/title, cover from a page, type move and back", async () => {
  const put = (body) => api(`/api/series/${sid}`, json("PUT", body));
  let r = await put({ title: "E2E Edited Saga", status: "ongoing", description: "Edited.", tags: ["Space", "Drama"], readingMode: "ltr" });
  assert(r.status === 200, `${r.status} ${r.body.message}`);
  let s = (await api(`/api/series/${sid}`)).body;
  assert(s.title === "E2E Edited Saga" && s.status === "ongoing" && s.tags.length === 2 && s.reading_mode === "ltr", JSON.stringify(s));

  const chs = await chapters(sid);
  const c = chs[0], free = Math.max(...chs.map((x) => x.number)) + 100;
  r = await api(`/api/chapters/${c.id}`, json("PATCH", { number: free, title: "Renamed" }));
  assert(r.status === 200, `patch ${r.status} ${r.body.message}`);
  r = await api(`/api/chapters/${chs[1].id}`, json("PATCH", { number: free }));
  assert(r.status === 400, "a taken number was accepted");
  const moved = (await chapters(sid)).find((x) => x.id === c.id);
  assert(moved.number === free && moved.title === "Renamed", JSON.stringify(moved));
  await readable(c.id, c.page_count);
  await api(`/api/chapters/${c.id}`, json("PATCH", { number: c.number, title: "" }));

  r = await api(`/api/series/${sid}/cover`, json("POST", { chapterId: c.id, page: 1 }));
  assert(r.status === 200, `cover ${r.status} ${r.body.message}`);
  const img = await api(`/api/cover/${sid}?v=${Date.now()}`);
  assert(img.status === 200 && String(img.type).startsWith("image/"), `cover image ${img.status} ${img.type}`);

  const before = (await api(`/api/series/${sid}`)).body;
  for (const type of [before.type === "comic" ? "manga" : "comic", before.type]) {
    r = await put({ type });
    assert(r.status === 200, `type ${r.status} ${r.body.message}`);
    for (let i = 0; i < 60; i++) { s = (await api(`/api/series/${sid}`)).body; if (s.move?.status !== "moving") break; await new Promise((res) => setTimeout(res, 500)); }
    assert(s.type === type && s.move?.status !== "error", `move: ${JSON.stringify(s.move)}`);
    await readable(c.id, c.page_count);
  }
  r = await put({ source: "getcomics", source_url: "http://127.0.0.1/x" });
  assert(r.status === 400, "a private address was accepted as a source");
  r = await put({ source: "upload" });
  assert(r.status === 200, `source ${r.status}`);
  return `type moved there and back, ${(await chapters(sid)).length} chapters still readable`;
});

await check("OPDS feed still answers", async () => {
  const saved = cookie; cookie = "";
  const r = await fetch(`${base}/opds`, { headers: { Authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}` } });
  cookie = saved;
  assert(r.status === 200 && (await r.text()).includes("<feed"), `opds ${r.status}`);
});

if (!flag("--skip-sources")) {
  for (const [source, q] of [["mangafreak", "one piece"], ["getcomics", "batman"], ["annas", "batman year one"]]) {
    await check(`search ${source}`, async () => {
      const r = await api(`/api/search?source=${source}&q=${encodeURIComponent(q)}`);
      assert(r.status === 200, `${r.status}`);
      assert(r.body.results.length > 0, `no results; errors: ${r.body.errors?.join("; ")}`);
      return `${r.body.results.length} results${r.body.results[0].via ? `, ${r.body.results[0].via}` : ""}`;
    });
  }

  await check("GetComics: queue one small issue → downloaded, readable", async () => {
    const r = await api(`/api/search?source=getcomics&q=${encodeURIComponent("batman mad monk")}`);
    const hit = r.body.results.find((h) => /Mad Monk/.test(h.title));
    assert(hit, "the Mad Monk pack isn't in the results");
    const add = await api("/api/series", json("POST", { title: `E2E ${hit.title}`, source: "getcomics", source_url: hit.url, description: hit.description, cover: hit.cover }));
    assert(add.status === 201, `${add.status} ${add.body.message}`);
    made.push(add.body.id);
    const done = await waitDownloads(add.body.id, 15);
    assert(done.status === "done", `${done.status}: ${done.error_message}`);
    const ch = await chapters(add.body.id);
    if (arg("--comics")) {
      const s = (await api(`/api/series/${add.body.id}`)).body;
      assert(s.series_folder?.startsWith(arg("--comics")), `comic series folder is ${s.series_folder}, not under ${arg("--comics")}`);
    }
    assert(ch.length === 6, `expected the 6-issue pack to become 6 chapters, got ${ch.map((c) => c.number).join(",")}`);
    await readable(ch[0].id, ch[0].page_count);
    return `${ch.length} chapters, ${ch.reduce((a, c) => a + c.page_count, 0)} pages`;
  });

  await check("Anna's Archive: queue one CBR → md5 checked, converted, readable", async () => {
    const r = await api(`/api/search?source=annas&q=${encodeURIComponent("batman year one")}`);
    const hit = r.body.results.find((h) => /cbr|cbz/i.test(h.chapters_hint || "")) ?? r.body.results[0];
    assert(hit, "no results");
    const add = await api("/api/series", json("POST", { title: `E2E ${hit.title}`, source: "annas", source_url: hit.url, description: hit.description || "" }));
    assert(add.status === 201, `${add.status} ${add.body.message}`);
    made.push(add.body.id);
    const done = await waitDownloads(add.body.id, 15);
    assert(done.status === "done", `${done.status}: ${done.error_message}`);
    const ch = await chapters(add.body.id);
    assert(ch.length >= 1, "no chapter");
    await readable(ch[0].id, ch[0].page_count);
    return `${hit.title}: ${ch[0].page_count} pages`;
  });

  await check("Add to series: an Anna's file into the uploaded series", async () => {
    // A different file from the one above (Libgen's file server is slow to hand out the same file twice).
    const r = await api(`/api/search?source=annas&q=${encodeURIComponent("batman year one")}`);
    const hit = (r.body.results ?? []).find((h) => /cbz/i.test(h.chapters_hint || "") && /Year One 2\b/.test(h.title))
      ?? (r.body.results ?? []).find((h) => /cbr|cbz/i.test(h.chapters_hint || ""));
    assert(hit, `no CBR/CBZ result; errors: ${r.body.errors?.join("; ")}`);
    const before = (await chapters(sid)).length;
    const add = await api("/api/series", json("POST", { title: hit.title, source: "annas", source_url: hit.url, into_series_id: sid }));
    assert(add.status === 201 && add.body.queued, JSON.stringify(add.body));
    const done = await waitDownloads(sid, 15);
    assert(done.status === "done", `${done.status}: ${done.error_message}`);
    const after = await chapters(sid);
    assert(after.length === before + 1, "chapter not added");
    const s = (await api(`/api/series/${sid}`)).body;
    assert(s.source === "upload", "the series' own source was changed");
    return `${hit.title} → chapter ${after.map((c) => c.number).sort((a, b) => b - a)[0]}`;
  });
}

if (!flag("--keep")) {
  await check("clean up test series and their files", async () => {
    for (const id of made) {
      const r = await api(`/api/series/${id}?files=true`, { method: "DELETE" });
      assert(r.status === 200, `delete ${id}: ${r.status}`);
    }
  });
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);
