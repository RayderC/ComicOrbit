// Looking series up on AniList's public API (no account needed): search by title, then copy what you pick
// (description, status, genres, cover) onto a series. AniList covers manga, manhwa and manhua, not Western comics.

export interface AnilistMedia {
  id: number;
  title: string;
  /** The other spelling of the title, when there is one (romaji vs English). */
  altTitle: string;
  format: string;
  status: string;
  chapters: number | null;
  year: number | null;
  genres: string[];
  description: string;
  cover?: string;
  /** The biggest cover AniList has, for saving as the series' cover. */
  coverLarge?: string;
}

type Raw = {
  id: number; format: string | null; status: string | null; chapters: number | null; genres: string[] | null;
  description: string | null; startDate?: { year: number | null } | null;
  title: { english: string | null; romaji: string | null };
  coverImage: { large?: string | null; extraLarge?: string | null } | null;
};

const FIELDS = "id format status chapters genres description(asHtml:false) startDate{year} title{english romaji} coverImage{large extraLarge}";

/** AniList descriptions carry a little HTML (<br>, <i>) and a "(Source: …)" line. */
export function cleanDescription(d: string | null | undefined): string {
  return (d ?? "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** AniList's status, as one of ComicOrbit's. */
export function mapStatus(s: string | null | undefined): "ongoing" | "completed" | "hiatus" | "unknown" {
  switch (s) {
    case "RELEASING": return "ongoing";
    case "FINISHED": return "completed";
    case "HIATUS": return "hiatus";
    default: return "unknown";
  }
}

function toMedia(m: Raw): AnilistMedia {
  const en = m.title.english?.trim() || "", ro = m.title.romaji?.trim() || "";
  return {
    id: m.id,
    title: en || ro || "Untitled",
    altTitle: en && ro && en.toLowerCase() !== ro.toLowerCase() ? ro : "",
    format: m.format ?? "",
    status: m.status ?? "",
    chapters: m.chapters ?? null,
    year: m.startDate?.year ?? null,
    genres: m.genres ?? [],
    description: cleanDescription(m.description),
    cover: m.coverImage?.large ?? undefined,
    coverLarge: m.coverImage?.extraLarge ?? m.coverImage?.large ?? undefined,
  };
}

async function query<T>(q: string, variables: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const r = await fetch("https://graphql.anilist.co", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ query: q, variables }),
    signal: signal ?? AbortSignal.timeout(20_000),
  });
  if (r.status === 429) throw new Error("AniList is asking us to slow down. Try again in a minute.");
  if (!r.ok) throw new Error(`AniList answered ${r.status}`);
  const j = await r.json() as { data?: T; errors?: { message: string }[] };
  if (j.errors?.length && !j.data) throw new Error(j.errors[0].message);
  return j.data as T;
}

/** Manga, manhwa, manhua and one-shots matching the title, best match first. Novels are left out. */
export async function searchAnilist(title: string, opts: { perPage?: number; signal?: AbortSignal } = {}): Promise<AnilistMedia[]> {
  const d = await query<{ Page?: { media?: Raw[] } }>(
    `query($q:String,$n:Int){Page(perPage:$n){media(search:$q,type:MANGA,format_not:NOVEL,sort:SEARCH_MATCH){${FIELDS}}}}`,
    { q: title.slice(0, 200), n: opts.perPage ?? 15 }, opts.signal,
  );
  return (d?.Page?.media ?? []).map(toMedia);
}

export async function getAnilist(id: number, signal?: AbortSignal): Promise<AnilistMedia | null> {
  const d = await query<{ Media?: Raw | null }>(`query($id:Int){Media(id:$id,type:MANGA){${FIELDS}}}`, { id }, signal);
  return d?.Media ? toMedia(d.Media) : null;
}

/** Only AniList's own image server, so the thumbnail proxy can't be pointed anywhere else. */
export function isAnilistImage(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && u.hostname === "s4.anilist.co" && u.pathname.startsWith("/file/") && !u.username && !u.password && !u.port;
  } catch { return false; }
}
