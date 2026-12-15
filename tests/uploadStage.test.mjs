import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Readable } from "node:stream";
import { createStage, isUploadId, cleanUploadName, STALE_MS } from "../lib/uploadStage.ts";
import { tmpDir } from "./helpers.mjs";

const ID = "abcdef0123456789-test";
const body = (b) => Readable.from([b]);
const data = Buffer.from("0123456789".repeat(10)); // 100 bytes
const base = { userId: 1, name: "Saga 001.cbz", total: 100, maxTotal: 1e9 };

test("pieces in order make the file, then it's finished", async () => {
  const s = createStage(tmpDir("stage"));
  let r = await s.receivePiece(ID, { ...base, offset: 0 }, body(data.subarray(0, 40)));
  assert.deepEqual(r, { status: 200, body: { received: 40 } });
  r = await s.receivePiece(ID, { ...base, offset: 40 }, body(data.subarray(40)));
  assert.deepEqual(r, { status: 200, body: { done: true, received: 100 } });
  const f = s.finished(ID, 1);
  assert.equal(f.name, "Saga 001.cbz");
  assert.deepEqual(fs.readFileSync(f.file), data);
  assert.equal(s.finished(ID, 2), null, "another user can't use it");
});

test("a piece from the wrong place gets 409 with where to carry on", async () => {
  const s = createStage(tmpDir("stage"));
  await s.receivePiece(ID, { ...base, offset: 0 }, body(data.subarray(0, 30)));
  const r = await s.receivePiece(ID, { ...base, offset: 60 }, body(data.subarray(60)));
  assert.deepEqual(r, { status: 409, body: { received: 30 } });
});

test("resending the last piece after it landed says done", async () => {
  const s = createStage(tmpDir("stage"));
  await s.receivePiece(ID, { ...base, offset: 0 }, body(data));
  const r = await s.receivePiece(ID, { ...base, offset: 0 }, body(data));
  assert.equal(r.status, 200);
  assert.equal(r.body.done, true);
});

test("a piece longer than the file is dropped and the file stays as it was", async () => {
  const s = createStage(tmpDir("stage"));
  await s.receivePiece(ID, { ...base, offset: 0 }, body(data.subarray(0, 50)));
  const r = await s.receivePiece(ID, { ...base, offset: 50 }, body(Buffer.alloc(80)));
  assert.equal(r.status, 400);
  assert.equal(s.receivedBytes(ID), 50);
});

test("later pieces must match the upload; other users and unknown ids get 404", async () => {
  const s = createStage(tmpDir("stage"));
  await s.receivePiece(ID, { ...base, offset: 0 }, body(data.subarray(0, 10)));
  assert.equal((await s.receivePiece(ID, { ...base, name: "other.cbz", offset: 10 }, body(data.subarray(10, 20)))).status, 400);
  assert.equal((await s.receivePiece(ID, { ...base, total: 99, offset: 10 }, body(data.subarray(10, 20)))).status, 400);
  assert.equal((await s.receivePiece(ID, { ...base, userId: 2, offset: 10 }, body(data.subarray(10, 20)))).status, 404);
  assert.equal((await s.receivePiece("zzzzzzzzzzzzzzzzzz", { ...base, offset: 10 }, body(data))).status, 404);
});

test("bad sizes and files over the limit are refused", async () => {
  const s = createStage(tmpDir("stage"));
  assert.equal((await s.receivePiece(ID, { ...base, offset: -1 }, body(data))).status, 400);
  assert.equal((await s.receivePiece(ID, { ...base, total: 0, offset: 0 }, body(data))).status, 400);
  assert.equal((await s.receivePiece(ID, { ...base, offset: 101 }, body(data))).status, 400);
  assert.equal((await s.receivePiece(ID, { ...base, maxTotal: 50, offset: 0 }, body(data))).status, 400);
});

test("a dropped connection keeps what arrived", async () => {
  const s = createStage(tmpDir("stage"));
  const broken = new Readable({ read() {} });
  const p = s.receivePiece(ID, { ...base, offset: 0 }, broken);
  broken.push(data.subarray(0, 25));
  setTimeout(() => broken.destroy(new Error("socket hang up")), 20);
  const r = await p;
  assert.equal(r.status, 409);
  assert.equal(r.body.received, 25);
  const r2 = await s.receivePiece(ID, { ...base, offset: 25 }, body(data.subarray(25)));
  assert.equal(r2.body.done, true);
  assert.deepEqual(fs.readFileSync(s.finished(ID, 1).file), data);
});

test("cancel throws it away; stale uploads are purged", async () => {
  const dir = tmpDir("stage");
  const s = createStage(dir);
  await s.receivePiece(ID, { ...base, offset: 0 }, body(data.subarray(0, 10)));
  s.cancel(ID);
  assert.equal(fs.readdirSync(dir).length, 0);
  await s.receivePiece(ID, { ...base, offset: 0 }, body(data.subarray(0, 10)));
  s.purgeStale(Date.now() + STALE_MS + 1000);
  assert.equal(fs.readdirSync(dir).length, 0);
});

test("ids and names are checked", () => {
  assert.ok(isUploadId("abcdef0123456789"));
  assert.ok(!isUploadId("../../etc/passwd"));
  assert.ok(!isUploadId("short"));
  assert.equal(cleanUploadName("C:\\Users\\me\\Saga 001.cbz"), "Saga 001.cbz");
  assert.equal(cleanUploadName("../../x.cbz"), "x.cbz");
  assert.equal(cleanUploadName("a\u0000b.cbz"), "ab.cbz");
});
