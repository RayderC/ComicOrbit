import dns from "dns/promises";
import net from "net";

/**
 * Returns true if the URL is safe to fetch server-side.
 * Blocks private/loopback IP ranges to prevent SSRF attacks.
 *
 * Synchronous version: catches literal IP addresses and obvious bad hostnames
 * but does NOT resolve DNS. For paths that fetch arbitrary URLs, prefer
 * `isSafeExternalUrlResolved` which additionally checks the resolved IPs and
 * defends against DNS rebinding.
 */
export function isSafeExternalUrl(raw: string): boolean {
  let url: URL;
  try { url = new URL(raw); } catch { return false; }

  if (url.protocol !== "http:" && url.protocol !== "https:") return false;

  // Reject userinfo (URLs like https://attacker.com@internal/...).
  if (url.username || url.password) return false;

  const host = url.hostname.toLowerCase();
  if (!host) return false;
  const bare = host.replace(/\.$/, ""); // "localhost." resolves the same as "localhost"
  if (bare === "localhost" || bare.endsWith(".localhost")) return false;
  if (host === "::" || host === "[::]") return false;
  if (host === "::1" || host === "[::1]") return false;

  // Strip brackets for IPv6 host parsing.
  const ipCandidate = host.startsWith("[") && host.endsWith("]")
    ? host.slice(1, -1)
    : host;

  const ipFamily = net.isIP(ipCandidate);
  if (ipFamily === 4) {
    return !isPrivateIPv4(ipCandidate);
  }
  if (ipFamily === 6) {
    return !isPrivateIPv6(ipCandidate);
  }

  // Block ambiguous numeric hostnames (e.g. http://2130706433/ = 127.0.0.1).
  // After this, only true DNS hostnames remain — caller should resolve and
  // re-check via isSafeExternalUrlResolved for stronger guarantees.
  if (/^[0-9.]+$/.test(host) || /^0x/i.test(host) || /^[0-9]+$/.test(host)) {
    return false;
  }

  return true;
}

/**
 * Stronger SSRF check that resolves the hostname and verifies every resolved
 * IP is public. Defends against DNS rebinding and hostnames that point to
 * private space. Use this anywhere the URL ultimately comes from untrusted
 * input (proxies, scraper-supplied cover URLs, etc).
 */
export async function isSafeExternalUrlResolved(raw: string): Promise<boolean> {
  if (!isSafeExternalUrl(raw)) return false;

  let url: URL;
  try { url = new URL(raw); } catch { return false; }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");

  // Literal IPs already validated by isSafeExternalUrl.
  if (net.isIP(host)) return true;

  try {
    const records = await dns.lookup(host, { all: true });
    for (const r of records) {
      if (r.family === 4 && isPrivateIPv4(r.address)) return false;
      if (r.family === 6 && isPrivateIPv6(r.address)) return false;
    }
    return records.length > 0;
  } catch {
    return false;
  }
}

function isPrivateIPv4(addr: string): boolean {
  const parts = addr.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0) return true;                            // 0.0.0.0/8
  if (a === 10) return true;                           // 10.0.0.0/8
  if (a === 127) return true;                          // loopback
  if (a === 169 && b === 254) return true;             // link-local / AWS metadata
  if (a === 172 && b >= 16 && b <= 31) return true;    // 172.16.0.0/12
  if (a === 192 && b === 168) return true;             // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true;   // CGNAT 100.64.0.0/10
  // Only these two: the rest of 192.0.x.x is public, and WordPress serves GetComics covers from there.
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24, 192.0.2.0/24
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking 198.18.0.0/15
  if (a >= 224) return true;                           // multicast + reserved
  return false;
}

