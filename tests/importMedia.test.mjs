import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { png, zip, tmpDir, fixture } from "./helpers.mjs";
import { listCbzImages } from "../lib/cbz.ts";

const root = tmpDir("lib");
process.env.DATABASE_PATH = path.join(root, "test.db");
process.env.MANGA_DIRECTORY = path.join(root, "Manga");
process.env.CONFIG_DIRECTORY = root;

let db, imp;
before(async () => {
  db = (await import("../lib/db.ts")).default;
  imp = await import("../lib/importMedia.ts");
});

function newSeries(title) {
  const folder = imp.freeSeriesFolder(title);
  const id = Number(db.prepare(`INSERT INTO series (slug, title, type, source, source_url, series_folder) VALUES (?, ?, 'comic', 'upload', '', ?)`)
    .run(`${title}-${Math.random()}`, title, folder).lastInsertRowid);
  return id;
}
const chapters = (id) => db.prepare("SELECT number, file_path, page_count FROM chapters WHERE series_id = ? ORDER BY number").all(id);
const cbz = async (name, pages) => ({ file: await zip(path.join(tmpDir("in"), name), Array.from({ length: pages }, (_, i) => [`${i}.png`, png()])), name });

test("an upload lands in the series folder, gets a row, a cover, and the input is consumed", async () => {
  const id = newSeries("Saga");
  const input = await cbz("Saga 001.cbz", 3);
  const r = await imp.importIntoSeries(id, [input], { number: 1, consumeInputs: true });
  assert.equal(r.added.length, 1);
  const [ch] = chapters(id);
  assert.equal(ch.number, 1);
  assert.equal(ch.page_count, 3);
  assert.ok(ch.file_path.startsWith(process.env.MANGA_DIRECTORY));
  assert.equal(path.basename(ch.file_path), "Saga - 1.cbz");
  assert.equal((await listCbzImages(ch.file_path)).length, 3);
  assert.ok(!fs.existsSync(input.file), "staged file moved away");
  const s = db.prepare("SELECT cover_path FROM series WHERE id = ?").get(id);
  assert.ok(s.cover_path && fs.existsSync(s.cover_path), "cover made from the first page");
  assert.equal(fs.readdirSync(imp.workRoot()).length, 0, "scratch cleaned up");
});

test("same number again is refused, unless replacing; replacing swaps the file", async () => {
  const id = newSeries("Monster");
  await imp.importIntoSeries(id, [await cbz("a.cbz", 2)], { number: 5, consumeInputs: true });
  await assert.rejects(imp.importIntoSeries(id, [await cbz("b.cbz", 4)], { number: 5, consumeInputs: true }), /already in this series/);
  assert.equal(chapters(id)[0].page_count, 2, "a refused upload changes nothing");
  await imp.importIntoSeries(id, [await cbz("c.cbz", 7)], { number: 5, onExisting: "replace", consumeInputs: true });
  const all = chapters(id);
  assert.equal(all.length, 1);
  assert.equal(all[0].page_count, 7);
  assert.equal(path.basename(all[0].file_path), "Monster - 5.cbz");
  assert.equal(fs.readdirSync(path.dirname(all[0].file_path)).filter((f) => f.endsWith(".cbz")).length, 1, "old file gone");
});

test("downloads skip issues already there instead of renumbering them (packs)", async () => {
  const id = newSeries("Saga Pack");
  await imp.importIntoSeries(id, [await cbz("Saga 007.cbz", 1)], { number: 7, onExisting: "skip", consumeInputs: true });
  const pack = { file: fixture("pack.cbr"), name: "Saga 007-008.cbr" };
  const copy = path.join(tmpDir("in"), "pack.cbr"); fs.copyFileSync(pack.file, copy);
  const r = await imp.importIntoSeries(id, [{ file: copy, name: pack.name }], { number: 7, onExisting: "skip", consumeInputs: true });
  assert.deepEqual(r.added.map((a) => a.number), [8]);
  assert.deepEqual(r.skipped.map((a) => a.number), [7]);
  assert.deepEqual(chapters(id).map((c) => [c.number, c.page_count]), [[7, 1], [8, 3]]);
});

