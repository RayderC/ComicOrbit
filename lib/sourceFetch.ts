// Network access for download sources. When Admin → Download sources has a proxy set (the home
// server's VPN), every request to a source goes through it; everything else in the app stays direct.
import { ProxyAgent, fetch as undiciFetch } from "undici";
import { getSiteConfig } from "./db";
import { isSafeExternalUrlResolved, type FetchLike } from "./safeUrl";

export const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

let agent: { url: string; agent: ProxyAgent } | null = null;

/** The proxy URL from settings, if one is set and well-formed. */
export function downloadProxy(): string {
  const raw = (getSiteConfig().DOWNLOAD_PROXY || process.env.DOWNLOAD_PROXY || "").trim();
  if (!raw) return "";
  try {
    const u = new URL(raw);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : "";
  } catch { return ""; }
}

function proxied(proxyUrl: string): ProxyAgent {
  if (agent?.url !== proxyUrl) {
    agent?.agent.close().catch(() => {});
    agent = { url: proxyUrl, agent: new ProxyAgent({ uri: proxyUrl, connectTimeout: 20_000 }) };
  }
  return agent.agent;
}

/** fetch for source traffic: through the download proxy when one is set. */
export const sourceFetch: FetchLike = async (url, init) => {
  const p = downloadProxy();
  if (!p) return fetch(url, init);
  // undici's own fetch, so the dispatcher matches the undici version that made it.
  return undiciFetch(url, { ...(init as object), dispatcher: proxied(p) } as Parameters<typeof undiciFetch>[1]) as unknown as Response;
};

/** fetch with a proxy given directly (the settings page's Test button, before it's saved). */
export function fetchVia(proxyUrl: string): FetchLike {
  return async (url, init) => {
    if (!proxyUrl) return fetch(url, init);
    const a = new ProxyAgent({ uri: proxyUrl, connectTimeout: 20_000 });
    try {
      const res = await undiciFetch(url, { ...(init as object), dispatcher: a } as Parameters<typeof undiciFetch>[1]);
      const body = Buffer.from(await res.arrayBuffer());
      return new Response(body, { status: res.status, headers: res.headers as unknown as HeadersInit });
    } finally {
      a.close().catch(() => {});
    }
  };
}

/** Plain GET of a page as text, through the proxy when set. Throws on non-2xx. */
export async function getText(url: string, opts: { timeoutMs?: number; headers?: Record<string, string>; signal?: AbortSignal; fetchImpl?: FetchLike } = {}): Promise<{ status: number; text: string; url: string }> {
  if (!(await isSafeExternalUrlResolved(url))) throw new Error("That address isn't allowed");
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? 30_000);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const res = await (opts.fetchImpl ?? sourceFetch)(url, {
    headers: { "User-Agent": BROWSER_UA, Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8", "Accept-Language": "en-US,en;q=0.9", ...opts.headers },
    signal,
    redirect: "follow",
  });
  const text = await res.text();
  return { status: res.status, text, url: res.url || url };
}
