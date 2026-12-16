import { test, before } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { tmpDir } from "./helpers.mjs";

const root = tmpDir("roots");
process.env.DATABASE_PATH = path.join(root, "t.db");
process.env.MANGA_DIRECTORY = path.join(root, "Manga");
let L, imp, db;
before(async () => {
  L = await import("../lib/libraryRoots.ts");
  imp = await import("../lib/importMedia.ts");
  db = await import("../lib/db.ts");
});

test("without a comics folder, comics share the manga folder", () => {
  delete process.env.COMICS_DIRECTORY;
  assert.equal(L.rootForType("comic"), process.env.MANGA_DIRECTORY);
  assert.deepEqual(L.libraryRoots(), [process.env.MANGA_DIRECTORY]);
});

test("with one, comics go there, manga stay put, and both count as ours", () => {
  const comics = path.join(root, "Comics");
  db.setSiteConfigKey("COMICS_DIRECTORY", comics);
  assert.equal(L.rootForType("comic"), comics);
  assert.equal(L.rootForType("manga"), process.env.MANGA_DIRECTORY);
  assert.deepEqual(L.libraryRoots(), [process.env.MANGA_DIRECTORY, comics]);
  assert.equal(path.dirname(imp.freeSeriesFolder("Saga", "comic")), comics);
  assert.equal(path.dirname(imp.freeSeriesFolder("Berserk", "manga")), process.env.MANGA_DIRECTORY);
  db.setSiteConfigKey("COMICS_DIRECTORY", "");
});
