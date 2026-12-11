# Commons Hub

A discovery portal for video, images, audio, PDF and DjVu files on Wikimedia Commons. Flask + Gunicorn backend, vanilla JS frontend, Codex-style CSS, no third-party requests.

## What it does

- **Home**: Featured, Quality and Recently uploaded shelves; topic and language hubs.
- **Search**: `filetype:video` in the File namespace only. Filters for duration bucket, resolution tier, license (CC0/PD, CC BY, CC BY-SA), subtitles (has / needs, optionally per language) and video language (SDC P407 via `haswbstatement:P407=<QID>`, with a `Videos in <Language>` category fallback and a P424 post-filter). Sort by relevance, newest, duration, or usage on Wikipedia.
- **Category explorer**: breadcrumbs, parent and sub-categories, and a "deep subcategory search" that crawls up to 3 levels (capped at 20 categories per query).
- **Player modal** (native `<dialog>`): quality selector with the fallback chain `720p.vp9.webm → 480p.vp9.webm → 360p.webm → 1080p.vp9.webm → original`, TimedText subtitles served as WebVTT, depicts (P180) and language pills, "Add captions" links, and copy-ready Wikitext / HTML5 / plain-text attribution.
- **Documents** (`/documents`): PDF and DjVu search (`filetype:office`), which also matches the text layer inside files and highlights the match. Filters for format, page count, license and language, categories to browse by, and a reuse list entry like videos. Commons accepts no Word or plain text uploads, so there is nothing of those kinds to find.
- **Document reader**: page-by-page images from the Wikimedia thumbnail server (no PDF viewer or extra script), a shareable `?d=<file>&page=<n>` address, links to Wikisource where the file is used there, and copy-ready attribution.
- **Audio** (`/audio`): a player on every result, filters for kind (Lingua Libre word pronunciations, Spoken Wikipedia, music), language, length and license, and a details panel with copy-ready credit. Pronunciation files show the word and the speaker instead of the file name. The MP3 transcode is tried first, so FLAC, WAV, Ogg and MIDI uploads play too.
- **Pronunciation** (`/pronunciation`): type a word, hear it. Uses the Lingua Libre recordings, defaults to Dagbani and can switch to any preset language. The word also matches ones that start with it. A "listening practice" switch hides the words until you ask for them, recordings can go on the reuse list for a lesson, and a missing word links to Lingua Libre so someone can record it.
- **Images** (`/images`): a grid of photographs, drawings and maps, with filters for assessment (featured, quality, valued), format, width, shape and license. With nothing chosen it shows featured pictures.
- **Image viewer**: full-screen view with previous and next through the loaded results, a larger copy on request, depicted items, smaller copies to download, copy-ready credit and a shareable `?i=<file>` address.
- **Switching between kinds**: after a search, links at the top give the number of matching videos, images, recordings and documents (`/api/counts`, with no filters applied). When filters leave nothing to show, a button repeats the search without them.
- Keyboard: Space play/pause, F full screen, Esc close; in the document reader the left and right arrows turn pages, and in the image viewer they move between pictures. Focus is trapped by the dialog. `aria-live` announces result counts. RTL layout for Arabic. UI strings in `static/i18n/*.json` (en, fr, es, ar).

## Contributing

Pull requests and translations are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to run the app, test it and send a change.

## Run locally

```powershell
python -m venv venv
.\venv\Scripts\pip install -r requirements-dev.txt
.\venv\Scripts\python -m pytest
.\venv\Scripts\python app.py        # http://127.0.0.1:5000
```

Gunicorn does not run on Windows. On Linux/macOS: `gunicorn app:app`.

Without Redis the app uses an in-memory `TTLCache`. Set `REDIS_URL=redis://localhost:6379/0` to test the Redis path.

## Deploy on Toolforge

Create the tool at https://toolsadmin.wikimedia.org/ first (name it `commons-hub`, or change the URLs below), then:

