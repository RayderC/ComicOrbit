"use client";

import Link from "next/link";
import { use, useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AdminsOnly } from "@/app/components/AdminsOnly";
import Icon from "@/app/components/Icon";
import Modal from "@/app/components/Modal";
import MissingVolumes from "@/app/components/MissingVolumes";
import { useMe } from "@/app/components/MeContext";
import { FOLLOWABLE, sourceLabel } from "@/lib/sourceLabels";

type Mode = "ltr" | "rtl" | "webtoon";
interface Series {
  id: number; title: string; type: "manga" | "comic"; source: string; source_url: string; description: string;
  cover_path: string; original_cover_path: string; status: string; reading_mode: Mode; series_folder: string;
  updated_at: string; tags: string[]; chapter_count: number;
  move: { status: "moving" | "done" | "error"; message?: string; done: number; total: number } | null;
}
interface Chapter { id: number; number: number; title: string; page_count: number; downloaded_at: string }

const STATUS = [
  { id: "ongoing", label: "Ongoing", hint: "New chapters still coming out" },
  { id: "completed", label: "Finished", hint: "The story is complete" },
  { id: "hiatus", label: "On hiatus", hint: "Paused for now" },
  { id: "unknown", label: "Not set", hint: "" },
];
const MODES: { id: Mode; label: string; hint: string }[] = [
  { id: "rtl", label: "Right to left", hint: "Most manga" },
  { id: "ltr", label: "Left to right", hint: "Comics" },
  { id: "webtoon", label: "Webtoon", hint: "One long vertical strip" },
];
const statusLabel = (s: string) => STATUS.find(x => x.id === s)?.label ?? "Not set";
const modeLabel = (m: string) => MODES.find(x => x.id === m)?.label ?? "Left to right";
const fmtDate = (d: string) => new Date(d.replace(" ", "T") + (d.includes("Z") ? "" : "Z")).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

type Sheet = null | "title" | "desc" | "status" | "type" | "mode" | "source" | "tags" | "cover" | "anilist" | { chapter: Chapter };

async function send(url: string, method: string, body?: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const r = await fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined }).catch(() => null);
  if (!r) return { ok: false, data: { message: "Couldn't reach the server" } };
  const data = await r.json().catch(() => ({}));
  return { ok: r.ok, data };
}

