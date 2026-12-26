import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { listCbzImages, streamCbzImage } from "../lib/cbz.ts";
import { fileEtag, notModified } from "../lib/httpCache.ts";
import { png, zip, tmpDir } from "./helpers.mjs";

const page = (n) => png(8, 12, [n * 20, 0, 0]);

test("reading pages closes the file every time", async () => {
  const f = await zip(path.join(tmpDir(), "a.cbz"), [["1.png", page(1)], ["2.png", page(2)]]);
  const { open, close } = fs;
  const mine = new Set();
  fs.open = (p, ...rest) => { const cb = rest.pop(); return open(p, ...rest, (e, fd) => { if (!e && p === f) mine.add(fd); cb(e, fd); }); };
  fs.close = (fd, cb) => { mine.delete(fd); return close(fd, cb); };
  try {
    for (let i = 0; i < 6; i++) assert.deepEqual((await streamCbzImage(f, i % 2)).buffer, page((i % 2) + 1));
    await assert.rejects(streamCbzImage(f, 2), /out of range/);
    await new Promise((r) => setTimeout(r, 50));
  } finally { Object.assign(fs, { open, close }); }
  assert.equal(mine.size, 0);
});

test("an archive that's replaced is read afresh", async () => {
  const f = path.join(tmpDir(), "a.cbz");
  await zip(f, [["1.png", page(1)]]);
  assert.equal((await listCbzImages(f)).length, 1);
  await zip(f, [["0.png", page(5)], ["1.png", page(1)], ["10.png", page(3)], ["2.png", page(2)]]);
  assert.deepEqual((await listCbzImages(f)).map((e) => e.name), ["0.png", "1.png", "2.png", "10.png"]);
  assert.deepEqual((await streamCbzImage(f, 0)).buffer, page(5));
});

test("pages asked for at the same time don't mix", async () => {
  const f = await zip(path.join(tmpDir(), "a.cbz"), Array.from({ length: 10 }, (_, i) => [`${i}.png`, page(i)]));
  const got = await Promise.all(Array.from({ length: 10 }, (_, i) => streamCbzImage(f, i)));
  got.forEach((g, i) => assert.deepEqual(g.buffer, page(i)));
});

test("etags match strong, weak and listed, and change with the file", async () => {
  const f = await zip(path.join(tmpDir(), "a.cbz"), [["1.png", page(1)]]);
  const tag = fileEtag(fs.statSync(f), "0");
  const ask = (v) => notModified(new Request("http://x/", { headers: v ? { "if-none-match": v } : {} }), tag);
  assert.ok(ask(tag) && ask(`W/${tag}`) && ask(`"zzz", ${tag}`));
  assert.ok(!ask("") && !ask(fileEtag(fs.statSync(f), "1")));
});
