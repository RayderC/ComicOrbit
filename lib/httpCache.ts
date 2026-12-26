import fs from "fs";

/** A tag that changes whenever the file does, so a browser can ask "still the same?" instead of downloading it again. */
export function fileEtag(st: fs.Stats, part = ""): string {
  return `"${Math.floor(st.mtimeMs).toString(36)}-${st.size.toString(36)}${part && `-${part}`}"`;
}

/** Whether the browser already has this version. Cloudflare may weaken tags (W/"…") when it compresses. */
export function notModified(req: Request, etag: string): boolean {
  const sent = req.headers.get("if-none-match");
  return !!sent && sent.split(",").some((t) => t.trim().replace(/^W\//, "") === etag);
}
