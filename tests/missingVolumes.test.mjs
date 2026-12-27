import { test, before } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { tmpDir } from "./helpers.mjs";

const root = tmpDir();
process.env.DATABASE_PATH = path.join(root, "test.db");
process.env.MANGA_DIRECTORY = path.join(root, "Manga");

let db, mv, P;
before(async () => {
  db = (await import("../lib/db.ts")).default;
  mv = await import("../lib/missingVolumes.ts");
  P = await import("../lib/downloader/sources/parsers.ts");
});

const T = "Secret Wars - Battleworld Omnibus";
const post = (n, year) => ({ url: `https://x/${n}`, title: `${T} Vol. ${n} (${year})`, size: "3.5 GB" });
function series(title, source = "getcomics") {
  return Number(db.prepare("INSERT INTO series (slug, title, type, source) VALUES (?, ?, 'comic', ?)").run(`${title}-${Math.random()}`, title, source).lastInsertRowid);
}
const chapter = (id, n, title) => db.prepare("INSERT INTO chapters (series_id, number, title, file_path) VALUES (?, ?, ?, 'x')").run(id, n, title);
const find = async (t) => P.gcVolumesOf([post(3, 2026), post(2, 2026), post(1, 2025)], t);

test("only numbered volumes of the same series count", () => {
  const got = P.gcVolumesOf([
    post(3, 2026), post(1, 2025), { url: "dupe", title: `${T} Vol. 1 (2024)` },
    { url: "other", title: "Secret Wars Omnibus Vol. 1 (2008)" },
    { url: "issue", title: `${T} #4 (2015)` },
  ], T);
  assert.deepEqual(got.map((v) => [v.number, v.url]), [[1, "https://x/1"], [3, "https://x/3"]]);
});

test("missing volumes are offered, and queued only when chosen", async () => {
  const id = series(T);
  chapter(id, 3, `${T} Vol. 3`);
  assert.deepEqual((await mv.checkMissing(id, { find })).map((v) => v.number), [1, 2]);
  const queue = () => db.prepare("SELECT source_url FROM download_queue WHERE series_id = ?").all(id).map((r) => r.source_url);
  assert.deepEqual(queue(), [], "finding them downloads nothing");
  assert.equal(mv.queueMissing(id, ["https://x/1", "https://elsewhere/evil"]), 1, "an address that wasn't offered is ignored");
  assert.deepEqual(queue(), ["https://x/1"]);
  assert.deepEqual(mv.listMissing(id).map((v) => v.number), [2], "one on its way isn't offered again");
});

test("turned-down volumes stay away until someone searches again", async () => {
  const id = series(T);
  await mv.checkMissing(id, { find });
  mv.dismissMissing(id);
  assert.equal((await mv.checkMissing(id, { find })).length, 0);
  assert.equal((await mv.checkMissing(id, { find, again: true })).length, 3);
});

test("series of single issues, and other sources, are never searched", async () => {
  const issues = series("Batman");
  chapter(issues, 1, "");
  const never = async () => assert.fail("searched");
  assert.deepEqual(await mv.checkMissing(issues, { find: never }), []);
  assert.deepEqual(await mv.checkMissing(series(T, "upload"), { find: never }), []);
});