```bash
ssh <user>@login.toolforge.org
become commons-hub

toolforge envvars create USER_AGENT "CommonsHub/5.0 (https://commons-hub.toolforge.org/; <your contact email or wiki user page>)"
python3 -c "import secrets; print(secrets.token_hex(12), end='')" | toolforge envvars create REDIS_KEY_PREFIX
toolforge envvars create FLASK_ENV production
python3 -c "import secrets; print(secrets.token_hex(32), end='')" | toolforge envvars create CACHE_SECRET   # required for Redis, see Security
```

### Option A: Build Service (uses the `Procfile`, runs Gunicorn)

```bash
toolforge build start https://github.com/DNShitobu/WikiCommons-Tube
toolforge build show          # repeat until the status is ok
toolforge jobs run --webservice --image tool-commons-hub/tool-commons-hub:latest --mount none --cpu 0.5 --mem 512Mi --health-check-http /healthz
```

This runs the site as a [Toolforge job](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Running_jobs) named `webservice`, which replaces `toolforge webservice`. A tool that still runs the old way needs `toolforge webservice stop` first.

- Status: `toolforge jobs show webservice`
- Logs: `toolforge jobs logs webservice -f`
- After pushing changes: run the build again, then `toolforge jobs restart webservice`
- Back to the old way: `toolforge jobs delete webservice`, then `toolforge webservice buildservice start --mount=none`

### Option B: python3.13 webservice (as in the PRD)

This uses the older `webservice` command, which Toolforge says it will deprecate.

```bash
mkdir -p ~/www/python && cd ~/www/python
git clone https://github.com/DNShitobu/WikiCommons-Tube src
webservice --backend=kubernetes python3.13 shell
# inside the shell:
python3 -m venv ~/www/python/venv
source ~/www/python/venv/bin/activate
pip install --upgrade pip && pip install -r ~/www/python/src/requirements.txt
exit
webservice --backend=kubernetes python3.13 start
```

The python webservice imports `app` from `~/www/python/src/app.py`, which this repo provides.

### Redis

In production the app tries the shared Toolforge Redis (`TOOL_REDIS_URI`, which Toolforge sets) and falls back to memory if it is unreachable. Override with `REDIS_URL`. If Redis cannot be reached the log says so (`toolforge jobs logs webservice`). Outside production, `/api/health` also names the backend in use.

## Security

- Pages are built with `textContent`; a strict CSP with Trusted Types blocks inline script and HTML injection.
- URLs from Commons metadata must be https (media only from Wikimedia hosts). Titles containing API separators are rejected.
- Copied Wikitext and HTML snippets are escaped.
- Toolforge Redis is shared between tools, so cached values are signed with `CACHE_SECRET`. Without it the app uses memory only. Generate one with `python -c "import secrets; print(secrets.token_hex(32))"`.
- Each process has a budget of Wikimedia calls (200 in a burst, then 10 a second). Past it, uncached requests get a 503 "busy" answer. There is no per-visitor limit, so one heavy client can use up the budget for everyone.
- One visitor request may spend 25 seconds upstream. After 6 failures in a row, calls to Wikimedia pause for 20 seconds.
- Dependencies are pinned with hashes, so pip installs only those exact files. To upgrade, change the version and replace its hashes with the ones PyPI lists, then run `pip-audit`.

## Logo

The header and tab icon use the Wikimedia Commons logo, loaded from upload.wikimedia.org. The logo is a Wikimedia Foundation trademark, so the MIT license of this code does not cover it. See the Foundation's trademark policy before reusing it.

## Reuse tools

"Reuse list" (stored in the browser only) collects videos, images, recordings and documents and copies all credits at once. Each file has a short license summary, and "Help caption" lists videos that need subtitles.

## Configuration

