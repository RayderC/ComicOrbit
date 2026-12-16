"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { AdminsOnly } from "@/app/components/AdminsOnly";
import Icon from "@/app/components/Icon";
import { useMe } from "@/app/components/MeContext";
import { sourceLabel } from "@/lib/sourceLabels";

interface Row {
  id: number; title: string; type: string; source: string; status: string;
  cover_path: string; chapter_count: number; updated_at: string; tags: string[];
}

const FILTERS = [
  { id: "all", label: "All", test: () => true },
  { id: "manga", label: "Manga", test: (r: Row) => r.type !== "comic" },
  { id: "comic", label: "Comics", test: (r: Row) => r.type === "comic" },
  { id: "nocover", label: "No cover", test: (r: Row) => !r.cover_path },
  { id: "empty", label: "No chapters", test: (r: Row) => r.chapter_count === 0 },
  { id: "manual", label: "Not checking for new", test: (r: Row) => !r.source || r.source === "upload" },
] as const;

/** Every series as a cover grid. Tap one to edit everything about it. */
export default function SeriesManager() {
  const me = useMe();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["id"]>("all");

  useEffect(() => {
    if (!me.isAdmin) return;
    fetch("/api/series").then(r => r.json()).then((d: Row[]) => setRows(Array.isArray(d) ? d : [])).catch(() => setRows([]));
  }, [me.isAdmin]);

  const shown = useMemo(() => {
    if (!rows) return [];
    const f = FILTERS.find(x => x.id === filter)!;
    const needle = q.trim().toLowerCase();
    return rows.filter(r => f.test(r) && (!needle || r.title.toLowerCase().includes(needle) || r.tags.some(t => t.toLowerCase().includes(needle))));
  }, [rows, q, filter]);

  if (!me.isAdmin) return <AdminsOnly />;

  return (
    <div className="page">
      <div className="dash-header">
        <div>
          <h1 className="dash-title">Series</h1>
          <p className="dash-subtitle">{rows ? `${rows.length} series · tap one to change its cover, details or chapters` : "Loading…"}</p>
        </div>
        <Link href="/add" className="btn btn-primary btn-sm" style={{ flexShrink: 0, whiteSpace: "nowrap" }}><Icon name="plus" size={14} /> Add</Link>
      </div>

      <div className="manage-toolbar">
        <input className="form-input" type="search" placeholder="Search titles and tags…" value={q} onChange={e => setQ(e.target.value)} aria-label="Search series" />
      </div>
      <div className="chip-wrap" style={{ marginBottom: 16 }}>
        {FILTERS.map(f => {
          const n = rows ? rows.filter(f.test).length : 0;
          if (f.id !== "all" && rows && n === 0) return null;
          return (
            <button key={f.id} className={`filter-chip${filter === f.id ? " filter-chip--active" : ""}`} onClick={() => setFilter(f.id)}>
              {f.label} <span className="filter-chip-count">{n}</span>
            </button>
          );
        })}
      </div>

      {!rows ? <div className="loading">Loading…</div> : shown.length === 0 ? (
        <div className="empty-state">
          <p className="empty-title">{rows.length === 0 ? "No series yet" : "Nothing matches"}</p>
          <p className="empty-desc">{rows.length === 0 ? <><Link href="/add" className="text-link">Add one</Link> from a site or your own files.</> : "Try another word or filter."}</p>
        </div>
      ) : (
        <div className="manage-grid">
          {shown.map(r => (
            <Link key={r.id} href={`/series/${r.id}`} className="manage-card">
              <div className="manage-cover">
                {r.cover_path
                  ? <img src={`/api/cover/${r.id}?v=${encodeURIComponent(r.updated_at)}`} alt="" loading="lazy" />
                  : <span>No cover</span>}
                <span className={`manage-badge ${r.type === "comic" ? "comic" : "manga"}`}>{r.type === "comic" ? "Comic" : "Manga"}</span>
              </div>
              <div className="manage-info">
                <span className="manage-title">{r.title}</span>
                <span className="manage-meta">{r.chapter_count} ch · {sourceLabel(r.source)}</span>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
