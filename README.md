# ComicOrbit

**Self-hosted manga & comic library.** Search, download, upload and read comics and manga from your own server — no subscriptions, no tracking.

[![Docker Hub](https://img.shields.io/docker/v/rayderc/comicorbit?label=Docker%20Hub&logo=docker)](https://hub.docker.com/r/rayderc/comicorbit)
[![GitHub](https://img.shields.io/badge/GitHub-RayderC%2FComicOrbit-181717?logo=github)](https://github.com/RayderC/ComicOrbit)

---

## Features

- **Netflix-style home page** — Continue Reading, **Next Up**, Recently Added, Recommended, and Favorites rows
- **Login-gated** — every page requires authentication; first launch auto-redirects to account setup
- **Download from MangaFreak** — parallel page downloads with live progress
- **Download comics from GetComics** — single issues, packs (split into one chapter per issue) and collections. **Follow series** gets every issue and checks for new ones
- **Download from Anna's Archive** — comics, graphic novels and manga volumes; works without a membership (see below)
- **Upload your own** — CBZ, ZIP, CBR, RAR, PDF or a batch of page images, to a new series or one you have. Big files go up in pieces, so they get past Cloudflare's 100 MB limit, and a dropped connection carries on where it stopped
- **Built-in reader** — CBZ pages streamed from disk; tap left/right to turn pages, tap the middle to toggle the toolbar; keyboard arrows also work. On a tablet or a phone held sideways it shows two pages side by side (cover on its own), with a toggle in the toolbar, and the next chapter starts loading before you reach the end
- **Per-user read progress** — picks up exactly where you left off
- **Favorites & custom collections** — star series and group them however you want
- **Tag / type / status filters** in the full library view
- **Multi-user** — admin creates additional accounts on the **Admin** page, and can sign anyone out of every device. Your **Settings** page lists recent sign-ins and wrong-password tries, with **Sign out everywhere else**
- **Backups** — a copy of the database every night (the last 7, in `/config/backups`), plus **Download backup** and restore on the **Admin** page. A copy is saved before every restore, so it can be undone. Manga files aren't included; back up `/Manga` your own way
- **Update notice** — the **Admin** page says when a newer image is on Docker Hub (checked once a day; nothing about you is sent)
- **Same layout as the other apps** — a sidebar on big screens, and on phones a bottom bar with Home, Library, Favorites, Stats and More. Admins also get **Series** (reading direction, covers, checking for new chapters, removing), **Add series**, **Downloads** and **Admin** in the menu. Old `/dashboard` links still work
- **PWA / Add to Home Screen** — installs as a full-screen app on iOS and Android with a proper icon and offline shell
- **Single-container Docker** — SQLite database, auto-generated session secret, bind-mount volumes for your files

---

## Quick start

```yaml
# docker-compose.yml
services:
  comicorbit:
    image: rayderc/comicorbit:latest
    container_name: comicorbit
    restart: always
    ports:
      - "7080:7080"
    volumes:
      - ./config:/config   # SQLite DB + session secret
      - ./Manga:/Manga     # Downloaded manga chapters
      - ./Comics:/Comics   # Downloaded comics
```

```bash
docker compose up -d
# then open http://localhost:7080
```

On first launch you'll be redirected to the **setup page** to create the admin account.

**Create the admin account before you put it on the internet.** Until one exists, whoever opens the site first becomes the admin.

The Docker image is for 64-bit Intel and AMD machines (`linux/amd64`). On ARM, such as a Raspberry Pi, build it yourself with `docker build -t comicorbit .` from a copy of this repo; that hasn't been tested.

---

## Sign in with Amethyst (optional)

If you run [Amethyst](https://github.com/RayderC/Amethyst), people can sign in here with their Amethyst account. In Amethyst, open **Dashboard → System** and turn on shared login. Then on this app's admin page, under **Sign in with Amethyst**, put in Amethyst's address and paste the shared secret. The login page gets a **Sign in with Amethyst** button.

It signs in the account here with the same username as the Amethyst one, so create the accounts here first. Passwords keep working. You can also set `AMETHYST_URL` and `AMETHYST_SSO_SECRET` on the container instead.

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `SESSION_SECRET` | auto-generated | Min 32 chars. Written to `/config/.session_secret` on first run if not set. |
| `SESSION_COOKIE_SECURE` | (unset) | Unset: the login cookie is secure whenever the request came over HTTPS (X-Forwarded-Proto), so LAN http sign-in still works. `true`/`false` forces it. |
| `DATABASE_PATH` | `/config/comicorbit.db` | SQLite file location. |
| `CONFIG_DIRECTORY` | `/config` | Directory for the DB and session secret. |

---

## Download sources

| Source | Content | Method |
|---|---|---|
| **MangaFreak** | Manga | HTML scraping, page by page |
| **GetComics** | Comics | Whole files (ZIP/CBZ/CBR) from the post's DOWNLOAD NOW or Pixeldrain link |
| **Anna's Archive** | Comics, graphic novels, manga volumes | Search on Anna's (or Library Genesis' comics section when Anna's shows a bot check); files from Library Genesis mirrors, checked against their md5 |

Every downloaded file goes through the same conversion as uploads: CBR and PDF become CBZ, and packs are split into issues.

Sites change their addresses now and then. **Admin → Download sources** holds the GetComics, Anna's Archive and Library Genesis addresses, each with a **Test** button. It also has:

- **Download through a proxy (VPN)**: an HTTP proxy (for example gluetun's, `HTTPPROXY=on`, port 8888) that every request to a download source goes through
- **FlareSolverr**: if you run it, Anna's own search goes through it
- **Anna's Archive member key**: optional; with a membership, downloads use Anna's fast servers first

## Uploading

**Upload** in the admin menu (or **Upload chapters** on a series page). Pick a series or make a new one, then drop files in:

| What you drop | What you get |
|---|---|
| A CBZ or ZIP of pages | One chapter, file kept as it is |
| A CBR / RAR | Unpacked and turned into a CBZ |
| A PDF | Each page rendered to an image (poppler), then a CBZ |
| A ZIP or CBR of CBZs / CBRs (an issue pack) | One chapter per issue |
| Several images | One chapter, pages in file-name order |

Chapter numbers are filled in from the file names (`c012`, `#12`, `v03`, `012 of 024`...), and you can change them before uploading. A number that's already taken is refused unless you tick **Replace**. The first page becomes the cover if the series has none.

---

## Disk layout

```
/config/
  comicorbit.db          ← SQLite (users, series, chapters, queue, progress)
  .session_secret        ← auto-generated 48-byte secret

/Manga/
  One Piece/
    cover.jpg
    One Piece - 1.cbz
    One Piece - 2.cbz

/Comics/
  Batman/
    cover.jpg
    Batman - 1.cbz
```

---

## Development

```bash
git clone https://github.com/RayderC/ComicOrbit.git
cd ComicOrbit
npm install
npm run dev        # http://localhost:7080
```

Requires Node.js 20+. The SQLite native module is compiled during `npm install`.

---

## Stack

- **Next.js 16** (App Router + Pages Router) · **React 19** · **TypeScript**
- **SQLite** via `better-sqlite3`
- **iron-session** for encrypted cookie auth
- **cheerio** for HTML scraping
- **node-unrar-js** (WebAssembly) for CBR, **poppler** (`pdftoppm`, in the image) for PDF
- `npm test` runs the unit tests (conversion, uploads, page parsers against saved copies of the sites' pages); `scripts/e2e.mjs` checks a running server end to end
- `node --import ./tests/register.mjs scripts/check-sources.mjs [--per 4] [--proxy http://host:8888] [--full]` checks every download source live: for many titles it asks each site for the start of the real file and checks it is a comic archive or PDF
- Cyberpunk/amethyst theme

---

## License

MIT