All in `config.py`; every value that matters can be set through an environment variable: `USER_AGENT`, `REDIS_URL`, `REDIS_KEY_PREFIX`, `TTL_SEARCH` (3600), `TTL_SUBTITLES` (86400), `PAGE_SIZE` (24), `MAX_DEEP_CATEGORIES` (20), `UPSTREAM_CONCURRENCY` (4), `UPSTREAM_TIMEOUT` (10), `UPSTREAM_BURST` (200), `UPSTREAM_RATE` (10), `REQUEST_DEADLINE` (25), `BREAKER_THRESHOLD` (6), `BREAKER_SECONDS` (20), `CACHE_MAX_BYTES` (16 MiB per process).

## Where this differs from the PRD, and why

| PRD | Here | Reason |
|---|---|---|
| `iiprop=derivatives` | `prop=videoinfo&viprop=derivatives` | `derivatives` is not an `iiprop` on Commons (the API answers "Unrecognized value"). `videoinfo` returns the transcodes plus the same size, url and extmetadata fields. |
| `Category:Featured_videos_on_Wikimedia_Commons`, `Category:Quality_videos` via `categorymembers` | `deepcategory:"Featured videos"` etc. through search, with fallbacks (`config.SHELVES`) | The first is empty on Commons and Featured videos is a tree of sub-categories. `deepcategory:` searches the whole tree. |
| Wikidata `props=labels|claims` in one call | labels for all Q-IDs, claims only for language Q-IDs | Fetching claims for items like "Earth" is a very large payload; only language items need P424. Known languages are resolved from `config.LANGUAGES` without a call. |
| Background worker for deep category crawl | Synchronous BFS, 3 levels, 20 categories, cached 6 h | Toolforge webservices have no worker queue by default. The cap keeps the query within CirrusSearch limits. |
| Sort by duration / usage | Applies to the videos already loaded | CirrusSearch cannot sort by either; the UI says so. |
| Self-hosted Codex tokens downloaded from unpkg | A hand-written subset in `static/css/theme-wikimedia-ui.min.css` using Codex token names | Keeps the repo runnable offline. To use the full file: `curl -sSL https://unpkg.com/@wikimedia/codex-design-tokens/dist/theme-wikimedia-ui.css -o static/css/theme-wikimedia-ui.min.css` |

## Known limits

- The Dagbani preset returns no results today: no videos carry P407=Q32238 and `Category:Videos in Dagbani` does not exist yet. The empty state is the correct output.
- Few documents state a language: on 8 December 2026 about 31,000 of 7.5 million had an English statement. The language filter falls back to the `DjVu files in <Language>` categories, and for languages with neither (Hausa, for one) it offers a search for the language's name.
- Page-count and license filters, and sorting by pages or usage, work on results after they arrive, as the video filters do.
- Search says a document matches but not on which page.
- The audio language filter uses the files' language statements. With "Word pronunciations" chosen it uses the `Lingua Libre pronunciation-<code>` category instead, so the two can give different totals for one language.
- The "Music" and "Spoken Wikipedia" kinds hold only what Commons has put in those category trees.
- Images have no language filter, because few files say which language a map or diagram is in.
- The image shape and license filters, and sorting by size or usage, work on results after they arrive.
- Previous and next in the image viewer cover the pictures already loaded in the grid.
- The "has subtitles" filter checks the TimedText namespace once per video (cached 24 h), so a first uncached run of that filter takes several seconds. Each request checks one page of candidates, so a page can hold only a few results.
- Runs on Toolforge at https://commons-hub.toolforge.org. Gunicorn does not run on Windows, so local testing uses Flask's own server.
- Phabricator tickets T1, T8 (community post, CI/CD) are process tasks and are not code.

## Layout

```
app.py              WSGI entry (create_app, security headers)
config.py
services/commons_api.py   Action API client, SDC/Wikidata, derivatives, SRT→VTT
services/media_search.py  Search, filtering and details shared by documents, audio and images
services/documents.py     PDF and DjVu search, details, Wikisource links
services/audio.py         Audio search, playable copies, pronunciation names
services/images.py        Image search, thumbnail sizes, assessments
services/cache.py         HybridCache (Redis + cachetools.TTLCache)
routes/api.py, views.py
templates/, static/{css,js,i18n}
tests/
```
