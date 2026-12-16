import { mangafreakSource } from "./mangafreak";
import { getcomicsSource } from "./getcomics";
import { annasSource } from "./annas";
import { anidreamSource } from "./anidream";
import type { Source, SearchResult } from "./types";

export const SOURCES: Record<string, Source> = {
  mangafreak: mangafreakSource,
  anidream: anidreamSource,
  getcomics: getcomicsSource,
  annas: annasSource,
};

export const MANGA_SOURCES = ["mangafreak", "anidream"] as const;
export const COMIC_SOURCES = ["getcomics", "annas"] as const;

export function getSource(id: string): Source {
  const s = SOURCES[id];
  if (!s) throw new Error(`The "${id}" download source is no longer available. Chapters you already have can still be read.`);
  return s;
}

// Run search across multiple sources in parallel, return combined results.
// A source that throws or times out adds its error to `errors` instead, so the page can say why it's empty.
export async function multiSearch(sourceIds: string[], query: string, errors: string[] = []): Promise<SearchResult[]> {
  const all = await Promise.allSettled(
    sourceIds.map((id) => withTimeout(SOURCES[id]?.search(query) ?? Promise.resolve([]), 60000))
  );
  const results: SearchResult[] = [];
  all.forEach((r, i) => {
    if (r.status === "fulfilled") results.push(...r.value);
    else errors.push(`${SOURCES[sourceIds[i]]?.label ?? sourceIds[i]}: ${(r.reason as Error)?.message || "failed"}`);
  });
  return results;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}