test("uploading a pack numbers the issues from their names, filling gaps after what's there", async () => {
  const id = newSeries("Mad Monk");
  const d = tmpDir("in");
  const inner = [];
  for (const n of [1, 2]) inner.push([`Mad Monk 00${n}.cbz`, fs.readFileSync((await cbz(`x${n}.cbz`, n)).file)]);
  inner.push(["Extras.cbz", fs.readFileSync((await cbz("e.cbz", 1)).file)]);
  const f = await zip(path.join(d, "Mad Monk 001-002.zip"), inner);
  await imp.importIntoSeries(id, [{ file: f, name: "Mad Monk 001-002.zip" }], { consumeInputs: true });
  assert.deepEqual(chapters(id).map((c) => c.number), [1, 2, 3]);
});

test("a failed conversion leaves nothing behind", async () => {
  const id = newSeries("Broken");
  const d = tmpDir("in");
  fs.writeFileSync(path.join(d, "x.cbz"), "not a zip");
  await assert.rejects(imp.importIntoSeries(id, [{ file: path.join(d, "x.cbz"), name: "x.cbz" }], { number: 1, consumeInputs: true }));
  assert.equal(chapters(id).length, 0);
  assert.ok(!fs.existsSync(path.join(d, "x.cbz")), "the bad upload is thrown away too");
  assert.equal(fs.readdirSync(imp.workRoot()).length, 0);
});

test("new series folders never collide", () => {
  const a = imp.freeSeriesFolder("Collide");
  fs.mkdirSync(a, { recursive: true });
  const b = imp.freeSeriesFolder("Collide");
  assert.equal(path.basename(b), "Collide (2)");
  const evil = imp.freeSeriesFolder("../../etc");
  assert.equal(path.dirname(evil), path.resolve(process.env.MANGA_DIRECTORY), "stays inside the library");
});

test("a file picked to add to a series takes the next free number when its own is taken", async () => {
  const id = newSeries("Year One");
  await imp.importIntoSeries(id, [await cbz("Year One 1.cbz", 2)], { number: 1, consumeInputs: true });
  await imp.importIntoSeries(id, [await cbz("Year One 2.cbz", 2)], { number: 2, consumeInputs: true });
  const r = await imp.importIntoSeries(id, [await cbz("Batman - Year One 1.cbz", 5)], { number: 1, onExisting: "renumber", consumeInputs: true });
  assert.deepEqual(r.added.map((a) => a.number), [3]);
  assert.deepEqual(chapters(id).map((c) => [c.number, c.page_count]), [[1, 2], [2, 2], [3, 5]]);
  const free = await imp.importIntoSeries(id, [await cbz("x.cbz", 1)], { number: 9, onExisting: "renumber", consumeInputs: true });
  assert.deepEqual(free.added.map((a) => a.number), [9], "a free number is kept");
});

const cover = (id) => db.prepare("SELECT cover_path FROM series WHERE id = ?").get(id).cover_path;
// A private address is refused before any request, so this fails the way a blocked or dead cover link does.
const DEAD = "http://127.0.0.1/cover.jpg";

test("a web cover that can't be fetched is replaced by the first page", async () => {
  const id = newSeries("Dead Cover");
  db.prepare("UPDATE series SET cover_path = ? WHERE id = ?").run(DEAD, id);
  await imp.importIntoSeries(id, [await cbz("Dead Cover 001.cbz", 2)], { number: 1, consumeInputs: true });
  assert.ok(fs.existsSync(cover(id)), "cover is a file on disk");
});

test("repairCovers mends blank, dead and lost covers, and leaves good ones alone", async () => {
  const ids = {};
  for (const k of ["blank", "dead", "lost", "good"]) {
    ids[k] = newSeries(`Repair ${k}`);
    await imp.importIntoSeries(ids[k], [await cbz(`${k} 001.cbz`, 2)], { number: 1, consumeInputs: true });
  }
  const set = (id, v) => db.prepare("UPDATE series SET cover_path = ? WHERE id = ?").run(v, id);
  set(ids.blank, ""); set(ids.dead, DEAD); set(ids.lost, path.join(root, "gone.jpg"));
  const custom = path.join(root, "custom.png");
  fs.writeFileSync(custom, png());
  set(ids.good, custom);
  assert.equal(await imp.repairCovers(), 3);
  for (const k of ["blank", "dead", "lost"]) assert.ok(fs.existsSync(cover(ids[k])), k);
  assert.equal(cover(ids.good), custom);
  assert.equal(await imp.repairCovers(), 0, "nothing left to do");
});
