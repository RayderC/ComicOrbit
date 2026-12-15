import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { convertInputs, sniffKind } from "../lib/mediaConvert.ts";
import { listCbzImages, streamCbzImage } from "../lib/cbz.ts";
import { png, jpegish, zip, tmpDir, fixture } from "./helpers.mjs";
import { minimalPdf } from "./pdf.mjs";

const inp = (file, name = path.basename(file)) => ({ file, name });
test("a clean CBZ is used as it is", async () => {
  const d = tmpDir();
  const f = await zip(path.join(d, "One Piece - 12.cbz"), [["01.png", png()], ["02.png", png()]]);
  const r = await convertInputs([inp(f)], path.join(d, "w"), "One Piece");
  assert.equal(r.length, 1);
  assert.equal(r[0].isInput, true);
  assert.equal(r[0].cbz, f);
  assert.equal(r[0].pages, 2);
  assert.equal(r[0].numberHint, 12);
});

test("a zip with pages in nested folders becomes one chapter in natural order", async () => {
  const d = tmpDir();
  const pages = [1, 2, 10].map((n) => png(8, 12, [n * 20, 0, 0]));
  const f = await zip(path.join(d, "ch7.zip"), [
    ["Chapter 7/page10.png", pages[2]], ["Chapter 7/page2.png", pages[1]], ["Chapter 7/page1.png", pages[0]],
    ["__MACOSX/Chapter 7/._page1.png", "junk"],
  ]);
  const r = await convertInputs([inp(f)], path.join(d, "w"));
  assert.equal(r.length, 1);
  assert.equal(r[0].pages, 3);
  const list = await listCbzImages(r[0].cbz);
  // The reader sorts entry names naturally, and that has to give page1, page2, page10.
  const got = [];
  for (let i = 0; i < list.length; i++) got.push((await streamCbzImage(r[0].cbz, i)).buffer);
  assert.deepEqual(got, pages);
});

test("loose images are packed into one chapter, natural order, mixed types", async () => {
  const d = tmpDir();
  const files = [["p10.png", png(8, 12, [10, 0, 0])], ["p2.jpg", jpegish()], ["p1.png", png(8, 12, [1, 0, 0])]].map(([n, b]) => {
    fs.writeFileSync(path.join(d, n + ".part"), b);
    return inp(path.join(d, n + ".part"), n);
  });
  const r = await convertInputs(files, path.join(d, "w"));
  assert.equal(r.length, 1);
  assert.equal(r[0].isInput, false);
  const list = await listCbzImages(r[0].cbz);
  assert.deepEqual(list.map((e) => e.name), ["001.png", "002.jpg", "003.png"]);
  assert.deepEqual((await streamCbzImage(r[0].cbz, 0)).buffer, png(8, 12, [1, 0, 0]));
});

test("a zip of CBZs (an issue pack) splits into one chapter per issue", async () => {
  const d = tmpDir();
  const issues = [];
  for (const n of [1, 2, 3]) {
    issues.push([`Mad Monk 00${n} (2007) (digital).cbz`, fs.readFileSync(await zip(path.join(d, `i${n}.cbz`), Array.from({ length: n + 1 }, (_, k) => [`${k}.png`, png()])))]);
  }
  const f = await zip(path.join(d, "Batman - The Mad Monk 001-003 (2006-2007).zip"), [...issues, ["cover.jpg", jpegish()]]);
  const r = await convertInputs([inp(f)], path.join(d, "w"), "Batman - The Mad Monk");
  assert.deepEqual(r.map((c) => c.numberHint), [1, 2, 3]);
  assert.deepEqual(r.map((c) => c.pages), [2, 3, 4]);
});

test("CBR: unpacked and converted, junk dropped, natural order", async () => {
  const d = tmpDir();
  const r = await convertInputs([inp(fixture("plain.cbr"), "Saga 004.cbr")], path.join(d, "w"), "Saga");
  assert.equal(r.length, 1);
  assert.equal(r[0].pages, 3);
  assert.equal(r[0].numberHint, 4);
  const got = [];
  for (let i = 0; i < 3; i++) got.push((await streamCbzImage(r[0].cbz, i)).buffer);
  assert.deepEqual(got, [1, 2, 10].map((n) => png(8, 12, [n * 20, 0, 0])));
});

