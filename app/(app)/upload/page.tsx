"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AdminsOnly } from "@/app/components/AdminsOnly";
import { useMe } from "@/app/components/MeContext";
import { guessChapterNumber, assignNumbers } from "@/lib/chapterNumber";
import AddTabs from "@/app/components/AddTabs";

/** Pieces small enough for Cloudflare's 100 MB request limit, with room to spare. */
const PIECE = 25 * 1024 * 1024;
const IMAGE = /\.(jpe?g|png|webp|gif)$/i;
const ACCEPT = ".cbz,.zip,.cbr,.rar,.pdf,.jpg,.jpeg,.png,.webp,.gif";
const ACCEPTED = /\.(cbz|zip|cbr|rar|pdf|jpe?g|png|webp|gif)$/i;

interface SeriesOption { id: number; title: string; type: string; }
type RowStatus = "ready" | "uploading" | "converting" | "done" | "error" | "cancelled";
interface Row {
  key: string;
  files: File[];
  images: boolean;
  number: string;
  title: string;
  status: RowStatus;
  sent: number;
  message: string;
}

export default function UploadPage() {
  return <Suspense fallback={<div className="loading">Loading…</div>}><Upload /></Suspense>;
}

const size = (n: number) => n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`;
const rowBytes = (r: Row) => r.files.reduce((a, f) => a + f.size, 0);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function Upload() {
  const me = useMe();
  const params = useSearchParams();
  const [series, setSeries] = useState<SeriesOption[]>([]);
  const [mode, setMode] = useState<"existing" | "new">("existing");
  const [seriesId, setSeriesId] = useState(params?.get("series") ?? "");
  const [filter, setFilter] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [newType, setNewType] = useState<"manga" | "comic">("comic");
  const [newMode, setNewMode] = useState("ltr");
  const [newDesc, setNewDesc] = useState("");
  const [existing, setExisting] = useState<number[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  // From a chapter's "Replace file": that number, replacing what's there.
  const fixedNumber = params?.get("number") ?? "";
  const [replace, setReplace] = useState(params?.get("replace") === "1");
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState("");
  const [doneSeries, setDoneSeries] = useState<number | null>(null);
  const [drag, setDrag] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef<{ cancelled: boolean; uploadId?: string }>({ cancelled: false });

  useEffect(() => {
    if (!me.isAdmin) return;
    fetch("/api/series").then(r => (r.ok ? r.json() : [])).then((d: SeriesOption[]) => {
      setSeries(d);
      if (d.length === 0) setMode("new");
    }).catch(() => {});
  }, [me.isAdmin]);

  // The chapters a series already has, so new numbers don't collide.
  useEffect(() => {
    if (mode !== "existing" || !seriesId) { setExisting([]); return; }
    fetch(`/api/series/${seriesId}/chapters`).then(r => (r.ok ? r.json() : [])).then((d: { number: number }[]) => setExisting(d.map(c => c.number))).catch(() => setExisting([]));
  }, [mode, seriesId]);

  const seriesTitle = mode === "new" ? newTitle : series.find(s => String(s.id) === seriesId)?.title ?? "";

  /** Guesses numbers for rows the user hasn't typed into, keeping clear of what the series has. */
  function renumber(list: Row[]): Row[] {
    const guesses = list.map(r => r.number.trim() !== "" ? Number(r.number) : (r.images ? null : guessChapterNumber(r.files[0].name, seriesTitle)));
    const nums = assignNumbers(guesses, existing);
    return list.map((r, i) => (r.number.trim() !== "" ? r : { ...r, number: i === 0 && fixedNumber ? fixedNumber : String(nums[i]) }));
  }

  function addFiles(list: FileList | File[]) {
    const all = Array.from(list);
    const bad = all.filter(f => !ACCEPTED.test(f.name));
    setErr(bad.length ? `Skipped ${bad.length} file${bad.length === 1 ? "" : "s"} that aren't CBZ, ZIP, CBR, RAR, PDF or images: ${bad.slice(0, 3).map(f => f.name).join(", ")}` : "");
    const ok = all.filter(f => ACCEPTED.test(f.name));
    const imgs = ok.filter(f => IMAGE.test(f.name));
    const others = ok.filter(f => !IMAGE.test(f.name)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    setRows(prev => {
      const next = prev.filter(r => r.status !== "done");
      for (const f of others) {
        if (next.some(r => !r.images && r.files[0].name === f.name && r.files[0].size === f.size)) continue;
        next.push({ key: crypto.randomUUID(), files: [f], images: false, number: "", title: "", status: "ready", sent: 0, message: "" });
      }
      if (imgs.length) {
        // Loose images all go into one chapter.
        const row = next.find(r => r.images && r.status === "ready");
        if (row) row.files = [...row.files, ...imgs];
        else next.push({ key: crypto.randomUUID(), files: imgs, images: true, number: "", title: "", status: "ready", sent: 0, message: "" });
      }
      return renumber(next.map(r => ({ ...r })));
    });
  }

  const update = (key: string, patch: Partial<Row>) => setRows(prev => prev.map(r => (r.key === key ? { ...r, ...patch } : r)));

  /** Sends one file in pieces. Resumes from where the server got to after a dropped piece. */
  async function sendFile(file: File, onSent: (n: number) => void): Promise<string> {
    const id = crypto.randomUUID();
    cancelRef.current.uploadId = id;
    let offset = 0;
    let fails = 0;
    const base = `/api/upload/chunk?id=${id}&total=${file.size}&name=${encodeURIComponent(file.name)}`;
    while (offset < file.size || file.size === 0) {
      if (cancelRef.current.cancelled) throw new Error("Cancelled");
      const end = Math.min(offset + PIECE, file.size);
      let r: Response;
      try {
        r = await fetch(`${base}&offset=${offset}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file.slice(offset, end) });
      } catch {
        if (++fails > 6) throw new Error("Lost the connection to the server");
        await sleep(1000 * fails);
        // Same piece again: if part of it landed, the server answers 409 with where to carry on.
        continue;
      }
      const d = await r.json().catch(() => ({}));
      if (r.ok) {
        fails = 0;
        offset = d.received ?? end;
        onSent(offset);
        if (d.done) return id;
        continue;
      }
      if (r.status === 409 && typeof d.received === "number") { offset = d.received; onSent(offset); continue; }
      if (r.status === 423 || r.status >= 500 || r.status === 502 || r.status === 524) {
        if (++fails > 6) throw new Error(d.message || `The server said ${r.status}`);
        await sleep(1500 * fails);
        continue;
      }
      throw new Error(d.message || `Upload refused (${r.status})`);
    }
    throw new Error("Empty file");
  }

  async function waitForImport(jobId: string): Promise<{ ok: boolean; message: string }> {
    for (;;) {
      await sleep(1500);
      const r = await fetch(`/api/upload/import?job=${jobId}`);
      if (!r.ok) return { ok: false, message: "Lost track of the import. Check the series page." };
      const d = await r.json();
      if (d.status === "done") return { ok: true, message: d.message + (d.skipped?.length ? `, skipped ${d.skipped.length}` : "") };
      if (d.status === "error") return { ok: false, message: d.message };
    }
  }

  async function start() {
    setErr("");
    let sid = Number(seriesId);
    if (mode === "new") {
      if (!newTitle.trim()) { setErr("Give the new series a title"); return; }
    } else if (!sid) { setErr("Pick a series"); return; }
    const todo = rows.filter(r => r.status === "ready" || r.status === "error" || r.status === "cancelled");
    if (todo.length === 0) { setErr("Add some files first"); return; }
    for (const r of todo) {
      if (r.number.trim() !== "" && !Number.isFinite(Number(r.number))) { setErr(`"${r.number}" isn't a chapter number`); return; }
    }

    setRunning(true);
    cancelRef.current = { cancelled: false };
    try {
      if (mode === "new") {
        const r = await fetch("/api/upload/series", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: newTitle, type: newType, readingMode: newMode, description: newDesc }) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.message || "Couldn't make the series");
        sid = d.id;
        setSeries(s => [...s, { id: sid, title: newTitle.trim(), type: newType }]);
        setSeriesId(String(sid));
        setMode("existing");
      }
      for (const row of todo) {
        if (cancelRef.current.cancelled) { update(row.key, { status: "cancelled", message: "Cancelled" }); continue; }
        const total = rowBytes(row);
        update(row.key, { status: "uploading", sent: 0, message: "" });
        try {
          const ids: string[] = [];
          let before = 0;
          for (const f of row.files) {
            ids.push(await sendFile(f, n => update(row.key, { sent: before + n })));
            before += f.size;
          }
          update(row.key, { status: "converting", sent: total, message: row.files.some(f => /\.pdf$/i.test(f.name)) ? "Rendering the PDF's pages… big ones take a few minutes" : "Converting…" });
          const r = await fetch("/api/upload/import", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ seriesId: sid, uploadIds: ids, number: row.number.trim() === "" ? null : Number(row.number), title: row.title, replace }),
          });
          const d = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(d.message || "Import refused");
          const res = await waitForImport(d.jobId);
          update(row.key, { status: res.ok ? "done" : "error", message: res.message });
        } catch (e) {
          const msg = (e as Error).message;
          update(row.key, { status: msg === "Cancelled" ? "cancelled" : "error", message: msg });
        }
      }
      setDoneSeries(sid);
      fetch(`/api/series/${sid}/chapters`).then(r => (r.ok ? r.json() : [])).then((d: { number: number }[]) => setExisting(d.map(c => c.number))).catch(() => {});
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setRunning(false);
    }
  }

  function cancel() {
    cancelRef.current.cancelled = true;
    const id = cancelRef.current.uploadId;
    if (id) fetch(`/api/upload/chunk?id=${id}`, { method: "DELETE" }).catch(() => {});
  }

  if (!me.isAdmin) return <AdminsOnly />;
  const shown = series.filter(s => !filter || s.title.toLowerCase().includes(filter.toLowerCase()));
  const pending = rows.filter(r => r.status === "ready" || r.status === "error" || r.status === "cancelled").length;

  return (
    <div className="page page-narrow">
      <AddTabs active="upload" />

      <div className="card admin-card">
        <h2 className="section-title">1. Series</h2>
        <div className="chip-wrap" style={{ margin: "8px 0 12px" }}>
          <button type="button" className={`filter-chip${mode === "existing" ? " filter-chip--active" : ""}`} disabled={running || series.length === 0} onClick={() => setMode("existing")}>A series you have</button>
          <button type="button" className={`filter-chip${mode === "new" ? " filter-chip--active" : ""}`} disabled={running} onClick={() => setMode("new")}>New series</button>
        </div>
        {mode === "existing" ? (
          <div className="form-stack">
            {series.length > 12 && <input className="form-input" type="search" placeholder="Filter…" value={filter} onChange={e => setFilter(e.target.value)} />}
            <select className="form-input" value={seriesId} onChange={e => setSeriesId(e.target.value)} disabled={running} aria-label="Series">
              <option value="">Pick a series…</option>
              {shown.map(s => <option key={s.id} value={s.id}>{s.title}{s.type === "comic" ? " (comic)" : ""}</option>)}
            </select>
            {seriesId && <span className="form-hint">{existing.length ? `Has ${existing.length} chapter${existing.length === 1 ? "" : "s"}, up to ${Math.max(...existing)}.` : "No chapters yet."}</span>}
          </div>
        ) : (
          <div className="form-stack">
            <div className="form-group"><label className="form-label" htmlFor="up-title">Title</label>
              <input id="up-title" className="form-input" value={newTitle} onChange={e => setNewTitle(e.target.value)} maxLength={255} placeholder="Saga" autoComplete="off" /></div>
            <div className="flex gap-2" style={{ flexWrap: "wrap" }}>
              <div className="form-group"><label className="form-label" htmlFor="up-type">Kind</label>
                <select id="up-type" className="form-input admin-select" value={newType} onChange={e => { const t = e.target.value as "manga" | "comic"; setNewType(t); setNewMode(t === "manga" ? "rtl" : "ltr"); }}>
                  <option value="comic">Comic</option><option value="manga">Manga</option>
                </select></div>
              <div className="form-group"><label className="form-label" htmlFor="up-mode">Reading direction</label>
                <select id="up-mode" className="form-input admin-select" value={newMode} onChange={e => setNewMode(e.target.value)}>
                  <option value="ltr">Left to right</option><option value="rtl">Right to left</option><option value="webtoon">Webtoon (scroll)</option>
                </select></div>
            </div>
            <div className="form-group"><label className="form-label" htmlFor="up-desc">Description <span className="form-hint">(optional)</span></label>
              <textarea id="up-desc" className="form-input" rows={3} value={newDesc} onChange={e => setNewDesc(e.target.value)} maxLength={10000} /></div>
          </div>
        )}
      </div>

      <div className="card admin-card">
        <h2 className="section-title">2. Files</h2>
        <div
          className={`drop-zone${drag ? " drop-zone--over" : ""}`}
          onDragOver={e => { e.preventDefault(); setDrag(true); }}
          onDragLeave={() => setDrag(false)}
          onDrop={e => { e.preventDefault(); setDrag(false); if (!running) addFiles(e.dataTransfer.files); }}
          onClick={() => !running && inputRef.current?.click()}
          role="button" tabIndex={0}
          onKeyDown={e => { if (e.key === "Enter" || e.key === " ") inputRef.current?.click(); }}
        >
          <strong>Drop files here</strong> or tap to pick them
          <span className="form-hint">Each archive or PDF becomes a chapter (a pack of issues becomes one per issue). Loose images together become one chapter, in name order.</span>
          <input ref={inputRef} type="file" multiple accept={ACCEPT} hidden onChange={e => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
        </div>
        {err && <p className="form-error" role="alert" style={{ marginTop: 10 }}>{err}</p>}

        {rows.length > 0 && (
          <div className="upload-rows">
            {rows.map(r => {
              const total = rowBytes(r);
              const pct = total ? Math.round((r.sent / total) * 100) : 0;
              const locked = running || r.status === "done";
              return (
                <div key={r.key} className={`upload-row upload-row--${r.status}`}>
                  <div className="upload-row-name">
                    <span title={r.files.map(f => f.name).join("\n")}>{r.images ? `${r.files.length} images (${r.files[0].name}…)` : r.files[0].name}</span>
                    <span className="form-hint">{size(total)}</span>
                  </div>
                  <div className="upload-row-fields">
                    <label className="form-hint" htmlFor={`n-${r.key}`}>Ch.</label>
                    <input id={`n-${r.key}`} className="form-input upload-num" inputMode="decimal" value={r.number} disabled={locked}
                      onChange={e => update(r.key, { number: e.target.value })} />
                    <input className="form-input" placeholder="Title (optional)" value={r.title} disabled={locked} maxLength={255}
                      onChange={e => update(r.key, { title: e.target.value })} aria-label="Chapter title" />
                    {!locked && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRows(rs => rs.filter(x => x.key !== r.key))} aria-label="Remove">✕</button>}
                  </div>
                  {r.status !== "ready" && (
                    <div className="upload-row-status">
                      {(r.status === "uploading" || r.status === "converting") && (
                        <div className="progress-bar"><div className="progress-bar-fill" style={{ width: `${r.status === "converting" ? 100 : pct}%` }} /></div>
                      )}
                      <span className={r.status === "error" ? "form-error" : "form-hint"} role="status">
                        {r.status === "uploading" ? `Uploading ${pct}%` : r.message}
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {rows.length > 0 && (
          <div className="form-stack" style={{ marginTop: 12 }}>
            <label className="flex gap-2 items-center form-hint">
              <input type="checkbox" checked={replace} onChange={e => setReplace(e.target.checked)} disabled={running} />
              Replace chapters that already have the same number
            </label>
            <div className="flex gap-2">
              {!running && <button className="btn btn-primary" onClick={start} disabled={pending === 0}>Upload {pending} {pending === 1 ? "chapter" : "chapters"}</button>}
              {running && <button className="btn btn-secondary" onClick={cancel}>Cancel</button>}
              {!running && rows.some(r => r.status === "done") && <button className="btn btn-ghost" onClick={() => setRows(rs => rs.filter(r => r.status !== "done"))}>Clear finished</button>}
            </div>
            {doneSeries && !running && <p className="settings-hint"><Link href={`/library/${doneSeries}`}>Open the series →</Link></p>}
          </div>
        )}
      </div>
    </div>
  );
}
