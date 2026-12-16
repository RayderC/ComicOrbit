// Friendly names for where a series comes from. Shared by the client pages.
const SOURCE_LABEL: Record<string, string> = {
  mangafreak: "MangaFreak", anidream: "AniDream", getcomics: "GetComics", annas: "Anna's Archive", upload: "Your files", mangadex: "MangaDex",
};
export const sourceLabel = (s: string) => SOURCE_LABEL[s] ?? (s || "Your files");

/** Sources a series can follow for new chapters, by type. */
export const FOLLOWABLE: { id: string; label: string; type: "manga" | "comic"; hint: string }[] = [
  { id: "mangafreak", label: "MangaFreak", type: "manga", hint: "The series' page, e.g. https://ww3.mangafreak.me/Manga/One_Piece" },
  { id: "anidream", label: "AniDream", type: "manga", hint: "The series' page, e.g. https://anidream.to/manga/ftpsjyrr" },
  { id: "getcomics", label: "GetComics", type: "comic", hint: "A tag page that lists every issue, e.g. https://getcomics.org/tag/saga/" },
];