test("CBR pack of CBZs splits into issues", async () => {
  const d = tmpDir();
  const r = await convertInputs([inp(fixture("pack.cbr"))], path.join(d, "w"), "Saga");
  assert.deepEqual(r.map((c) => [c.numberHint, c.pages]), [[7, 2], [8, 3]]);
});

test("password-protected CBR is refused with a clear message", async () => {
  await assert.rejects(convertInputs([inp(fixture("locked.cbr"))], path.join(tmpDir(), "w")), /password/i);
});

test("an empty zip, a zip with no pages and a text file are refused", async () => {
  const d = tmpDir();
  const empty = await zip(path.join(d, "empty.cbz"), []);
  await assert.rejects(convertInputs([inp(empty)], path.join(d, "w")), /no pages|readable zip/i);
  const txt = await zip(path.join(d, "notes.zip"), [["readme.txt", "hello"]]);
  await assert.rejects(convertInputs([inp(txt)], path.join(d, "w")), /no pages/i);
  fs.writeFileSync(path.join(d, "x.cbz"), "this is not a zip");
  await assert.rejects(convertInputs([inp(path.join(d, "x.cbz"))], path.join(d, "w")));
  fs.writeFileSync(path.join(d, "x.txt"), "hello");
  await assert.rejects(convertInputs([inp(path.join(d, "x.txt"))], path.join(d, "w")), /not a comic/i);
});

test("zip bomb: a page that unpacks too large is refused", async () => {
  const d = tmpDir();
  const f = await zip(path.join(d, "bomb.cbz"), [["01.png", Buffer.concat([png(), Buffer.alloc(70 * 1024 * 1024)])]], { store: false });
  assert.ok(fs.statSync(f).size < 1024 * 1024, "fixture should be small on disk");
  await assert.rejects(convertInputs([inp(f)], path.join(d, "w")), /too large/i);
});

test("path traversal entries: the archive is refused and nothing is written outside", async () => {
  const d = tmpDir();
  const f = await zip(path.join(d, "evil.zip"), [["xx/evil.png", png()], ["ok/01.png", png()]]);
  // Rewrite "xx/" to "../" in both headers (same length), which archiver won't write on its own.
  const b = fs.readFileSync(f);
  fs.writeFileSync(f, Buffer.from(b.toString("latin1").replaceAll("xx/evil.png", "../evil.png"), "latin1"));
  const w = path.join(d, "w");
  await assert.rejects(convertInputs([inp(f)], w), /unsafe file paths/);
  assert.ok(!fs.existsSync(path.join(d, "evil.png")) && !fs.existsSync(path.join(w, "..", "evil.png")));
});

test("sniffKind goes by content, not the name", async () => {
  const d = tmpDir();
  const z = await zip(path.join(d, "actually-zip.cbr"), [["1.png", png()]]);
  assert.equal(sniffKind(z, "actually-zip.cbr"), "zip");
  assert.equal(sniffKind(fixture("plain.cbr"), "x.cbz"), "rar");
  fs.writeFileSync(path.join(d, "a.pdf"), "%PDF-1.4\n");
  assert.equal(sniffKind(path.join(d, "a.pdf")), "pdf");
  // A CBR that is really a zip (common) converts fine.
  const r = await convertInputs([inp(z, "actually-zip.cbr")], path.join(d, "w"));
  assert.equal(r[0].pages, 1);
});

let poppler = true;
try { execFileSync("pdftoppm", ["-v"], { stdio: "ignore" }); } catch (e) { poppler = e.code !== "ENOENT"; }

test("PDF: rendered page by page", { skip: !poppler && "poppler isn't installed here (it is in the Docker image)" }, async () => {
  const d = tmpDir();
  const pdf = path.join(d, "Two Pages.pdf");
  fs.writeFileSync(pdf, minimalPdf(2));
  const r = await convertInputs([inp(pdf)], path.join(d, "w"));
  assert.equal(r[0].pages, 2);
});

test("PDF without poppler gives a plain message", { skip: poppler && "poppler is installed" }, async () => {
  const d = tmpDir();
  fs.writeFileSync(path.join(d, "a.pdf"), minimalPdf(1));
  await assert.rejects(convertInputs([inp(path.join(d, "a.pdf"))], path.join(d, "w")), /poppler/i);
});
