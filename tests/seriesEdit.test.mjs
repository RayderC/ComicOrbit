import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { png, zip, tmpDir } from "./helpers.mjs";

const root = tmpDir("edit");
process.env.DATABASE_PATH = path.join(root, "t.db");
process.env.CONFIG_DIRECTORY = root;
process.env.MANGA_DIRECTORY = path.join(root, "Manga");
process.env.COMICS_DIRECTORY = path.join(root, "Comics");

let db, imp, E;
before(async () => {
  db = (await import("../lib/db.ts")).default;
  imp = await import("../lib/importMedia.ts");
  E = await import("../lib/seriesEdit.ts");
});

function newSeries(title, type = "manga") {
  const folder = imp.freeSeriesFolder(title, type);
  return Number(db.prepare(`INSERT INTO series (slug, title, type, source, source_url, series_folder) VALUES (?, ?, ?, 'upload', '', ?)`)
    .run(`${title}-${Math.random()}`, title, type, folder).lastInsertRowid);
}
const cbz = async (name, pages) => ({ file: await zip(path.join(tmpDir("in"), name), Array.from({ length: pages }, (_, i) => [`${i}.png`, png()])), name });
const chapters = (id) => db.prepare("SELECT id, number, title, file_path FROM chapters WHERE series_id = ? ORDER BY number").all(id);
const waitMove = async (id) => { for (let i = 0; i < 100 && E.moveState(id)?.status === "moving"; i++) await new Promise((r) => setTimeout(r, 20)); return E.moveState(id); };

test("renumbering renames the file; a taken number is refused; titles change", async () => {
  const id = newSeries("Monster");
  await imp.importIntoSeries(id, [await cbz("a.cbz", 1)], { number: 1, consumeInputs: true });
  await imp.importIntoSeries(id, [await cbz("b.cbz", 1)], { number: 2, consumeInputs: true });
  const [c1] = chapters(id);
  assert.throws(() => E.updateChapter(c1.id, { number: 2 }), /already in this series/);
  E.updateChapter(c1.id, { number: 1.5, title: "The Nameless" });
  const after = chapters(id)[0];
  assert.equal(after.number, 1.5);
  assert.equal(after.title, "The Nameless");
  assert.equal(path.basename(after.file_path), "Monster - 1.5.cbz");
  assert.ok(fs.existsSync(after.file_path) && !fs.existsSync(c1.file_path));
});

test("switching manga → comic moves the folder and every path follows", async () => {
  const id = newSeries("Saga");
  await imp.importIntoSeries(id, [await cbz("Saga 1.cbz", 2)], { number: 1, consumeInputs: true });
  const before = db.prepare("SELECT series_folder, cover_path FROM series WHERE id = ?").get(id);
  assert.ok(before.series_folder.startsWith(process.env.MANGA_DIRECTORY));
  assert.equal(E.changeType(id, "comic").moving, true);
  const st = await waitMove(id);
  assert.equal(st.status, "done", st.message);
  const s = db.prepare("SELECT type, series_folder, cover_path FROM series WHERE id = ?").get(id);
  assert.equal(s.type, "comic");
  assert.equal(path.dirname(s.series_folder), process.env.COMICS_DIRECTORY);
  assert.ok(s.cover_path.startsWith(s.series_folder) && fs.existsSync(s.cover_path), "cover moved too");
  for (const c of chapters(id)) assert.ok(c.file_path.startsWith(s.series_folder) && fs.existsSync(c.file_path));
  assert.ok(!fs.existsSync(before.series_folder), "old folder gone");
  assert.equal(E.changeType(id, "comic").moving, false, "same type: nothing to do");
});

test("a page of a chapter becomes the cover; the original is kept", async () => {
  const id = newSeries("Berserk");
  await imp.importIntoSeries(id, [await cbz("x.cbz", 3)], { number: 1, consumeInputs: true });
  const orig = db.prepare("SELECT cover_path FROM series WHERE id = ?").get(id).cover_path;
  await E.coverFromPage(id, chapters(id)[0].id, 2);
  const s = db.prepare("SELECT cover_path, original_cover_path FROM series WHERE id = ?").get(id);
  assert.ok(s.cover_path.startsWith(path.join(root, "covers")) && fs.existsSync(s.cover_path));
  assert.equal(s.original_cover_path, orig);
  await assert.rejects(E.coverFromPage(id, 999999, 0), /isn't in this series/);
});
