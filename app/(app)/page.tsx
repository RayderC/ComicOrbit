export const dynamic = "force-dynamic";

import { redirect } from "next/navigation";
import { getPageSession } from "@/lib/authServer";
import db from "@/lib/db";
import { chapterLabel } from "@/lib/chapterNumber";
import Link from "next/link";

interface ContinueItem {
  series_id: number;
  series_title: string;
  cover_path: string;
  cover_updated_at: string;
  type: string;
  chapter_id: number;
  chapter_number: number;
  chapter_title: string;
  page: number;
  page_count: number;
}

interface NextUpItem {
  series_id: number;
  series_title: string;
  cover_path: string;
  cover_updated_at: string;
  type: string;
  chapter_id: number;
  chapter_number: number;
  chapter_title: string;
  page_count: number;
}

interface RecentChapter {
  type: string;
  chapter_id: number;
  chapter_number: number;
  chapter_title: string;
  series_id: number;
  series_title: string;
  cover_path: string;
  cover_updated_at: string;
  is_completed: number;
  /** How many chapters came in with this one (a batch: within a day of the newest). */
  batch_count: number;
  last_number: number;
}

interface FavoriteSeries {
  id: number;
  title: string;
  type: string;
  cover_path: string;
  cover_updated_at: string;
  status: string;
  is_complete: number;
}

const label = (c: { type: string; chapter_number: number; chapter_title: string; series_title: string }) =>
  chapterLabel({ type: c.type, number: c.chapter_number, title: c.chapter_title, seriesTitle: c.series_title }, true);

interface RecommendedSeries {
  id: number;
  title: string;
  type: string;
  cover_path: string;
  cover_updated_at: string;
  status: string;
  is_complete: number;
}

function ShelfCard({
  href,
  seriesId,
  hasCover,
  coverUpdatedAt,
  title,
  subtitle,
  progressPct,
  badge,
  isComplete,
}: {
  href: string;
  seriesId: number;
  hasCover: boolean;
  coverUpdatedAt?: string;
  title: string;
  subtitle?: string;
  progressPct?: number;
  badge?: string;
  isComplete?: boolean;
}) {
  const coverSrc = `/api/cover/${seriesId}${coverUpdatedAt ? `?v=${encodeURIComponent(coverUpdatedAt)}` : ""}`;
  const seriesHref = `/library/${seriesId}`;
  return (
    <div className="shelf-card">
      <Link href={href} className="shelf-card-cover-link">
        <div className="shelf-card-cover">
          {hasCover ? (
            <img src={coverSrc} alt={title} loading="lazy" />
          ) : (
            <div className="shelf-card-placeholder">◈</div>
          )}
          {badge && <div className="shelf-card-badge">{badge}</div>}
          {isComplete && (
            <div className="series-card-complete-badge" title="All chapters read">✓</div>
          )}
          {progressPct !== undefined && (
            <div className="shelf-card-progress">
              <div className="shelf-card-progress-fill" style={{ width: `${progressPct}%` }} />
            </div>
          )}
          <div className="shelf-card-overlay">
            <div className="shelf-card-overlay-title">{title}</div>
            {subtitle && <div className="shelf-card-overlay-sub">{subtitle}</div>}
          </div>
        </div>
      </Link>
      <div className="shelf-card-info">
        <Link href={seriesHref} className="shelf-card-title">{title}</Link>
        {subtitle && <div className="shelf-card-sub">{subtitle}</div>}
      </div>
    </div>
  );
}

function Shelf({
  title,
  viewAllHref,
  viewAllLabel = "Browse all →",
  children,
}: {
  title: string;
  viewAllHref: string;
  viewAllLabel?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="shelf">
      <div className="shelf-header">
        <h2 className="shelf-section-title">{title}</h2>
        <Link href={viewAllHref} className="shelf-view-all">{viewAllLabel}</Link>
      </div>
      <div className="shelf-track">{children}</div>
    </section>
  );
}