/** One series, everything editable: cover, details, where it gets chapters from, and each chapter. */
export default function SeriesEditor({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const me = useMe();
  const router = useRouter();
  const [s, setS] = useState<Series | null>(null);
  const [missing, setMissing] = useState(false);
  const [chapters, setChapters] = useState<Chapter[] | null>(null);
  const [tab, setTab] = useState<"chapters" | "cover">("chapters");
  const [sheet, setSheet] = useState<Sheet>(null);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<number>>(new Set());

  const load = useCallback(async () => {
    const r = await fetch(`/api/series/${id}`).catch(() => null);
    if (r?.status === 404) { setMissing(true); return; }
    if (r?.ok) setS(await r.json());
    const c = await fetch(`/api/series/${id}/chapters`).then(x => (x.ok ? x.json() : [])).catch(() => []);
    setChapters(Array.isArray(c) ? c : []);
  }, [id]);
  useEffect(() => { if (me.isAdmin) load(); }, [me.isAdmin, load]);

  // While the folder moves (type change), keep checking.
  useEffect(() => {
    if (s?.move?.status !== "moving") return;
    const t = setTimeout(load, 1500);
    return () => clearTimeout(t);
  }, [s, load]);

  const say = (text: string, bad = false) => { setNote({ text, bad }); setTimeout(() => setNote(n => (n?.text === text ? null : n)), 5000); };

  async function save(body: Record<string, unknown>, done = "Saved") {
    const r = await send(`/api/series/${id}`, "PUT", body);
    if (!r.ok) { say(String(r.data.message || "Couldn't save that"), true); return false; }
    setSheet(null);
    say(r.data.moving ? "Moving its folder… you can keep using the page." : done);
    await load();
    return true;
  }

  if (!me.isAdmin) return <AdminsOnly />;
  if (missing) return <div className="page page-narrow"><div className="empty-state"><p className="empty-title">That series isn&apos;t here any more</p><p className="empty-desc"><Link href="/series" className="text-link">Back to all series</Link></p></div></div>;
  if (!s) return <div className="loading">Loading…</div>;

  const following = FOLLOWABLE.some(f => f.id === s.source);
  const coverUrl = s.cover_path ? `/api/cover/${s.id}?v=${encodeURIComponent(s.updated_at)}` : "";

  async function checkNew() {
    const r = await send("/api/downloads", "POST", { series_id: s!.id });
    say(r.ok ? "Checking for new chapters. Progress shows at the top." : "Couldn't start the check", !r.ok);
  }
  async function remove(withFiles: boolean) {
    if (!confirm(withFiles
      ? `Delete "${s!.title}" and all its files from the disk? This can't be undone.`
      : `Remove "${s!.title}" from the library? Its files stay on the disk.`)) return;
    const r = await send(`/api/series/${s!.id}${withFiles ? "?files=true" : ""}`, "DELETE");
    if (r.ok) router.push("/series"); else say("Couldn't remove it", true);
  }
  async function deletePicked() {
    if (!picked.size || !confirm(`Delete ${picked.size} chapter${picked.size === 1 ? "" : "s"} and ${picked.size === 1 ? "its file" : "their files"}? This can't be undone.`)) return;
    await Promise.all([...picked].map(c => send(`/api/chapters/${c}`, "DELETE")));
    setPicked(new Set()); setSelecting(false);
    say("Deleted"); load();
  }

  return (
    <div className="page page-narrow">
      <Link href="/series" className="view-all-link"><Icon name="back" size={12} /> All series</Link>

      {s.move?.status === "moving" && (
        <div className="active-banner" style={{ marginTop: 12 }}>
          <span className="active-dot" /><span>Moving its folder to the {s.type === "comic" ? "manga" : "comics"} folder… {s.move.done} files</span>
        </div>
      )}
      {s.move?.status === "error" && <div className="active-banner error" style={{ marginTop: 12 }}><span className="active-dot" /><span>{s.move.message}</span></div>}

      <div className="edit-head">
        <button className={`edit-cover${coverUrl ? "" : " empty"}`} onClick={() => setSheet("cover")} aria-label="Change cover">
          {coverUrl && <img src={coverUrl} alt="" />}
          <span className="edit-cover-hint"><Icon name="image" size={12} /> {coverUrl ? "Change" : "Add a cover"}</span>
        </button>
        <div style={{ minWidth: 0, flex: 1 }}>
          <button className="edit-title-btn" onClick={() => setSheet("title")} title="Rename">
            <h1 className="dash-title">{s.title} <Icon name="edit" size={14} /></h1>
          </button>
          <p className="dash-subtitle">{s.chapter_count} chapter{s.chapter_count === 1 ? "" : "s"} · {s.type === "comic" ? "Comic" : "Manga"} · {sourceLabel(s.source)}</p>
          <div className="chip-row">
            <button className="mini-chip" onClick={() => setSheet("status")}>Status <b>{statusLabel(s.status)}</b></button>
            <button className="mini-chip" onClick={() => setSheet("type")}>Type <b>{s.type === "comic" ? "Comic" : "Manga"}</b></button>
            <button className="mini-chip" onClick={() => setSheet("mode")}>Reads <b>{modeLabel(s.reading_mode)}</b></button>
            <button className={`mini-chip${following ? "" : " ghost"}`} onClick={() => setSheet("source")}>{following ? <>New chapters from <b>{sourceLabel(s.source)}</b></> : "Not checking for new chapters"}</button>
            <button className={`mini-chip${s.tags.length ? "" : " ghost"}`} onClick={() => setSheet("tags")}>{s.tags.length ? <>Tags <b>{s.tags.slice(0, 3).join(", ")}{s.tags.length > 3 ? ` +${s.tags.length - 3}` : ""}</b></> : "Add tags"}</button>
          </div>
          <button className="edit-title-btn" onClick={() => setSheet("desc")} style={{ display: "block", width: "100%" }}>
            {s.description ? <p className="edit-desc">{s.description}</p> : <p className="edit-desc" style={{ fontStyle: "italic" }}>Add a description…</p>}
          </button>
          <div className="edit-actions">
            <Link href={`/library/${s.id}`} className="btn btn-secondary btn-sm"><Icon name="book" size={14} /> Open</Link>
            {following && <button className="btn btn-secondary btn-sm" onClick={checkNew}><Icon name="refresh" size={14} /> Check for new</button>}
            <Link href={`/upload?series=${s.id}`} className="btn btn-secondary btn-sm"><Icon name="upload" size={14} /> Upload chapters</Link>
            <button className="btn btn-secondary btn-sm" onClick={() => setSheet("anilist")}><Icon name="search" size={14} /> Fill in from AniList</button>
          </div>
        </div>
      </div>

      <div className="danger-zone" style={{ marginTop: 14 }}>
        <span className="text-muted" style={{ fontSize: 12, marginRight: "auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={s.series_folder}>Folder: <code style={{ fontSize: 11 }}>{s.series_folder || "—"}</code></span>
        <button className="btn btn-ghost btn-sm" onClick={() => remove(false)}>Remove from library</button>
        <button className="btn btn-danger btn-sm" onClick={() => remove(true)}><Icon name="trash" size={13} /> Delete with files</button>
      </div>

      {note && <div className={`active-banner${note.bad ? " error" : ""}`} role="status"><span className="active-dot" /><span>{note.text}</span></div>}

      {s.source === "getcomics" && <MissingVolumes seriesId={s.id} showCheck />}

      <div className="tabs">
        <button className={`tab ${tab === "chapters" ? "active" : ""}`} onClick={() => setTab("chapters")}>Chapters</button>
        <button className={`tab ${tab === "cover" ? "active" : ""}`} onClick={() => setTab("cover")}>Cover</button>
      </div>

      {tab === "chapters" && (
        !chapters ? <div className="loading">Loading…</div> : chapters.length === 0 ? (
          <div className="empty-state">
            <p className="empty-title">No chapters yet</p>
            <p className="empty-desc">{following ? "Check for new chapters, or " : ""}<Link href={`/upload?series=${s.id}`} className="text-link">upload your own files</Link>.</p>
          </div>
        ) : (
          <>
            <div className="manage-toolbar" style={{ justifyContent: "space-between" }}>
              <span className="text-muted" style={{ fontSize: 13 }}>{selecting ? `${picked.size} selected` : "Tap a chapter to renumber, rename, replace or delete it."}</span>
              <div style={{ display: "flex", gap: 6 }}>
                {selecting && <button className="btn btn-ghost btn-sm" onClick={() => setPicked(picked.size === chapters.length ? new Set() : new Set(chapters.map(c => c.id)))}>{picked.size === chapters.length ? "None" : "All"}</button>}
                {selecting && <button className="btn btn-danger btn-sm" disabled={!picked.size} onClick={deletePicked}><Icon name="trash" size={13} /> Delete</button>}
                <button className="btn btn-ghost btn-sm" onClick={() => { setSelecting(!selecting); setPicked(new Set()); }}>{selecting ? "Done" : "Select"}</button>
              </div>
            </div>
            <div className="ch-list">
              {chapters.map(c => (
                <button key={c.id} className={`ch-row${picked.has(c.id) ? " selected" : ""}`}
                  onClick={() => selecting ? setPicked(p => { const n = new Set(p); if (n.has(c.id)) n.delete(c.id); else n.add(c.id); return n; }) : setSheet({ chapter: c })}>
                  {selecting && <Icon name={picked.has(c.id) ? "check" : "plus"} size={14} />}
                  <span className="ch-num">#{c.number}</span>
                  <span className="ch-title">{c.title || `Chapter ${c.number}`}</span>
                  <span className="ch-meta">{c.page_count}p · {fmtDate(c.downloaded_at)}</span>
                </button>
              ))}
            </div>
          </>
        )
      )}

      {tab === "cover" && <CoverPanel s={s} chapters={chapters ?? []} onDone={(t, bad) => { say(t, bad); load(); }} />}


      {sheet === "title" && <TextSheet title="Title" value={s.title} max={255} onClose={() => setSheet(null)} onSave={v => v.trim() && save({ title: v.trim() })} />}
      {sheet === "desc" && <TextSheet title="Description" value={s.description} max={10000} long onClose={() => setSheet(null)} onSave={v => save({ description: v })} />}
      {sheet === "tags" && <TextSheet title="Tags" value={s.tags.join(", ")} max={4000} hint="Separate with commas, e.g. Action, Fantasy" onClose={() => setSheet(null)}
        onSave={v => save({ tags: v.split(",").map(t => t.trim()).filter(Boolean) })} />}
      {sheet === "status" && <ChoiceSheet title="Status" value={s.status} options={STATUS} onClose={() => setSheet(null)} onPick={v => save({ status: v })} />}
      {sheet === "mode" && <ChoiceSheet title="Reading direction" value={s.reading_mode} options={MODES} onClose={() => setSheet(null)} onPick={v => save({ readingMode: v })} />}
      {sheet === "type" && <ChoiceSheet title="Type" value={s.type} onClose={() => setSheet(null)} onPick={v => save({ type: v })}
        note="Changing this moves the series' folder between your Manga and Comics folders. Reading progress stays."
        options={[{ id: "manga", label: "Manga", hint: "Kept in the Manga folder" }, { id: "comic", label: "Comic", hint: "Kept in the Comics folder" }]} />}
      {sheet === "source" && <SourceSheet s={s} onClose={() => setSheet(null)} onSave={(source, url) => save({ source, source_url: url })} />}
      {sheet === "cover" && <Modal title="Cover" onClose={() => setSheet(null)}><CoverPanel s={s} chapters={chapters ?? []} compact onDone={(t, bad) => { say(t, bad); if (!bad) setSheet(null); load(); }} /></Modal>}
      {sheet === "anilist" && <AnilistSheet s={s} onClose={() => setSheet(null)} onDone={(t, bad) => { say(t, bad); if (!bad) setSheet(null); load(); }} />}
      {sheet && typeof sheet === "object" && <ChapterSheet s={s} c={sheet.chapter} onClose={() => setSheet(null)} onDone={(t, bad) => { say(t, bad); if (!bad) { setSheet(null); load(); } }} />}
    </div>
  );
}

function TextSheet({ title, value, max, long, hint, onClose, onSave }: {
  title: string; value: string; max: number; long?: boolean; hint?: string; onClose: () => void; onSave: (v: string) => unknown;
}) {
  const [v, setV] = useState(value);
  return (
    <Modal title={title} onClose={onClose} footer={<><button className="btn btn-ghost btn-sm" onClick={onClose}>Cancel</button><button className="btn btn-primary btn-sm" onClick={() => onSave(v)}>Save</button></>}>
      {long
        ? <textarea className="form-input" rows={8} value={v} maxLength={max} onChange={e => setV(e.target.value)} autoFocus style={{ resize: "vertical" }} />
        : <input className="form-input" value={v} maxLength={max} onChange={e => setV(e.target.value)} autoFocus onKeyDown={e => { if (e.key === "Enter") onSave(v); }} />}
      {hint && <p className="settings-hint" style={{ marginTop: 8 }}>{hint}</p>}
    </Modal>
  );
}

function ChoiceSheet({ title, value, options, note, onClose, onPick }: {
  title: string; value: string; options: { id: string; label: string; hint: string }[]; note?: string; onClose: () => void; onPick: (v: string) => unknown;
}) {
  return (
    <Modal title={title} onClose={onClose}>
      {note && <p className="settings-hint" style={{ marginBottom: 10 }}>{note}</p>}
      <div className="choice-list">
        {options.map(o => (
          <button key={o.id} className={`choice${o.id === value ? " active" : ""}`} onClick={() => (o.id === value ? onClose() : onPick(o.id))}>
            <span style={{ width: 16 }}>{o.id === value && <Icon name="check" size={14} />}</span>
            <span>{o.label}{o.hint && <small>{o.hint}</small>}</span>
          </button>
        ))}
      </div>
    </Modal>
  );
}

function SourceSheet({ s, onClose, onSave }: { s: Series; onClose: () => void; onSave: (source: string, url: string) => unknown }) {
  const [src, setSrc] = useState(s.source && s.source !== "upload" ? s.source : "upload");
  const [url, setUrl] = useState(s.source_url);
  const known = FOLLOWABLE.find(f => f.id === src);
  const other = src !== "upload" && !known; // e.g. Anna's: one file, nothing to follow
  return (
    <Modal title="New chapters" onClose={onClose} footer={<><button className="btn btn-ghost btn-sm" onClick={onClose}>Cancel</button><button className="btn btn-primary btn-sm" onClick={() => onSave(src, src === "upload" ? "" : url)}>Save</button></>}>
      <p className="settings-hint" style={{ marginBottom: 10 }}>Where ComicOrbit looks for new chapters of this series. It checks every few hours.</p>
      <div className="choice-list">
        <button className={`choice${src === "upload" ? " active" : ""}`} onClick={() => setSrc("upload")}>
          <span style={{ width: 16 }}>{src === "upload" && <Icon name="check" size={14} />}</span>
          <span>Nowhere<small>Only what you upload or add yourself</small></span>
        </button>
        {FOLLOWABLE.map(f => (
          <button key={f.id} className={`choice${src === f.id ? " active" : ""}`} onClick={() => setSrc(f.id)}>
            <span style={{ width: 16 }}>{src === f.id && <Icon name="check" size={14} />}</span>
            <span>{f.label}<small>{f.type === "comic" ? "Comics" : "Manga"}</small></span>
          </button>
        ))}
        {other && <div className="choice active"><span style={{ width: 16 }}><Icon name="check" size={14} /></span><span>{sourceLabel(src)}<small>Came from there as single files</small></span></div>}
      </div>
      {src !== "upload" && (
        <>
          <label className="form-label" style={{ marginTop: 14 }} htmlFor="src-url">Its address on {sourceLabel(src)}</label>
          <input id="src-url" className="form-input" value={url} onChange={e => setUrl(e.target.value)} placeholder="https://…" />
          {known && <p className="settings-hint" style={{ marginTop: 6 }}>{known.hint}</p>}
        </>
      )}
    </Modal>
  );
}

function ChapterSheet({ s, c, onClose, onDone }: { s: Series; c: Chapter; onClose: () => void; onDone: (t: string, bad?: boolean) => void }) {
  const [num, setNum] = useState(String(c.number));
  const [title, setTitle] = useState(c.title);
  async function saveIt() {
    const r = await send(`/api/chapters/${c.id}`, "PATCH", { number: num === "" ? undefined : Number(num), title });
    onDone(r.ok ? "Chapter saved" : String(r.data.message || "Couldn't save it"), !r.ok);
  }
  async function del() {
    if (!confirm(`Delete chapter ${c.number} and its file? This can't be undone.`)) return;
    const r = await send(`/api/chapters/${c.id}`, "DELETE");
    onDone(r.ok ? `Chapter ${c.number} deleted` : "Couldn't delete it", !r.ok);
  }
  async function asCover() {
    const r = await send(`/api/series/${s.id}/cover`, "POST", { chapterId: c.id, page: 0 });
    onDone(r.ok ? "Cover changed" : String(r.data.message || "Couldn't use that page"), !r.ok);
  }
  return (
    <Modal title={`Chapter ${c.number}`} onClose={onClose} footer={<><button className="btn btn-ghost btn-sm" onClick={onClose}>Cancel</button><button className="btn btn-primary btn-sm" onClick={saveIt}>Save</button></>}>
      <div style={{ display: "grid", gridTemplateColumns: "110px 1fr", gap: 10 }}>
        <div><label className="form-label" htmlFor="ch-num">Number</label><input id="ch-num" className="form-input" inputMode="decimal" value={num} onChange={e => setNum(e.target.value.replace(/[^0-9.]/g, ""))} /></div>
        <div><label className="form-label" htmlFor="ch-title">Title</label><input id="ch-title" className="form-input" value={title} maxLength={255} placeholder={`Chapter ${c.number}`} onChange={e => setTitle(e.target.value)} /></div>
      </div>
      <p className="settings-hint" style={{ marginTop: 8 }}>{c.page_count} pages · added {fmtDate(c.downloaded_at)}</p>
      <div className="edit-actions" style={{ marginTop: 14 }}>
        <Link href={`/library/${s.id}/read/${c.id}`} className="btn btn-secondary btn-sm"><Icon name="book" size={13} /> Read</Link>
        <button className="btn btn-secondary btn-sm" onClick={asCover}><Icon name="image" size={13} /> Use page 1 as cover</button>
        <Link href={`/upload?series=${s.id}&number=${c.number}&replace=1`} className="btn btn-secondary btn-sm"><Icon name="upload" size={13} /> Replace file</Link>
        <button className="btn btn-danger btn-sm" onClick={del}><Icon name="trash" size={13} /> Delete</button>
      </div>
    </Modal>
  );
}

/** Change the cover: drop or pick an image, or use a page from one of the chapters. */
function CoverPanel({ s, chapters, compact, onDone }: { s: Series; chapters: Chapter[]; compact?: boolean; onDone: (t: string, bad?: boolean) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [from, setFrom] = useState<number | "firsts">("firsts");

  function pickFile(f: File | undefined) {
    if (!f) return;
    if (!/^image\/(jpeg|png|webp|gif)$/.test(f.type)) { onDone("Use a JPG, PNG, WebP or GIF image", true); return; }
    if (f.size > 8 * 1024 * 1024) { onDone("That image is over 8 MB", true); return; }
    const reader = new FileReader();
    reader.onload = async () => {
      setBusy(true);
      const r = await send(`/api/series/${s.id}/cover`, "POST", { dataUrl: reader.result });
      setBusy(false);
      onDone(r.ok ? "Cover changed" : String(r.data.message || "Couldn't save that image"), !r.ok);
    };
    reader.readAsDataURL(f);
  }
  async function pickPage(chapterId: number, page: number) {
    setBusy(true);
    const r = await send(`/api/series/${s.id}/cover`, "POST", { chapterId, page });
    setBusy(false);
    onDone(r.ok ? "Cover changed" : String(r.data.message || "Couldn't use that page"), !r.ok);
  }
  async function revert() {
    const r = await send(`/api/series/${s.id}/cover`, "DELETE");
    onDone(r.ok ? "Back to the original cover" : "Couldn't change it back", !r.ok);
  }

  const chapter = typeof from === "number" ? chapters.find(c => c.id === from) : null;
  const tiles = chapter
    ? Array.from({ length: Math.min(chapter.page_count, 40) }, (_, i) => ({ chapterId: chapter.id, page: i, label: `p.${i + 1}` }))
    : chapters.slice(0, 30).map(c => ({ chapterId: c.id, page: 0, label: `#${c.number}` }));

  return (
    <div style={{ opacity: busy ? 0.6 : 1, pointerEvents: busy ? "none" : undefined }}>
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp,image/gif" hidden onChange={e => { pickFile(e.target.files?.[0]); e.target.value = ""; }} />
      <div className={`drop-zone${over ? " drop-zone--over" : ""}`} role="button" tabIndex={0}
        onClick={() => input.current?.click()} onKeyDown={e => { if (e.key === "Enter" || e.key === " ") input.current?.click(); }}
        onDragOver={e => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={e => { e.preventDefault(); setOver(false); pickFile(e.dataTransfer.files?.[0]); }}
        style={{ padding: compact ? "18px 12px" : undefined }}>
        <Icon name="image" size={22} />
        <div><b>Drop an image here</b> or tap to pick one</div>
        <div className="text-muted" style={{ fontSize: 12 }}>JPG, PNG, WebP or GIF, up to 8 MB</div>
      </div>

      {chapters.length > 0 && (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 8, margin: "16px 0 10px", flexWrap: "wrap" }}>
            <span style={{ fontWeight: 600, fontSize: 14 }}>Or use a page</span>
            <select className="form-input" style={{ width: "auto", marginLeft: "auto" }} value={String(from)} onChange={e => setFrom(e.target.value === "firsts" ? "firsts" : Number(e.target.value))} aria-label="Pages from">
              <option value="firsts">First page of each chapter</option>
              {chapters.slice(0, 500).map(c => <option key={c.id} value={c.id}>Pages of chapter {c.number}</option>)}
            </select>
          </div>
          <div className="page-pick">
            {tiles.map(t => (
              <button key={`${t.chapterId}-${t.page}`} onClick={() => pickPage(t.chapterId, t.page)} title="Use this page">
                <img src={`/api/read/${t.chapterId}/page/${t.page}`} alt="" loading="lazy" />
                <span>{t.label}</span>
              </button>
            ))}
          </div>
        </>
      )}
      {s.original_cover_path && (
        <div style={{ marginTop: 14 }}><button className="btn btn-ghost btn-sm" onClick={revert}>Go back to the original cover</button></div>
      )}
    </div>
  );
}

interface AniHit {
  id: number; title: string; altTitle: string; format: string; status: string; chapters: number | null; year: number | null;
  genres: string[]; description: string; cover?: string;
}
const FORMAT: Record<string, string> = { MANGA: "Manga", ONE_SHOT: "One-shot", NOVEL: "Novel" };
const ANI_STATUS: Record<string, string> = { RELEASING: "Ongoing", FINISHED: "Finished", HIATUS: "On hiatus", CANCELLED: "Cancelled", NOT_YET_RELEASED: "Not out yet" };

/** Search AniList for the series, pick the right one, then choose which details to copy over. */
function AnilistSheet({ s, onClose, onDone }: { s: Series; onClose: () => void; onDone: (t: string, bad?: boolean) => void }) {
  const [q, setQ] = useState(s.title);
  const [hits, setHits] = useState<AniHit[] | null>(null);
  const [error, setError] = useState("");
  const [pick, setPick] = useState<AniHit | null>(null);
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ description: !s.description, status: s.status === "unknown", tags: true, cover: !s.cover_path, title: false });

  const search = useCallback(async (text: string) => {
    if (!text.trim()) return;
    setError(""); setHits(null); setPick(null);
    const r = await fetch(`/api/anilist/search?q=${encodeURIComponent(text.trim())}`).catch(() => null);
    const d = await r?.json().catch(() => null);
    if (!r?.ok) { setError(d?.message || "Couldn't search AniList"); setHits([]); return; }
    setHits(Array.isArray(d) ? d : []);
  }, []);
  const first = useRef(false);
  useEffect(() => { if (!first.current) { first.current = true; search(s.title); } }, [search, s.title]);

  async function apply() {
    if (!pick) return;
    setBusy(true);
    const r = await send(`/api/series/${s.id}/anilist`, "POST", { anilistId: pick.id, fields: f });
    setBusy(false);
    if (!r.ok) { onDone(String(r.data.message || "Couldn't fill it in"), true); return; }
    const done = (r.data.done as string[]) ?? [];
    const msg = done.length ? `Filled in the ${done.join(", ")} from AniList.` : "Linked to AniList. Nothing else was changed.";
    onDone(r.data.coverError ? `${msg} ${r.data.coverError}` : msg, !!r.data.coverError && !done.length);
  }

  const meta = (h: AniHit) => [FORMAT[h.format] ?? h.format, h.year, h.chapters ? `${h.chapters} ch` : "", ANI_STATUS[h.status] ?? ""].filter(Boolean).join(" · ");
  const opt = (k: keyof typeof f, label: string, preview: string, disabled = false) => (
    <label className="check-row" style={{ alignItems: "flex-start", opacity: disabled ? 0.5 : 1 }}>
      <input type="checkbox" checked={f[k] && !disabled} disabled={disabled} onChange={e => setF({ ...f, [k]: e.target.checked })} style={{ marginTop: 2 }} />
      <span style={{ minWidth: 0 }}><b style={{ color: "var(--text)" }}>{label}</b>{preview && <small style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{preview}</small>}</span>
    </label>
  );

  return (
    <Modal title="Fill in from AniList" onClose={onClose} footer={pick ? <>
      <button className="btn btn-ghost btn-sm" onClick={() => setPick(null)}>Back</button>
      <button className="btn btn-primary btn-sm" disabled={busy} onClick={apply}>{busy ? "Filling in…" : "Fill in"}</button>
    </> : undefined}>
      {!pick ? (
        <>
          <form onSubmit={e => { e.preventDefault(); search(q); }} style={{ display: "flex", gap: 8, marginBottom: 10 }}>
            <input className="form-input" value={q} onChange={e => setQ(e.target.value)} placeholder="Series title" />
            <button className="btn btn-secondary btn-sm" type="submit">Search</button>
          </form>
          {s.type === "comic" && <p className="settings-hint" style={{ marginBottom: 10 }}>AniList has manga, manhwa and manhua. Western comics usually aren&apos;t on it.</p>}
          {error && <p className="form-error">{error}</p>}
          {hits === null ? <p className="settings-hint">Searching…</p> : !hits.length && !error ? <p className="settings-hint">No matches. Try a shorter or different title.</p> : (
            <div className="choice-list">
              {hits.map(h => (
                <button key={h.id} className="choice" onClick={() => setPick(h)} style={{ alignItems: "center" }}>
                  <span style={{ width: 40, height: 56, flexShrink: 0, borderRadius: 4, overflow: "hidden", background: "var(--surface-3)" }}>
                    {h.cover && <img src={`/api/proxy-img?url=${encodeURIComponent(h.cover)}`} alt="" loading="lazy" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />}
                  </span>
                  <span style={{ minWidth: 0 }}>{h.title}<small>{h.altTitle ? `${h.altTitle} · ` : ""}{meta(h)}</small></span>
                </button>
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          <div style={{ display: "flex", gap: 12, marginBottom: 14 }}>
            {pick.cover && <img src={`/api/proxy-img?url=${encodeURIComponent(pick.cover)}`} alt="" style={{ width: 64, height: 90, objectFit: "cover", borderRadius: 4, flexShrink: 0 }} />}
            <div style={{ minWidth: 0 }}>
              <b>{pick.title}</b>
              <p className="settings-hint" style={{ margin: "2px 0 0" }}>{meta(pick)}</p>
            </div>
          </div>
          <p className="settings-hint" style={{ marginBottom: 8 }}>Copy these onto <b>{s.title}</b>:</p>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {opt("description", "Description", pick.description ? pick.description.slice(0, 120) : "AniList has none", !pick.description)}
            {opt("status", "Status", ANI_STATUS[pick.status] ?? "AniList doesn't say", !["RELEASING", "FINISHED", "HIATUS"].includes(pick.status))}
            {opt("tags", "Genres as tags", pick.genres.length ? `${pick.genres.join(", ")} (added to the tags already there)` : "AniList has none", !pick.genres.length)}
            {opt("cover", "Cover", s.cover_path ? "Replaces the current cover. You can put the old one back on the Cover tab." : "", !pick.cover)}
            {opt("title", "Title", `Rename to "${pick.title}". The folder on disk keeps its name.`, pick.title === s.title)}
          </div>
        </>
      )}
    </Modal>
  );
}