function isPrivateIPv6(addr: string): boolean {
  const lower = addr.toLowerCase();
  if (lower === "::" || lower === "::1") return true;

  // IPv4-mapped (::ffff:127.0.0.1) and IPv4-compatible (::127.0.0.1) IPv6.
  const mapped = lower.match(/^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIPv4(mapped[1]);
  // URL parsing rewrites [::ffff:127.0.0.1] as [::ffff:7f00:1], so the hex form has to be checked too.
  const hex = lower.match(/^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const hi = parseInt(hex[1], 16), lo = parseInt(hex[2], 16);
    return isPrivateIPv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }

  // Unique local fc00::/7.
  if (/^f[cd]/.test(lower)) return true;
  // Link-local fe80::/10.
  if (/^fe[89ab]/.test(lower)) return true;
  // Site-local fec0::/10 and multicast ff00::/8.
  if (/^fe[c-f]/.test(lower) || /^ff/.test(lower)) return true;
  // Discard prefix 100::/64.
  if (/^100:/.test(lower)) return true;
  return false;
}

const MAX_REDIRECTS = 5;

/** fetch, or a stand-in with the same shape (the download proxy's). */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Fetches an untrusted URL. Every redirect hop is re-checked, because a public URL can redirect to
 * an internal address, and the body is read with a hard size cap, because Content-Length can lie.
 */
export async function safeFetch(
  raw: string,
  opts: { maxBytes: number; timeoutMs: number; headers?: Record<string, string>; fetchImpl?: FetchLike },
): Promise<{ buffer: Buffer; contentType: string }> {
  const signal = AbortSignal.timeout(opts.timeoutMs);
  const doFetch = opts.fetchImpl ?? fetch;
  let url = raw;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!(await isSafeExternalUrlResolved(url))) throw new Error("disallowed url");
    const res = await doFetch(url, { headers: opts.headers, signal, redirect: "manual" });
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get("location");
      await res.body?.cancel();
      if (!next) throw new Error("redirect without a location");
      url = new URL(next, url).toString();
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`upstream returned ${res.status}`);
    }
    if (Number(res.headers.get("content-length") ?? 0) > opts.maxBytes) {
      await res.body?.cancel();
      throw new Error("response too large");
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > opts.maxBytes) {
          await reader.cancel();
          throw new Error("response too large");
        }
        chunks.push(value);
      }
    }
    return {
      buffer: Buffer.concat(chunks),
      contentType: (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase(),
    };
  }
  throw new Error("too many redirects");
}

/**
 * Streams an untrusted URL to a file, with the same checks as safeFetch: every redirect hop is
 * re-checked and the size is capped while reading. If the connection drops part way and the server
 * takes Range requests, it carries on from where it stopped (up to `resumeTries` times) instead of
 * starting over, which matters on slow file servers. The file is removed again if it fails.
 */
