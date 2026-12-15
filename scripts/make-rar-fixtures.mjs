// Makes the CBR fixtures in tests/fixtures with WinRAR's Rar.exe (run once; the results are committed).
//   node scripts/make-rar-fixtures.mjs "C:/Program Files/WinRAR/Rar.exe"
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { png, zip, tmpDir } from "../tests/helpers.mjs";

const rar = process.argv[2];
const out = path.resolve("tests/fixtures");
fs.mkdirSync(out, { recursive: true });

// 1. A plain CBR: 3 pages in a folder, named so only natural sorting gets the order right.
let d = tmpDir("rar1");
fs.mkdirSync(path.join(d, "Issue 4"));
for (const n of [1, 2, 10]) fs.writeFileSync(path.join(d, "Issue 4", `page${n}.png`), png(8, 12, [n * 20, 0, 0]));
fs.writeFileSync(path.join(d, "Thumbs.db"), "junk");
fs.rmSync(path.join(out, "plain.cbr"), { force: true });
execFileSync(rar, ["a", "-r", "-ep1", "-idq", path.join(out, "plain.cbr"), path.join(d, "*")]);

// 2. A RAR pack of two CBZ issues.
d = tmpDir("rar2");
await zip(path.join(d, "Saga 007.cbz"), [["01.png", png()], ["02.png", png()]]);
await zip(path.join(d, "Saga 008.cbz"), [["01.png", png()], ["02.png", png()], ["03.png", png()]]);
fs.rmSync(path.join(out, "pack.cbr"), { force: true });
execFileSync(rar, ["a", "-ep1", "-idq", path.join(out, "pack.cbr"), path.join(d, "*.cbz")]);

// 3. A password-protected CBR.
d = tmpDir("rar3");
fs.writeFileSync(path.join(d, "01.png"), png());
fs.rmSync(path.join(out, "locked.cbr"), { force: true });
execFileSync(rar, ["a", "-ep1", "-idq", "-pSECRET", path.join(out, "locked.cbr"), path.join(d, "01.png")]);

console.log(fs.readdirSync(out));
