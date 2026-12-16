// Admin → Download sources.
//   GET            the settings (the member key only as set / not set)
//   PUT  {..}      saves them
//   POST ?test=getcomics|anidream|annas|libgen|proxy   tries one with a real request and says what happened
import type { NextApiRequest, NextApiResponse } from "next";
import { getApiSession } from "../../../lib/auth";
import { checkCsrf } from "../../../lib/csrf";
import { getSiteConfig, setSiteConfigKey } from "../../../lib/db";
import { checkRateLimit } from "../../../lib/rateLimit";
import { fetchVia, downloadProxy } from "../../../lib/sourceFetch";

export const config = { api: { bodyParser: { sizeLimit: "16kb" } } };

const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

function read() {
  const c = getSiteConfig();
  return {
    GETCOMICS_DOMAIN: c.GETCOMICS_DOMAIN || "getcomics.org",
    ANIDREAM_DOMAIN: c.ANIDREAM_DOMAIN || "anidream.to",
    ANNAS_DOMAIN: c.ANNAS_DOMAIN || "annas-archive.gl",
    LIBGEN_MIRRORS: c.LIBGEN_MIRRORS || "libgen.li,libgen.gl,libgen.vg,libgen.la,libgen.bz",
    DOWNLOAD_PROXY: c.DOWNLOAD_PROXY || "",
    FLARESOLVERR_URL: c.FLARESOLVERR_URL || "",
    memberKeySet: !!(c.ANNAS_MEMBER_KEY || "").trim(),
  };
}

function cleanHost(v: unknown, label: string): string {
  const h = String(v ?? "").trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "").toLowerCase();
  if (!HOST.test(h)) throw new Error(`${label} should be a site name like example.org`);
  return h;
}

function cleanUrl(v: unknown, label: string): string {
  const s = String(v ?? "").trim();
  if (!s) return "";
  let u: URL;
  try { u = new URL(s); } catch { throw new Error(`${label} should be an address like http://192.168.1.117:8888`); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(`${label} must start with http:// or https://`);
  if (u.username || u.password) throw new Error(`${label} can't have a password in it`);
  return u.toString().replace(/\/$/, "");
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = await getApiSession(req, res);
  if (!session.user?.isAdmin) { res.status(403).json({ message: "Forbidden" }); return; }

  if (req.method === "GET") { res.json(read()); return; }
  if (!checkCsrf(req)) { res.status(403).json({ message: "Forbidden" }); return; }

  if (req.method === "PUT") {
    const b = req.body ?? {};
    try {
      const updates: Record<string, string> = {};
      if ("GETCOMICS_DOMAIN" in b) updates.GETCOMICS_DOMAIN = cleanHost(b.GETCOMICS_DOMAIN, "GetComics");
      if ("ANIDREAM_DOMAIN" in b) updates.ANIDREAM_DOMAIN = cleanHost(b.ANIDREAM_DOMAIN, "AniDream");
      if ("ANNAS_DOMAIN" in b) updates.ANNAS_DOMAIN = cleanHost(b.ANNAS_DOMAIN, "Anna's Archive");
      if ("LIBGEN_MIRRORS" in b) {
        const list = String(b.LIBGEN_MIRRORS ?? "").split(/[\s,]+/).filter(Boolean).map((h) => cleanHost(h, "Each Libgen mirror"));
        if (list.length === 0) throw new Error("Give at least one Libgen mirror");
        updates.LIBGEN_MIRRORS = [...new Set(list)].slice(0, 20).join(",");
      }
      if ("DOWNLOAD_PROXY" in b) updates.DOWNLOAD_PROXY = cleanUrl(b.DOWNLOAD_PROXY, "The proxy");
      if ("FLARESOLVERR_URL" in b) updates.FLARESOLVERR_URL = cleanUrl(b.FLARESOLVERR_URL, "FlareSolverr");
      if ("ANNAS_MEMBER_KEY" in b) {
        const k = String(b.ANNAS_MEMBER_KEY ?? "").trim();
        if (k.length > 200 || /\s/.test(k)) throw new Error("That doesn't look like a member key");
        updates.ANNAS_MEMBER_KEY = k;
      }
      for (const [k, v] of Object.entries(updates)) setSiteConfigKey(k, v);
    } catch (e) {
      res.status(400).json({ message: (e as Error).message }); return;
    }
    res.json(read());
    return;
  }

  if (req.method === "POST") {
    if (!checkRateLimit(`sources-test:${session.user.id}`, 10, 60_000)) {
      res.status(429).json({ message: "Too many tests. Try again in a minute." }); return;
    }
    const what = String(req.query.test ?? "");
    const started = Date.now();
    try {
      let text = "";
      if (what === "proxy") {
        const proxy = cleanUrl(req.body?.DOWNLOAD_PROXY ?? downloadProxy(), "The proxy");
        if (!proxy) throw new Error("No proxy set");
        const ip = async (via: string) => {
          const r = await fetchVia(via)("https://api.ipify.org?format=json", { signal: AbortSignal.timeout(20_000) });
          return ((await r.json()) as { ip: string }).ip;
        };
        const [direct, viaProxy] = await Promise.all([ip(""), ip(proxy)]);
        if (direct === viaProxy) throw new Error(`The proxy answers, but traffic still leaves from your own address (${direct}). Is the VPN up?`);
        text = `Works. Downloads leave from ${viaProxy} instead of ${direct}.`;
      } else if (what === "getcomics" || what === "annas") {
        const { getSource } = await import("../../../lib/downloader/sources");
        const hits = await getSource(what).search("batman");
        if (hits.length === 0) throw new Error("It answered, but found nothing for \"batman\"");
        const via = hits[0].via ? ` (${hits[0].via}, Anna's own search is behind a bot check)` : "";
        text = `Works: ${hits.length} results for "batman"${via}.`;
      } else if (what === "anidream") {
        const { getSource } = await import("../../../lib/downloader/sources");
        const src = getSource("anidream");
        const hits = await src.search("one piece");
        if (hits.length === 0) throw new Error("AniList answered, but AniDream had none of the results for \"one piece\"");
        const chs = await src.listChapters(hits[0].url);
        if (chs.length === 0) throw new Error(`Found "${hits[0].title}" but couldn't read its chapter list`);
        text = `Works: ${hits.length} results for "one piece"; "${hits[0].title}" has ${chs.length} chapters.`;
      } else if (what === "libgen") {
        const { getText } = await import("../../../lib/sourceFetch");
        const mirrors = read().LIBGEN_MIRRORS.split(",");
        const lines: string[] = [];
        for (const m of mirrors) {
          try {
            const r = await getText(`https://${m}/index.php?req=batman&topics%5B%5D=c&res=25`, { timeoutMs: 20_000 });
            lines.push(`${m}: ${r.status < 400 && /md5=/.test(r.text) ? "OK" : `no (${r.status})`}`);
          } catch (e) { lines.push(`${m}: no (${(e as Error).message})`); }
        }
        text = lines.join(" · ");
      } else {
        res.status(400).json({ message: "Unknown test" }); return;
      }
      res.json({ ok: true, text, ms: Date.now() - started });
    } catch (e) {
      res.json({ ok: false, text: (e as Error).message || "Failed", ms: Date.now() - started });
    }
    return;
  }
  res.status(405).end();
}
