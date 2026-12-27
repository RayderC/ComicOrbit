// Guesses a chapter / issue / volume number from a file or post name.
// Used for uploads (pre-filling the number box), for packs split into issues, and by the comic sources.
// No imports, so the browser and the tests can use it too.

const EXT = /\.(cbz|cbr|zip|rar|pdf|7z|jpe?g|png|webp|gif)$/i;

/** Bits that look like numbers but never are the chapter: years, resolutions, scan-group tags. */
function stripNoise(s: string): string {
  return s
    .replace(EXT, "")
    .replace(/\((?:19|20)\d{2}(?:-(?:19|20)?\d{2,4})?\)/g, " ")      // (2006) (2006-2007)
    .replace(/\[(?:[^\]]*)\]/g, " ")                                 // [Group] [1080p]
    .replace(/\((?:digital|webrip|c2c|f|of \d+|\d+p|[^)]*empire[^)]*|[^)]*scan[^)]*)\)/gi, " ")
    .replace(/\b(?:19|20)\d{2}\b(?=\s*(?:\)|$|\s-\s))/g, " ")        // trailing bare years
    .replace(/[_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const NUM = "(\\d+(?:\\.\\d+)?)";

/**
 * Returns the number the name most likely refers to, or null when there's nothing to go on.
 * Order: an explicit chapter/issue marker, then volume, then a range's start, then the last plain number.
 */
export function guessChapterNumber(name: string, seriesTitle = ""): number | null {
  let s = stripNoise(name);
  if (seriesTitle) {
    // "One Piece - 12" / "Batman 012": drop the series name so digits in it ("Batman 66", "20th Century Boys") don't count.
    const t = stripNoise(seriesTitle);
    if (t) s = s.replace(new RegExp(`^\\s*${escapeRe(t)}\\s*[-:–]?\\s*`, "i"), " ").trim();
  }
  if (!s) return null;

  const tries: RegExp[] = [
    new RegExp(`(?:^|[^a-z])(?:chapter|chap|ch|c)\\.?\\s*#?\\s*${NUM}`, "i"),
    new RegExp(`(?:^|[^a-z])(?:issue|iss)\\.?\\s*#?\\s*${NUM}`, "i"),
    new RegExp(`#\\s*${NUM}`, "i"),
    new RegExp(`(?:^|[^a-z])(?:volume|vol|v|book|tome|tpb)\\.?\\s*#?\\s*${NUM}`, "i"),
    new RegExp(`(?:^|\\s)${NUM}\\s+of\\s+\\d+`, "i"),                   // "01 of 04"
    new RegExp(`(?:^|\\s)${NUM}\\s*[-–]\\s*\\d+(?:\\s|$)`),            // "001-006" pack → its first issue
  ];
  for (const re of tries) {
    const m = s.match(re);
    if (m) {
      const n = parseFloat(m[1]);
      if (Number.isFinite(n)) return n;
    }
  }
  // Otherwise the last standalone number: "Saga 054" → 54, "Batman 66 012" → 12.
  const all = [...s.matchAll(/(?:^|[^a-z0-9.])(\d+(?:\.\d+)?)(?![a-z0-9])/gi)].map((m) => parseFloat(m[1]));
  const last = all.filter((n) => Number.isFinite(n) && n < 100000).pop();
  return last ?? null;
}

/** True for names that are a whole collection rather than one issue (TPB, omnibus, deluxe...). */
export function looksLikeCollection(name: string): boolean {
  return /\b(tpb|omnibus|deluxe|compendium|collection|hardcover|hc|complete)\b/i.test(name);
}

/**
 * A name for a chapter that is really a whole book ("Secret Wars Omnibus Vol. 3"), so it isn't listed as
 * "Chapter 3". Blank for single issues, which the number describes well enough.
 */
export function bookTitle(name: string): string {
  if (/#\s*\d/.test(name)) return "";
  if (!looksLikeCollection(name) && !/\b(?:vol(?:ume)?\.?|book)\s*\d/i.test(name)) return "";
  return dropYear(name);
}

/** "Teen Titans - Starfire (2024)" → "Teen Titans - Starfire". */
export function dropYear(name: string): string {
  return name.replace(/\s*\((?:19|20)\d{2}[^)]*\)\s*$/, "").trim();
}

/**
 * What to call a chapter on screen. A comic that is a whole book goes by its name, or "Vol. 3" where space is
 * short. Everything else, manga included, is "Chapter 3" / "Ch. 3".
 */
export function chapterLabel(c: { type: string; number: number; title?: string | null; seriesTitle?: string }, short = false): string {
  const n = Number.isInteger(c.number) ? String(c.number) : String(parseFloat(c.number.toFixed(2)));
  const title = (c.title || "").trim();
  // A graphic novel's title has no "Vol." or "TPB" to go by; it's simply the same as its series.
  const whole = !!title && !!c.seriesTitle && dropYear(title).toLowerCase() === dropYear(c.seriesTitle).toLowerCase();
  const book = c.type === "comic" ? bookTitle(title) || (whole ? title : "") : "";
  if (!book) return `${short ? "Ch." : "Chapter"} ${n}`;
  if (!short) return book;
  return /\b(?:vol(?:ume)?\.?|book)\s*\d/i.test(book) ? `Vol. ${n}` : "Full book";
}

/**
 * Fills in numbers for a batch: keeps good guesses, and gives anything missing or repeated the next free
 * number after the highest one in use (existing chapters included).
 */
export function assignNumbers(guesses: (number | null)[], existing: number[] = []): number[] {
  const used = new Set(existing);
  const out: number[] = [];
  let next = Math.floor(Math.max(0, ...existing, ...guesses.filter((g): g is number => g != null))) + 1;
  for (const g of guesses) {
    if (g != null && !used.has(g)) {
      used.add(g);
      out.push(g);
    } else {
      while (used.has(next)) next++;
      used.add(next);
      out.push(next);
    }
  }
  return out;
}
