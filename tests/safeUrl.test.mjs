import test from "node:test";
import assert from "node:assert/strict";
import { isSafeExternalUrl } from "../lib/safeUrl.ts";

test("WordPress's image servers are public; the reserved blocks beside them are not", () => {
  assert.ok(isSafeExternalUrl("https://192.0.77.2/cover.jpg"));
  for (const ip of ["192.0.0.1", "192.0.2.1", "192.168.1.1", "10.0.0.1", "127.0.0.1", "169.254.169.254"]) {
    assert.ok(!isSafeExternalUrl(`http://${ip}/`), ip);
  }
});
