import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanDescription, mapStatus, isAnilistImage } from "../lib/anilistMeta.ts";

test("AniList descriptions lose their HTML and entities", () => {
  assert.equal(cleanDescription("A <i>boy</i> &amp; his dog.<br><br><br>\n(Source: X)"), "A boy & his dog.\n\n\n(Source: X)".replace(/\n{3,}/g, "\n\n"));
  assert.equal(cleanDescription(null), "");
});

test("AniList statuses map onto ComicOrbit's", () => {
  assert.equal(mapStatus("RELEASING"), "ongoing");
  assert.equal(mapStatus("FINISHED"), "completed");
  assert.equal(mapStatus("HIATUS"), "hiatus");
  assert.equal(mapStatus("CANCELLED"), "unknown");
  assert.equal(mapStatus(undefined), "unknown");
});

test("Only AniList's image server passes the cover check", () => {
  assert.ok(isAnilistImage("https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx30013.jpg"));
  for (const bad of ["http://s4.anilist.co/file/x.jpg", "https://s4.anilist.co.evil.com/file/x.jpg", "https://s4.anilist.co:8443/file/x.jpg",
    "https://u:p@s4.anilist.co/file/x.jpg", "https://s4.anilist.co/other/x.jpg", "https://127.0.0.1/file/x.jpg", "nonsense"]) {
    assert.equal(isAnilistImage(bad), false, bad);
  }
});
