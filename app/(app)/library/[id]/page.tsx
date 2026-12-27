import { notFound } from "next/navigation";
import Link from "next/link";
import { getPageSession } from "@/lib/authServer";
import { StatusBadge } from "@/app/components/StatusBadge";
import ChapterList, { type Chapter } from "@/app/components/ChapterList";
import SeriesDetailActions from "./SeriesDetailActions";
import DescriptionExpander from "@/app/components/DescriptionExpander";
import MissingVolumes from "@/app/components/MissingVolumes";
import db from "@/lib/db";

export const dynamic = "force-dynamic";

interface SeriesRow {
  id: number;
  slug: string;
  title: string;
  type: string;
  description: string;
  cover_path: string;
  status: string;
  source: string;
  source_url: string;
  reading_mode: string;
  updated_at: string;
}

export default async function SeriesDetail({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const seriesId = Number(id);
  if (!Number.isFinite(seriesId)) notFound();

  const session = await getPageSession();
  const isAdmin = session.user?.isAdmin === true;

  const series = db.prepare(`
    SELECT id, slug, title, type, description, cover_path, status, source, source_url, reading_mode, updated_at
    FROM series WHERE id = ?
  `).get(seriesId) as SeriesRow | undefined;
  if (!series) notFound();

  const tags = (db.prepare("SELECT tag FROM series_tags WHERE series_id = ?").all(seriesId) as { tag: string }[]).map((t) => t.tag);
  const chapters = db.prepare(`
    SELECT id, series_id, number, title, file_path, page_count, downloaded_at
    FROM chapters WHERE series_id = ?
    ORDER BY number ASC
  `).all(seriesId) as Chapter[];

  return (
    <div>
      <div className="project-detail-page">
        <Link href="/library" className="back-link">← Back to library</Link>

        <div className="series-detail-hero">
          <div className="series-detail-cover">
            {series.cover_path ? (
              <img src={`/api/cover/${series.id}?v=${encodeURIComponent(series.updated_at)}`} alt={series.title} />
            ) : (
              <div className="series-card-media-placeholder">◈</div>
            )}
          </div>

          <div>
            <h1 className="project-detail-title">{series.title}</h1>

            <div className="series-detail-meta-row">
              <StatusBadge status={series.status || "unknown"} />
              {tags.slice(0, 6).map((t) => <span key={t} className="tag">{t}</span>)}
            </div>

            {series.description && (
              <DescriptionExpander text={series.description} />
            )}

            <SeriesDetailActions
              seriesId={series.id}
              firstChapterId={chapters[0]?.id ?? null}
              sourceUrl={series.source_url}
            />
            {isAdmin && (
              <div style={{ marginTop: 10, display: "flex", gap: 8, flexWrap: "wrap" }}>
                <Link href={`/series/${series.id}`} className="btn btn-secondary btn-sm">Edit series</Link>
                <Link href={`/upload?series=${series.id}`} className="btn btn-ghost btn-sm">Upload chapters</Link>
              </div>
            )}
          </div>
        </div>

        {isAdmin && series.source === "getcomics" && <MissingVolumes seriesId={series.id} />}

        <h2 className="section-title" style={{ fontSize: "20px", marginBottom: "12px" }}>
          Chapters <span style={{ color: "var(--text-subtle)", fontSize: "14px", fontFamily: "var(--font-mono)" }}>{`// ${chapters.length}`}</span>
        </h2>
        <ChapterList seriesId={series.id} chapters={chapters} isAdmin={isAdmin} />
      </div>
    </div>
  );
}
