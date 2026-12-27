import { test } from "node:test";
import assert from "node:assert/strict";
import { guessChapterNumber, assignNumbers, looksLikeCollection } from "../lib/chapterNumber.ts";

const cases = [
  // [file name, series title, expected]
  ["One Piece - 1045.cbz", "One Piece", 1045],
  ["One Piece - 12.5.cbz", "One Piece", 12.5],
  ["Berserk - Chapter 364.cbz", "", 364],
  ["Chainsaw Man c097 (2021) [Digital].cbz", "", 97],
  ["Ch.12 - The Return.cbz", "", 12],
  ["[Group] Vinland Saga v05.cbz", "", 5],
  ["Vinland Saga Vol. 12.cbr", "", 12],
  ["Volume 3.pdf", "", 3],
  ["Batman 001 (2016) (digital) (Minutemen-Thoth).cbr", "Batman", 1],
  ["Batman 066 (2019) (Webrip) (The Last Kryptonian-DCP).cbz", "Batman", 66],
  ["Batman '66 039 (2014).cbz", "Batman '66", 39],
  ["Saga 054 (2018) (Digital) (Zone-Empire).cbr", "Saga", 54],
  ["Saga #54.cbz", "", 54],
  ["The Walking Dead Issue 193.cbz", "", 193],
  ["Batman - The Mad Monk 001-006 (2006-2007) (digital) (Marika-Empire).zip", "", 1],
  ["Batman - The Mad Monk 003 (2007) (digital) (Marika-Empire).cbr", "Batman - The Mad Monk", 3],
  ["20th Century Boys 05.cbz", "20th Century Boys", 5],
  ["X-Men 97 001 (2024).cbz", "X-Men 97", 1],
  ["Spawn 350 (2024) (Digital-Empire).cbr", "Spawn", 350],
  ["chapter_7.zip", "", 7],
  ["page-images.zip", "", null],
  ["cover.jpg", "", null],
  ["Absolute Batman (2024-) 012.cbz", "", 12],
  ["Monster v01 (2006) (Digital) (danke-Empire).cbz", "Monster", 1],
  ["Kingdom - 800.cbz", "Kingdom", 800],
  ["Solo Leveling 200 [1080p].cbz", "Solo Leveling", 200],
  ["One Punch Man - 0.cbz", "One Punch Man", 0],
  ["Book 2 - The Two Towers.pdf", "", 2],
  ["Invincible TPB Vol 4 (2006).cbr", "Invincible", 4],
  ["Batman - Year One 01 of 04 (1986) (Hatful Of Hollow-DCP) Batman 404.cbr", "", 1],
  ["Batman - Year One 2", "Batman - Year One", 2],
];

for (const [name, series, want] of cases) {
  test(`guess ${name}`, () => assert.equal(guessChapterNumber(name, series), want));
}

test("assignNumbers keeps good guesses and fills the rest after the highest", () => {
  assert.deepEqual(assignNumbers([1, 2, null, 2], []), [1, 2, 3, 4]);
  assert.deepEqual(assignNumbers([null, null], [1, 2, 3]), [4, 5]);
  assert.deepEqual(assignNumbers([5, 5], [5]), [6, 7]);
  assert.deepEqual(assignNumbers([1.5], [1, 2]), [1.5]);
});

test("collections are spotted", () => {
  assert.ok(looksLikeCollection("Batman Year One TPB (2007).cbr"));
  assert.ok(looksLikeCollection("Saga Compendium One.cbz"));
  assert.ok(!looksLikeCollection("Batman 001.cbz"));
});

test("whole books get a name, single issues don't", async () => {
  const { bookTitle } = await import("../lib/chapterNumber.ts");
  assert.equal(bookTitle("Secret Wars - Battleworld Omnibus Vol. 3 (2025)"), "Secret Wars - Battleworld Omnibus Vol. 3");
  assert.equal(bookTitle("Saga Vol. 2 (2013)"), "Saga Vol. 2");
  assert.equal(bookTitle("Saga #54 (2018)"), "");
  assert.equal(bookTitle("Batman Vol. 3 #12"), "");
});

test("screens call a whole comic by its name, and manga chapters by number", async () => {
  const { chapterLabel } = await import("../lib/chapterNumber.ts");
  const omnibus = { type: "comic", number: 3, title: "Secret Wars - Battleworld Omnibus Vol. 3" };
  assert.equal(chapterLabel(omnibus), "Secret Wars - Battleworld Omnibus Vol. 3");
  assert.equal(chapterLabel(omnibus, true), "Vol. 3");
  assert.equal(chapterLabel({ type: "comic", number: 1, title: "Teen Titans - Raven (TPB)" }, true), "Full book");
  assert.equal(chapterLabel({ type: "comic", number: 54, title: "" }), "Chapter 54");
  assert.equal(chapterLabel({ type: "manga", number: 10.5, title: "Volume 2 Extras" }, true), "Ch. 10.5");
});

test("a graphic novel named like its series is a whole book too", async () => {
  const { chapterLabel } = await import("../lib/chapterNumber.ts");
  const c = { type: "comic", number: 1, title: "Teen Titans - Starfire", seriesTitle: "Teen Titans - Starfire (2024)" };
  assert.equal(chapterLabel(c), "Teen Titans - Starfire");
  assert.equal(chapterLabel(c, true), "Full book");
  assert.equal(chapterLabel({ ...c, title: "" }), "Chapter 1");
});
