export type SeriesType = "manga" | "comic";

export interface SearchResult {
  source: string;
  type: SeriesType;
  title: string;
  url: string;
  cover?: string;
  description?: string;
  status?: "ongoing" | "completed" | "hiatus" | "unknown";
  tags?: string[];
  chapters_hint?: string; // e.g. "120 chapters"
  /** Where the whole series lives on the source, when the result is one issue of it (GetComics tags). */
  series_url?: string;
  series_title?: string;
  /** Shown under the source name, e.g. "via Libgen". */
  via?: string;
}

export interface SeriesMetadata {
  title: string;
  description: string;
  cover?: string;
  status: "ongoing" | "completed" | "hiatus" | "unknown";
  tags: string[];
  oneShot: boolean;
}

export interface ChapterRef {
  // External chapter identifier (the chapter page URL).
  externalId: string;
  number: number;
  title?: string;
  /** The post is one complete book (a graphic novel), not an issue of something. */
  book?: boolean;
}

export type ChapterPayload =
  | { kind: "images"; images: Buffer[] }
  | { kind: "archive"; data: Buffer; ext: "cbz" | "cbr" | "zip" }
  /** Whole files already on disk (in a temp folder the downloader removes): archives, PDFs. */
  | { kind: "files"; dir: string; files: { file: string; name: string }[] }
  | { kind: "unsupported_host"; host: string; url: string };

export type ProgressFn = (cur: number, total: number) => void;

export interface Source {
  id: string;
  type: SeriesType;
  /** Name shown in the app. */
  label?: string;
  /** False for sources where an entry is one fixed file, so there's never anything new to check for. */
  checksForNew?: boolean;
  search(query: string): Promise<SearchResult[]>;
  getMetadata(url: string): Promise<SeriesMetadata>;
  listChapters(url: string): Promise<ChapterRef[]>;
  fetchChapter(ref: ChapterRef, onProgress: ProgressFn, signal?: AbortSignal): Promise<ChapterPayload>;
}
