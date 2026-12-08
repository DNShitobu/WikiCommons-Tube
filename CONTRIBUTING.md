# Contributing to Commons Hub

You're welcome to fix bugs, improve the interface, translate it or add features. Commons Hub covers video, images, audio and documents (PDF and DjVu), and it is meant to grow into other things you can do with Wikimedia Commons.

For anything large, open an [issue](https://github.com/DNShitobu/WikiCommons-Tube/issues) first and describe what you want to build, so you don't spend time on something that won't fit.

## Run it on your computer

You need Python (Toolforge runs 3.13) and git. No Wikimedia account, API key or database is needed. Redis is optional.

```bash
git clone https://github.com/DNShitobu/WikiCommons-Tube
cd WikiCommons-Tube
python -m venv venv
```

On Windows (PowerShell):

```powershell
.\venv\Scripts\pip install -r requirements-dev.txt
.\venv\Scripts\python app.py
```

On Linux or macOS:

```bash
venv/bin/pip install -r requirements-dev.txt
venv/bin/python app.py
```

Then open http://127.0.0.1:5000. The app reads from the live Commons API, so you need to be online. Set `USER_AGENT` to something with your own contact details if you will be making many requests; see Wikimedia's User-Agent policy.

Restart the app after changing Python files or templates.

## Run the tests

```powershell
.\venv\Scripts\python -m pytest
```

On Linux or macOS use `venv/bin/python -m pytest`. Add a test when you fix a bug or add behaviour on the server side. Tests should not call Wikimedia: use a fake client or transport, as the existing ones in `tests/test_core.py` do.

There are no automated tests for the browser code. If you change it, try your change on a narrow and a wide screen, with the interface in English and in Arabic (right to left).

## Where things are

| Path | What it holds |
|---|---|
| `app.py` | app setup and security headers |
| `config.py` | settings, home page shelves, hubs and language lists |
| `services/commons_api.py` | everything that talks to Wikimedia |
| `services/media_search.py` | search and filtering shared by documents, audio and images |
| `services/documents.py`, `services/audio.py`, `services/images.py` | what is particular to each kind of file |
| `static/js/medialist.js` | the filtered list and dialog handling those views use |
| `static/js/documents.js`, `static/js/audio.js`, `static/js/images.js` | the documents view and reader, the audio view, the image grid and viewer |
| `services/cache.py` | memory and Redis cache |
| `routes/` | API endpoints and page routes |
| `templates/`, `static/` | HTML, JavaScript, CSS and translations |

## Translate the interface

The interface is available in English, French, Spanish and Arabic. To add a language:

1. Copy `static/i18n/en.json` to `static/i18n/<code>.json`, using the language code (for example `ha.json`).
2. Translate the values. Leave the keys, and placeholders such as `{n}`, as they are.
3. Add an entry to `UI_LANGUAGES` in `config.py` with the code, the language's own name, and `dir` set to `ltr` or `rtl`.
4. Restart the app and open `http://127.0.0.1:5000/?ui=<code>`.

Missing keys appear in English. To list them (replace `ha` with your code):

```bash
python -c "import json; load = lambda c: json.load(open('static/i18n/' + c + '.json', encoding='utf-8')); print(sorted(set(load('en')) - set(load('ha'))))"
```

Corrections to the existing translations are welcome too.

The languages in the video, audio and document language filters are a separate list, `LANGUAGES` in `config.py`. Each entry needs the language's Wikidata Q-ID, its Wikimedia language code and its ISO 639-3 code (`iso3`, used for Lingua Libre).

## Rules for code changes

Text from Commons can be edited by anyone, so treat it as hostile.

- Put it on the page with `textContent`. Don't use `innerHTML`; the content security policy blocks it.
- Don't load scripts, styles, fonts or trackers from other sites.
- Check titles and URLs with the existing helpers (`valid_title`, `safe_url`) before using them.
- Send Wikimedia requests through the client in `services/commons_api.py`, so the call budget and time limits apply.
- Keep search terms out of log messages.
- Put new interface text in all four translation files. English text in the others is acceptable if you can't translate it; say so in your pull request.
- Use CSS logical properties (`margin-inline-start`, not `margin-left`) so right-to-left layouts keep working.

If you add or upgrade a dependency, pin the exact version in `requirements.txt` (or `requirements-dev.txt`) with the file hashes PyPI lists, including anything it pulls in.

## Send your change

1. Fork the repository and create a branch.
2. Make one change per pull request.
3. Run the tests. GitHub runs them again on your pull request, along with a check of the dependencies for known vulnerabilities.
4. Open a pull request against `main`. Say what changed, why, and how you checked it. A screenshot helps for visual changes.

Never commit passwords, tokens, SSH keys or `.env` files.

## Report a problem

Open an issue with what you did, what you expected and what happened, plus your browser and the address of the page.

For a security problem, don't post the details publicly. Open an issue that only says you have a security problem to report, and the maintainer will arrange a private way to receive it.

## License

Commons Hub is released under the [MIT License](LICENSE). By sending a contribution you agree that it is released under the same license. Don't copy in code whose license doesn't allow that.

Videos, images, recordings, documents and metadata from Commons keep their own licenses, and the Wikimedia Commons logo is a Wikimedia Foundation trademark that the MIT License does not cover.