export default async function Home() {
  const session = await getPageSession();
  if (!session.user) redirect("/login");

  const userId = session.user.id;

  let continueReading: ContinueItem[] = [];
  try {
    const raw = db.prepare(`
      SELECT s.id as series_id, s.title as series_title, s.cover_path, s.updated_at as cover_updated_at, s.type,
             c.id as chapter_id, c.number as chapter_number, c.title as chapter_title,
             p.page, c.page_count
      FROM read_progress p
      JOIN chapters c ON c.id = p.chapter_id
      JOIN series s ON s.id = p.series_id
      WHERE p.user_id = ? AND p.completed = 0
      ORDER BY p.updated_at DESC LIMIT 60
    `).all(userId) as ContinueItem[];
    const seen = new Set<number>();
    continueReading = raw.filter((item) => {
      if (seen.has(item.series_id)) return false;
      seen.add(item.series_id);
      return true;
    }).slice(0, 20);
  } catch { /* ignore */ }

  // "Next Up" — Komga's "On Deck" semantics: series where the user finished at
  // least one chapter, has no in-progress chapters, and at least one unread
  // chapter remains. Each row points at the next unread chapter (smallest
  // number) ordered by most-recently-read DESC.
  // Mutually exclusive with Continue Reading: any in-progress chapter
  // (completed=0) disqualifies the whole series here.
  let nextUp: NextUpItem[] = [];
  try {
    nextUp = db.prepare(`
      WITH eligible AS (
        SELECT c.series_id, MAX(p.updated_at) AS last_read_at
        FROM read_progress p
        JOIN chapters c ON c.id = p.chapter_id
        WHERE p.user_id = ? AND p.completed = 1
        GROUP BY c.series_id
      ),
      excluded AS (
        SELECT DISTINCT c.series_id
        FROM read_progress p
        JOIN chapters c ON c.id = p.chapter_id
        WHERE p.user_id = ? AND p.completed = 0
      ),
      next_chapter AS (
        SELECT c.series_id, MIN(c.number) AS next_number
        FROM chapters c
        WHERE c.series_id IN (SELECT series_id FROM eligible)
          AND c.series_id NOT IN (SELECT series_id FROM excluded)
          AND c.id NOT IN (
            SELECT p.chapter_id FROM read_progress p
            WHERE p.user_id = ? AND p.completed = 1
          )
        GROUP BY c.series_id
      )
      SELECT
        s.id AS series_id, s.title AS series_title,
        s.cover_path, s.updated_at AS cover_updated_at, s.type,
        c.id AS chapter_id, c.number AS chapter_number, c.title AS chapter_title, c.page_count
      FROM next_chapter nc
      JOIN chapters c ON c.series_id = nc.series_id AND c.number = nc.next_number
      JOIN series s ON s.id = nc.series_id
      JOIN eligible e ON e.series_id = nc.series_id
      ORDER BY e.last_read_at DESC
      LIMIT 20
    `).all(userId, userId, userId) as NextUpItem[];
  } catch { /* ignore */ }

  let recentChapters: RecentChapter[] = [];
  try {
    // One card per series: what arrived in its latest batch, opening at the first of those chapters.
    recentChapters = db.prepare(`
      WITH latest AS (
        SELECT series_id, MAX(downloaded_at) AS last FROM chapters GROUP BY series_id ORDER BY last DESC LIMIT 20
      ),
      batch AS (
        SELECT c.id, c.series_id, c.number, c.title, l.last FROM chapters c JOIN latest l ON l.series_id = c.series_id
        WHERE c.downloaded_at >= datetime(l.last, '-1 day')
      )
      SELECT (SELECT b2.id FROM batch b2 WHERE b2.series_id = b.series_id ORDER BY b2.number ASC LIMIT 1) AS chapter_id,
             (SELECT b2.title FROM batch b2 WHERE b2.series_id = b.series_id ORDER BY b2.number ASC LIMIT 1) AS chapter_title, s.type,
             MIN(b.number) AS chapter_number, MAX(b.number) AS last_number, COUNT(*) AS batch_count, b.series_id,
             s.title AS series_title, s.cover_path, s.updated_at AS cover_updated_at,
             CASE WHEN SUM(COALESCE(rp.completed, 0)) = COUNT(*) THEN 1 ELSE 0 END AS is_completed
      FROM batch b
      JOIN series s ON s.id = b.series_id
      LEFT JOIN read_progress rp ON rp.chapter_id = b.id AND rp.user_id = ?
      GROUP BY b.series_id
      ORDER BY MAX(b.last) DESC
    `).all(userId) as RecentChapter[];
  } catch { /* ignore */ }

  let favorites: FavoriteSeries[] = [];
  try {
    favorites = db.prepare(`
      SELECT s.id, s.title, s.type, s.cover_path, s.updated_at as cover_updated_at, s.status,
             CASE
               WHEN (SELECT COUNT(*) FROM chapters c WHERE c.series_id = s.id) > 0
                AND (SELECT COUNT(*) FROM chapters c WHERE c.series_id = s.id)
                  = (SELECT COUNT(*) FROM chapters c
                     JOIN read_progress rp ON rp.chapter_id = c.id
                     WHERE c.series_id = s.id AND rp.user_id = ? AND rp.completed = 1)
               THEN 1 ELSE 0
             END as is_complete
      FROM favorites f
      JOIN series s ON s.id = f.series_id
      WHERE f.user_id = ?
      ORDER BY f.created_at DESC LIMIT 20
    `).all(userId, userId) as FavoriteSeries[];
  } catch { /* ignore */ }

  // Recommended: series that share tags with read series, not yet started by this user
  let recommended: RecommendedSeries[] = [];
  try {
    recommended = db.prepare(`
      SELECT DISTINCT s.id, s.title, s.type, s.cover_path, s.updated_at as cover_updated_at, s.status,
             CASE
               WHEN (SELECT COUNT(*) FROM chapters c WHERE c.series_id = s.id) > 0
                AND (SELECT COUNT(*) FROM chapters c WHERE c.series_id = s.id)
                  = (SELECT COUNT(*) FROM chapters c
                     JOIN read_progress rp ON rp.chapter_id = c.id
                     WHERE c.series_id = s.id AND rp.user_id = ? AND rp.completed = 1)
               THEN 1 ELSE 0
             END as is_complete
      FROM series s
      JOIN series_tags st ON st.series_id = s.id
      WHERE st.tag IN (
        SELECT DISTINCT st2.tag
        FROM read_progress p
        JOIN chapters c ON c.id = p.chapter_id
        JOIN series_tags st2 ON st2.series_id = c.series_id
        WHERE p.user_id = ?
      )
      AND s.id NOT IN (
        SELECT DISTINCT c.series_id
        FROM read_progress p
        JOIN chapters c ON c.id = p.chapter_id
        WHERE p.user_id = ?
      )
      AND s.id NOT IN (
        SELECT series_id FROM favorites WHERE user_id = ?
      )
      ORDER BY s.created_at DESC
      LIMIT 20
    `).all(userId, userId, userId, userId) as RecommendedSeries[];
  } catch { /* ignore */ }

  const isEmpty =
    continueReading.length === 0 &&
    nextUp.length === 0 &&
    recentChapters.length === 0;

  return (
    <div>
      <div className="home-content">
        <div className="dash-header">
            <div>
              <h1 className="dash-title">Home</h1>
              <p className="dash-subtitle">Pick up where you left off.</p>
            </div>
          </div>
        {continueReading.length > 0 && (
          <Shelf title="Continue Reading" viewAllHref="/library">
            {continueReading.map((item) => (
              <ShelfCard
                key={item.series_id}
                href={`/library/${item.series_id}/read/${item.chapter_id}?page=${item.page}`}
                seriesId={item.series_id}
                hasCover={!!item.cover_path}
                coverUpdatedAt={item.cover_updated_at}
                title={item.series_title}
                subtitle={`${label(item)} · p. ${item.page + 1} / ${item.page_count}`}
                progressPct={
                  item.page_count > 1
                    ? Math.round((item.page / (item.page_count - 1)) * 100)
                    : 100
                }
              />
            ))}
          </Shelf>
        )}

        {nextUp.length > 0 && (
          <Shelf title="Next Up" viewAllHref="/library" viewAllLabel="Browse library →">
            {nextUp.map((item) => (
              <ShelfCard
                key={item.series_id}
                href={`/library/${item.series_id}/read/${item.chapter_id}`}
                seriesId={item.series_id}
                hasCover={!!item.cover_path}
                coverUpdatedAt={item.cover_updated_at}
                title={item.series_title}
                subtitle={`Next: ${label(item)}`}
                badge="NEXT"
              />
            ))}
          </Shelf>
        )}

        {recentChapters.length > 0 && (
          <Shelf title="Recently added" viewAllHref="/library">
            {recentChapters.map((ch) => (
              <ShelfCard
                key={ch.chapter_id}
                href={`/library/${ch.series_id}/read/${ch.chapter_id}`}
                seriesId={ch.series_id}
                hasCover={!!ch.cover_path}
                coverUpdatedAt={ch.cover_updated_at}
                title={ch.series_title}
                subtitle={ch.batch_count > 1 ? `${ch.batch_count} new · Ch. ${ch.chapter_number}–${ch.last_number}` : label(ch)}
                isComplete={ch.is_completed === 1}
              />
            ))}
          </Shelf>
        )}

        {recommended.length > 0 && (
          <Shelf title="Recommended" viewAllHref="/library" viewAllLabel="Browse library →">
            {recommended.map((s) => (
              <ShelfCard
                key={s.id}
                href={`/library/${s.id}`}
                seriesId={s.id}
                hasCover={!!s.cover_path}
                coverUpdatedAt={s.cover_updated_at}
                title={s.title}
                subtitle={s.type}
                isComplete={s.is_complete === 1}
              />
            ))}
          </Shelf>
        )}

        {favorites.length > 0 && (
          <Shelf title="My Favorites" viewAllHref="/favorites" viewAllLabel="See all →">
            {favorites.map((s) => (
              <ShelfCard
                key={s.id}
                href={`/library/${s.id}`}
                seriesId={s.id}
                hasCover={!!s.cover_path}
                coverUpdatedAt={s.cover_updated_at}
                title={s.title}
                subtitle={s.type}
                isComplete={s.is_complete === 1}
              />
            ))}
          </Shelf>
        )}

        {isEmpty && (
          <div className="empty-state" style={{ paddingTop: "120px" }}>
            <div className="empty-icon">◈</div>
            <p className="empty-title">Your library is empty</p>
            <p className="empty-desc">
              Add a series to get started.
            </p>
            {session.user.isAdmin && (
              <Link href="/add" className="btn btn-primary" style={{ marginTop: "16px" }}>
                + Add Manga
              </Link>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
