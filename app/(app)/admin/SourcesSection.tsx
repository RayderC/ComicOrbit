"use client";

import { useEffect, useState } from "react";

type Settings = {
  GETCOMICS_DOMAIN: string;
  ANIDREAM_DOMAIN: string;
  ANNAS_DOMAIN: string;
  LIBGEN_MIRRORS: string;
  DOWNLOAD_PROXY: string;
  FLARESOLVERR_URL: string;
  memberKeySet: boolean;
};
type Result = { ok: boolean; text: string };

const noFill = { "data-bwignore": "true", "data-1p-ignore": "true", "data-lpignore": "true", autoComplete: "off" } as const;

/** Where comics come from, and the VPN they can go through. Sites move domains, so these are settings, not code. */
export default function SourcesSection() {
  const [s, setS] = useState<Settings | null>(null);
  const [key, setKey] = useState("");
  const [msg, setMsg] = useState<Result | null>(null);
  const [saving, setSaving] = useState(false);
  const [tests, setTests] = useState<Record<string, Result | "running">>({});

  useEffect(() => { fetch("/api/admin/sources").then(r => r.json()).then(setS).catch(() => {}); }, []);
  if (!s) return null;
  const set = (k: keyof Settings) => (e: React.ChangeEvent<HTMLInputElement>) => setS({ ...s, [k]: e.target.value });

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true); setMsg(null);
    const body: Record<string, string> = {
      GETCOMICS_DOMAIN: s!.GETCOMICS_DOMAIN, ANIDREAM_DOMAIN: s!.ANIDREAM_DOMAIN, ANNAS_DOMAIN: s!.ANNAS_DOMAIN, LIBGEN_MIRRORS: s!.LIBGEN_MIRRORS,
      DOWNLOAD_PROXY: s!.DOWNLOAD_PROXY, FLARESOLVERR_URL: s!.FLARESOLVERR_URL,
    };
    if (key) body.ANNAS_MEMBER_KEY = key;
    const r = await fetch("/api/admin/sources", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (r.ok) { setS(d); setKey(""); setMsg({ ok: true, text: "Saved." }); }
    else setMsg({ ok: false, text: d.message || "Couldn't save." });
    setSaving(false);
  }

  async function clearKey() {
    const r = await fetch("/api/admin/sources", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ANNAS_MEMBER_KEY: "" }) });
    if (r.ok) setS(await r.json());
  }

  async function test(what: string) {
    setTests(t => ({ ...t, [what]: "running" }));
    const r = await fetch(`/api/admin/sources?test=${what}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(what === "proxy" ? { DOWNLOAD_PROXY: s!.DOWNLOAD_PROXY } : {}),
    });
    const d = await r.json().catch(() => ({ ok: false, text: "No answer" }));
    setTests(t => ({ ...t, [what]: { ok: !!d.ok, text: d.text || d.message || "Failed" } }));
  }

  const testBtn = (what: string) => {
    const t = tests[what];
    return (
      <span className="source-test">
        <button type="button" className="btn btn-ghost btn-sm" disabled={t === "running"} onClick={() => test(what)}>{t === "running" ? "Testing…" : "Test"}</button>
        {t && t !== "running" && <span className={t.ok ? "test-ok" : "form-error"} role="status">{t.text}</span>}
      </span>
    );
  };

  return (
    <div className="card admin-card" id="sources">
      <h2 className="section-title">Download sources</h2>
      <p className="settings-hint">Where comics and extra manga come from. These sites change their address now and then; when one stops working, put the new one here. Save before testing.</p>
      <form onSubmit={save} className="form-stack" style={{ marginTop: 12 }}>
        <div className="form-group">
          <label className="form-label" htmlFor="src-gc">GetComics</label>
          <input {...noFill} id="src-gc" className="form-input" value={s.GETCOMICS_DOMAIN} onChange={set("GETCOMICS_DOMAIN")} placeholder="getcomics.org" />
          {testBtn("getcomics")}
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor="src-ad">AniDream</label>
          <input {...noFill} id="src-ad" className="form-input" value={s.ANIDREAM_DOMAIN} onChange={set("ANIDREAM_DOMAIN")} placeholder="anidream.to" />
          <span className="form-hint">Manga, page by page. Searches go through AniList, then keep what AniDream has.</span>
          {testBtn("anidream")}
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor="src-aa">Anna&apos;s Archive</label>
          <input {...noFill} id="src-aa" className="form-input" value={s.ANNAS_DOMAIN} onChange={set("ANNAS_DOMAIN")} placeholder="annas-archive.gl" />
          <span className="form-hint">Its search often shows a bot check to servers. When it does, searches use Library Genesis&apos; comics section instead, which holds most of the same files.</span>
          {testBtn("annas")}
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor="src-lg">Library Genesis mirrors</label>
          <input {...noFill} id="src-lg" className="form-input" value={s.LIBGEN_MIRRORS} onChange={set("LIBGEN_MIRRORS")} placeholder="libgen.li, libgen.gl" />
          <span className="form-hint">Anna&apos;s Archive files are downloaded from these, tried in order. Separate them with commas.</span>
          {testBtn("libgen")}
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor="src-key">Anna&apos;s Archive member key <span className="form-hint">(optional)</span></label>
          <input {...noFill} id="src-key" type="password" className="form-input" value={key} onChange={e => setKey(e.target.value)} placeholder={s.memberKeySet ? "Set. Type a new one to change it." : "Not needed. Only if you have a membership."} />
          <span className="form-hint">With a membership, downloads use Anna&apos;s fast servers first, which also have files Libgen doesn&apos;t.</span>
          {s.memberKeySet && <div><button type="button" className="btn btn-ghost btn-sm" onClick={clearKey}>Remove key</button></div>}
        </div>
        <div className="form-group" style={{ paddingTop: 12, borderTop: "1px solid var(--border)" }}>
          <label className="form-label" htmlFor="src-proxy">Download through a proxy (VPN) <span className="form-hint">(optional)</span></label>
          <input {...noFill} id="src-proxy" className="form-input" value={s.DOWNLOAD_PROXY} onChange={set("DOWNLOAD_PROXY")} placeholder="http://192.168.1.117:8888" />
          <span className="form-hint">Every request to a download source goes through this HTTP proxy, such as gluetun&apos;s built-in one, so it leaves from the VPN. Leave it empty to download directly.</span>
          {testBtn("proxy")}
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor="src-fs">FlareSolverr <span className="form-hint">(optional)</span></label>
          <input {...noFill} id="src-fs" className="form-input" value={s.FLARESOLVERR_URL} onChange={set("FLARESOLVERR_URL")} placeholder="http://192.168.1.117:8191" />
          <span className="form-hint">If you run FlareSolverr, Anna&apos;s own search goes through it to get past the bot check.</span>
        </div>
        {msg && <p className={msg.ok ? "settings-hint" : "form-error"} role="status">{msg.text}</p>}
        <div><button className="btn btn-primary btn-sm" disabled={saving}>{saving ? "Saving…" : "Save"}</button></div>
      </form>
    </div>
  );
}
