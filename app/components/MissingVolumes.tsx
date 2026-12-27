"use client";

import { useEffect, useState } from "react";

interface Volume { url: string; title: string; number: number; size: string }

/** Offers volumes the series' own page left out. Nothing is ticked to start with, and nothing downloads until asked. */
export default function MissingVolumes({ seriesId, showCheck = false }: { seriesId: number; showCheck?: boolean }) {
  const [volumes, setVolumes] = useState<Volume[]>([]);
  const [canCheck, setCanCheck] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const api = `/api/series/${seriesId}/missing`;

  useEffect(() => {
    fetch(api).then(r => (r.ok ? r.json() : null)).then(d => { if (d) { setVolumes(d.volumes); setCanCheck(d.canCheck); } }).catch(() => {});
  }, [api]);

  async function post(body: Record<string, unknown>) {
    setBusy(true); setMsg("");
    const r = await fetch(api, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setBusy(false);
    if (!r?.ok) { setMsg(d?.message || "Couldn't reach the server"); return null; }
    return d;
  }
  async function check() {
    const d = await post({ action: "check" });
    if (!d) return;
    setVolumes(d.volumes); setPicked(new Set());
    if (!d.volumes.length) setMsg("No missing volumes found.");
  }
  async function download() {
    const d = await post({ action: "download", urls: [...picked] });
    if (!d) return;
    setVolumes(v => v.filter(x => !picked.has(x.url))); setPicked(new Set());
    setMsg(`${d.queued} volume${d.queued === 1 ? "" : "s"} added to Downloads.`);
  }
  async function dismiss() {
    if (await post({ action: "dismiss" })) { setVolumes([]); setPicked(new Set()); }
  }
  const toggle = (url: string) => setPicked(p => { const n = new Set(p); if (!n.delete(url)) n.add(url); return n; });

  if (!volumes.length && !msg && !(showCheck && canCheck)) return null;
  return (
    <div style={{ margin: "14px 0" }}>
      {volumes.length > 0 && (
        <div className="active-banner" style={{ display: "block" }}>
          <p style={{ margin: "0 0 8px" }}><b>{volumes.length === 1 ? "A volume you don't have was found" : `${volumes.length} volumes you don't have were found`}</b>. Pick the ones to download.</p>
          {volumes.map(v => (
            <label key={v.url} style={{ display: "flex", gap: 8, alignItems: "center", padding: "6px 0", cursor: "pointer" }}>
              <input type="checkbox" checked={picked.has(v.url)} onChange={() => toggle(v.url)} />
              <span>{v.title}{v.size && <span className="text-muted"> · {v.size}</span>}</span>
            </label>
          ))}
          <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
            <button className="btn btn-primary btn-sm" disabled={busy || !picked.size} onClick={download}>{picked.size ? `Download ${picked.size}` : "Download"}</button>
            <button className="btn btn-ghost btn-sm" disabled={busy} onClick={dismiss}>Don&apos;t offer these</button>
          </div>
        </div>
      )}
      {showCheck && canCheck && !volumes.length && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={check}>{busy ? "Searching…" : "Find missing volumes"}</button>}
      {msg && <p className="settings-hint" role="status" style={{ marginTop: 8 }}>{msg}</p>}
    </div>
  );
}