export async function safeDownloadToFile(
  raw: string,
  dest: string,
  opts: {
    maxBytes: number;
    headers?: Record<string, string>;
    signal?: AbortSignal;
    /** No byte for this long counts as a stall. */
    idleMs?: number;
    onProgress?: (received: number, total: number) => void;
    fetchImpl?: FetchLike;
    resumeTries?: number;
  },
): Promise<{ url: string; bytes: number; contentType: string; fileName: string }> {
  const fs = await import("fs");
  const doFetch = opts.fetchImpl ?? fetch;
  let got = 0;
  let total = 0;
  let finalUrl = "";
  let contentType = "";
  let fileName = "";
  let tries = 0;
  let drops = 0;
  let lastGot = 0;
  const maxTries = opts.resumeTries ?? 6;

  // One request: from the start (following redirects), or a resume of finalUrl from `got`.
  const attempt = async (): Promise<void> => {
    const idle = new AbortController();
    const signal = opts.signal ? AbortSignal.any([opts.signal, idle.signal]) : idle.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poke = () => { clearTimeout(timer); timer = setTimeout(() => idle.abort(new Error("download stalled")), opts.idleMs ?? 60_000); };
    try {
      let url = finalUrl || raw;
      const resuming = got > 0 && !!finalUrl;
      let res: Response | null = null;
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        if (!(await isSafeExternalUrlResolved(url))) throw new Error("disallowed url");
        poke();
        const headers = { ...opts.headers, ...(resuming ? { Range: `bytes=${got}-` } : {}) };
        const r = await doFetch(url, { headers, signal, redirect: "manual" });
        if (r.status >= 300 && r.status < 400) {
          const next = r.headers.get("location");
          await r.body?.cancel();
          if (!next) throw new Error("redirect without a location");
          url = new URL(next, url).toString();
          continue;
        }
        res = r;
        break;
      }
      if (!res) throw new Error("too many redirects");
      if (!res.ok) {
        await res.body?.cancel();
        throw Object.assign(new Error(`upstream returned ${res.status}`), { fatal: !resuming });
      }
      let append = false;
      if (resuming && res.status === 206) {
        const start = Number(res.headers.get("content-range")?.match(/bytes (\d+)-/)?.[1] ?? -1);
        if (start !== got) { await res.body?.cancel(); throw Object.assign(new Error("the server resumed from the wrong place"), { fatal: true }); }
        append = true;
      } else {
        // A fresh start (or a server that ignores Range): from zero.
        got = 0;
        finalUrl = url;
        contentType = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
        const encoded = !!res.headers.get("content-encoding") && res.headers.get("content-encoding") !== "identity";
        total = encoded ? 0 : Number(res.headers.get("content-length") ?? 0);
        const cd = res.headers.get("content-disposition") ?? "";
        const fromHeader = safeDecode(cd.match(/filename\*=(?:UTF-8'')?([^;]+)/i)?.[1] ?? "").trim()
          || cd.match(/filename="?([^";]+)"?/i)?.[1]?.trim() || "";
        const fromUrl = safeDecode(new URL(url).pathname.split("/").pop() ?? "");
        fileName = (fromHeader || fromUrl).replace(/[\\/\x00-\x1f]/g, "_").slice(0, 255);
      }
      if (total > opts.maxBytes) {
        await res.body?.cancel();
        throw Object.assign(new Error("file too large"), { fatal: true });
      }
      const out = fs.createWriteStream(dest, { flags: append ? "a" : "w" });
      try {
        if (res.body) {
          const reader = res.body.getReader();
          for (;;) {
            poke();
            const { done, value } = await reader.read();
            if (done) break;
            got += value.length;
            if (got > opts.maxBytes) {
              await reader.cancel();
              throw Object.assign(new Error("file too large"), { fatal: true });
            }
            if (!out.write(value)) await new Promise<void>((r) => out.once("drain", () => r()));
            opts.onProgress?.(got, total);
          }
        }
      } finally {
        await new Promise<void>((r) => out.end(() => r()));
      }
      if (total && got < total) throw new Error(`download cut short (${got} of ${total} bytes)`);
      if (total && got > total) throw Object.assign(new Error("got more than the file size"), { fatal: true });
    } catch (e) {
      if (idle.signal.aborted && !opts.signal?.aborted) throw new Error("download stalled");
      throw e;
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    for (;;) {
      try {
        await attempt();
        return { url: finalUrl, bytes: got, contentType, fileName };
      } catch (e) {
        const err = e as Error & { fatal?: boolean };
        // Give up on: a cancel, anything final, or a drop before any byte arrived (nothing to resume).
        // Tries only count when nothing new arrived since the last drop, so a slow, flaky server that
        // keeps making progress gets to finish (within an overall cap).
        if (got > lastGot) { lastGot = got; tries = 0; }
        if (opts.signal?.aborted || err.fatal || err.message === "disallowed url" || got === 0 || !finalUrl || ++tries > maxTries || ++drops > 200) throw e;
        console.warn(`[download] ${err.message}; resuming from ${got} bytes${tries > 1 ? ` (try ${tries})` : ""}`);
        await new Promise((r) => setTimeout(r, Math.min(15_000, 1000 * 2 ** tries)));
      }
    }
  } catch (e) {
    fs.rmSync(dest, { force: true });
    throw e;
  }
}

function safeDecode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}
