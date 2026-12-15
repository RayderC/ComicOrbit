import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { safeDownloadToFile } from "../lib/safeUrl.ts";
import { tmpDir } from "./helpers.mjs";

const DATA = crypto.randomBytes(300_000);
let server, port;
const hits = [];
// Behaviour per path: /flaky drops after 100 KB unless resumed; /norange ignores Range; /500; /big; /redirect-private
before(async () => {
  server = http.createServer((req, res) => {
    hits.push(`${req.url} ${req.headers.range ?? ""}`);
    const range = req.headers.range?.match(/bytes=(\d+)-/);
    if (req.url === "/500") { res.writeHead(500); return res.end("no"); }
    if (req.url === "/redirect-private") { res.writeHead(302, { Location: "http://127.0.0.1:1/x" }); return res.end(); }
    if (req.url === "/redirect") { res.writeHead(307, { Location: "/flaky" }); return res.end(); }
    if (req.url === "/big") { res.writeHead(200, { "Content-Length": String(10_000_000) }); return res.end(); }
    const start = range && req.url !== "/norange" ? Number(range[1]) : 0;
    const body = DATA.subarray(start);
    res.writeHead(start ? 206 : 200, {
      "Content-Length": String(body.length),
      "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="Saga 001.cbz"',
      ...(start ? { "Content-Range": `bytes ${start}-${DATA.length - 1}/${DATA.length}` } : {}),
    });
    const dropping = (req.url === "/flaky" || req.url === "/norange") && hits.filter((h) => h.startsWith(req.url)).length <= 1;
    if (dropping) { res.write(body.subarray(0, 100_000)); setTimeout(() => res.socket.destroy(), 50); return; }
    res.end(body);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  port = server.address().port;
});
after(() => server.close());

// The download code refuses private addresses, so the test talks to a public-looking IP that this fetch sends to the local server.
const PUBLIC = "http://93.184.216.34";
const fetchImpl = (url, init) => fetch(url.replace(PUBLIC, `http://127.0.0.1:${port}`), init);
const opts = { maxBytes: 5_000_000, fetchImpl, idleMs: 5000 };

test("a dropped connection resumes with a Range request and the file comes out whole", async () => {
  hits.length = 0;
  const dest = path.join(tmpDir("dl"), "f");
  const r = await safeDownloadToFile(`${PUBLIC}/redirect`, dest, opts);
  assert.equal(r.bytes, DATA.length);
  assert.equal(r.fileName, "Saga 001.cbz");
  assert.deepEqual(fs.readFileSync(dest), DATA);
  assert.ok(hits.some((h) => /bytes=100000-/.test(h)), `resumed from 100000: ${hits.join(" | ")}`);
});

test("a server that ignores Range: starts over and still ends up whole", async () => {
  hits.length = 0;
  const dest = path.join(tmpDir("dl"), "f");
  await safeDownloadToFile(`${PUBLIC}/norange`, dest, opts);
  assert.deepEqual(fs.readFileSync(dest), DATA);
});

test("errors: 500, too large, redirect to a private address; nothing left on disk", async () => {
  for (const [p, re] of [["/500", /500/], ["/big", /too large/], ["/redirect-private", /disallowed/]]) {
    const dest = path.join(tmpDir("dl"), "f");
    await assert.rejects(safeDownloadToFile(`${PUBLIC}${p}`, dest, opts), re);
    assert.ok(!fs.existsSync(dest), `${p} left a file`);
  }
});

test("a direct private address is refused before any request", async () => {
  await assert.rejects(safeDownloadToFile(`http://127.0.0.1:${port}/flaky`, path.join(tmpDir("dl"), "f"), { maxBytes: 1e6 }), /disallowed/);
});
