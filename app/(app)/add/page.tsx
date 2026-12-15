"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AdminsOnly } from "@/app/components/AdminsOnly";
import { useMe } from "@/app/components/MeContext";

interface SearchHit {
  source: string;
  type: string;
  title: string;
  url: string;
  cover?: string;
  description?: string;
  status?: string;
  tags?: string[];
  chapters_hint?: string;
  series_url?: string;
  series_title?: string;
  via?: string;
}

interface SeriesOption { id: number; title: string; type: string; }

const TABS = [
  { id: "mangafreak", label: "Manga", site: "MangaFreak", hint: "Manga chapters, page by page." },
  { id: "getcomics", label: "Comics", site: "GetComics", hint: "Comic issues, packs and collections as whole files. Follow series to get every issue and new ones as they come out." },
  { id: "annas", label: "Anna's Archive", site: "Anna's Archive", hint: "Comics, graphic novels and manga volumes as single files (CBR, CBZ, PDF)." },
] as const;

export default function AddSeriesPage() {
  const me = useMe();
  const router = useRouter();
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("mangafreak");
  const [q, setQ] = useState("");
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<SearchHit[] | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [adding, setAdding] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [series, setSeries] = useState<SeriesOption[]>([]);
  const [into, setInto] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!me.isAdmin) return;
    fetch("/api/series").then(r => (r.ok ? r.json() : [])).then((rows: SeriesOption[]) => setSeries(rows)).catch(() => {});
  }, [me.isAdmin]);

  async function doSearch(e?: React.FormEvent, source = tab) {
    e?.preventDefault();
    if (!q.trim()) return;
    setSearching(true);
    setResults(null);
    setErrors([]);
    setErr("");
    try {
      const u = new URL("/api/search", window.location.origin);
      u.searchParams.set("q", q);
      u.searchParams.set("source", source);
      const r = await fetch(u);
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.message || "Search failed");
      setResults(data.results || []);
      setErrors(data.errors || []);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSearching(false);
    }
  }

  function switchTab(id: typeof tab) {
    setTab(id);
    setResults(null);
    setErrors([]);
    if (q.trim()) doSearch(undefined, id);
  }

  /** mode: "new" (this result as its own series), "follow" (the whole series it belongs to), "into" (into an existing series). */
  async function add(hit: SearchHit, mode: "new" | "follow" | "into") {
    const key = `${mode}:${hit.url}`;
    setAdding(key);
    setErr("");
    try {
      const follow = mode === "follow" && hit.series_url;
      const body: Record<string, unknown> = {
        title: follow ? hit.series_title || hit.title : hit.title,
        source: hit.source,
        source_url: follow ? hit.series_url : hit.url,
        description: follow ? "" : hit.description || "",
        cover: hit.cover || "",
      };
      if (mode === "into") {
        if (!into[hit.url]) throw new Error("Pick the series to add it to");
        body.into_series_id = Number(into[hit.url]);
      }
      const r = await fetch("/api/series", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message || "Couldn't add it");
      router.push("/downloads");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setAdding(null);
    }
  }

  if (!me.isAdmin) return <AdminsOnly />;
  const current = TABS.find(t => t.id === tab)!;

  return (
    <div className="page">
      <div className="dash-header">
        <div>
          <h1 className="dash-title">Add series</h1>
          <p className="dash-subtitle">Search a source, then queue downloads. Have the files already? <Link href="/upload">Upload them</Link>.</p>
        </div>
      </div>

      <div className="chip-wrap" role="tablist" style={{ marginBottom: 12 }}>
        {TABS.map(t => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id}
            className={`filter-chip${tab === t.id ? " filter-chip--active" : ""}`} onClick={() => switchTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      <p className="settings-hint" style={{ marginBottom: 12 }}>{current.hint}</p>

      <form onSubmit={doSearch} style={{ display: "flex", gap: "10px", marginBottom: "24px", maxWidth: "780px" }}>
        <input
          className="form-input"
          type="search"
          placeholder={`Search ${current.site}…`}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          required
        />
        <button type="submit" className="btn btn-primary" disabled={searching || !q.trim()}>
          {searching ? "Searching…" : "Search"}
        </button>
      </form>

      {err && <p className="form-error" style={{ marginBottom: "16px" }}>{err}</p>}
      {errors.map((m) => <p key={m} className="form-error" style={{ marginBottom: 8 }}>{m}</p>)}

      {searching && <div className="loading">Searching {current.site}… this can take a few seconds.</div>}

      {results === null && !searching && (
        <div className="empty-state">
          <div className="empty-icon">⌕</div>
          <p className="empty-title">Start a search</p>
          <p className="empty-desc">Type a title above to search {current.site}.</p>
        </div>
      )}
      {results?.length === 0 && !searching && errors.length === 0 && (
        <div className="empty-state">
          <p className="empty-title">Nothing found</p>
          <p className="empty-desc">Try fewer words, or another tab.</p>
        </div>
      )}

      {results?.map((hit) => (
        <div key={`${hit.source}::${hit.url}`} className="search-result">
          <div className="search-result-cover">
            {hit.cover ? (
              <img
                src={`/api/proxy-img?url=${encodeURIComponent(hit.cover)}`}
                alt={hit.title}
                loading="lazy"
              />
            ) : null}
          </div>
          <div className="search-result-body">
            <div className="search-result-title">{hit.title}</div>
            <div className="search-result-meta">
              <span style={{ color: "var(--text-subtle)", fontFamily: "var(--font-mono)" }}>{`// ${current.site}${hit.via ? ` ${hit.via}` : ""}`}</span>
              {hit.status && hit.status !== "unknown" && <span className={`status-badge status-${hit.status}`}>{hit.status}</span>}
              {hit.tags?.slice(0, 4).map((t) => <span key={t} className="tag">{t}</span>)}
            </div>
            {hit.description && (
              <p className="search-result-desc">{hit.description}</p>
            )}
            {hit.chapters_hint && (
              <p className="search-result-desc" style={{ fontFamily: "var(--font-mono)" }}>{hit.chapters_hint}</p>
            )}
            {series.length > 0 && (
              <div className="add-into">
                <select className="form-input admin-select" aria-label="Add to which series" value={into[hit.url] ?? ""}
                  onChange={e => setInto(m => ({ ...m, [hit.url]: e.target.value }))}>
                  <option value="">Add to a series you have…</option>
                  {series.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}
                </select>
                <button className="btn btn-ghost btn-sm" disabled={!into[hit.url] || adding === `into:${hit.url}`} onClick={() => add(hit, "into")}>
                  {adding === `into:${hit.url}` ? "Adding…" : "Add"}
                </button>
              </div>
            )}
          </div>
          <div className="search-result-actions">
            {hit.series_url && (
              <button className="btn btn-primary btn-sm" disabled={adding === `follow:${hit.url}`} onClick={() => add(hit, "follow")}
                title={`Every issue of ${hit.series_title}, and new ones as they come out`}>
                {adding === `follow:${hit.url}` ? "Adding…" : "Follow series"}
              </button>
            )}
            <button className={`btn ${hit.series_url ? "btn-secondary" : "btn-primary"} btn-sm`} disabled={adding === `new:${hit.url}`} onClick={() => add(hit, "new")}>
              {adding === `new:${hit.url}` ? "Adding…" : hit.series_url ? "Just this" : "+ Queue"}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
