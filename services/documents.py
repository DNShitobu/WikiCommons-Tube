"""PDF and DjVu discovery. Commons accepts no other document formats.

Search runs through CirrusSearch, which also indexes the text layer inside a
file, so a query can match words on page 200 as well as the title.
"""
import hashlib
import html as htmllib
import json
import re
from urllib.parse import quote, urlsplit

import bleach

from services.commons_api import (MEDIA_HOSTS, PAGE_HOSTS, UpstreamError, classify_license,
                                  normalize_filename, safe_url, strip_html)

FORMATS = {"pdf": "application/pdf", "djvu": "image/vnd.djvu"}
PAGE_BUCKETS = {"short": (1, 10), "medium": (11, 50), "long": (51, 200), "book": (201, float("inf"))}
# Widths the Wikimedia thumbnail server accepts; other sizes are refused with HTTP 400.
PAGE_WIDTHS = (330, 500, 960, 1280)
_PAGE_THUMB = re.compile(r"/page1-\d+px-")
_MATCH = re.compile(r'(<span class="searchmatch">.*?</span>)', re.S)
# Hidden values of license templates that the search index runs together, e.g. "0falsefalse".
_TEMPLATE_RESIDUE = re.compile(r"\b\d*(?:true|false){2,}")


def page_bucket(pages):
    for key, (lo, hi) in PAGE_BUCKETS.items():
        if lo <= pages <= hi:
            return key
    return "short"


def page_template(thumb_url):
    """Turn a first-page thumbnail address into one with {page} and {width} slots."""
    if not thumb_url or not _PAGE_THUMB.search(thumb_url):
        return ""
    return _PAGE_THUMB.sub("/page{page}-{width}px-", thumb_url, count=1)


def _plain(fragment):
    text = htmllib.unescape(bleach.clean(fragment, tags=[], attributes={}, strip=True))
    text = re.sub(r"</?[A-Za-z!][^<>]*>", "", text)
    return re.sub(r"\s+", " ", text)


def snippet_parts(snippet):
    """Search snippet as [{"t": text, "hit": bool}], or [] if nothing is highlighted.

    The page builds the highlight itself, so no upstream HTML reaches the browser.
    """
    snippet = (snippet or "")[:1000]
    if 'class="searchmatch"' not in snippet:
        return []
    parts = []
    for piece in _MATCH.split(snippet):
        text = _TEMPLATE_RESIDUE.sub("", _plain(piece))
        if text.strip() or (text and parts):
            parts.append({"t": text, "hit": bool(_MATCH.fullmatch(piece))})
    return parts


def wikisource_links(usage, name):
    """One link per Wikisource that uses the file, preferring its index page."""
    best = {}
    for use in usage:
        wiki = str(use.get("wiki") or "")
        url = safe_url(use.get("url"))
        if not wiki.endswith("wikisource.org") or not url or urlsplit(url).hostname != wiki:
            continue
        title = str(use.get("title") or "").replace("_", " ")
        # "Index:Name.djvu" (the namespace word is local to each wiki), not one of its pages.
        is_index = title.endswith(":" + name)
        if wiki not in best or (is_index and not best[wiki]["index"]):
            best[wiki] = {"wiki": wiki, "url": url, "index": is_index}
    return sorted(best.values(), key=lambda link: (not link["index"], link["wiki"]))[:8]


class DocumentSearch:
    def __init__(self, client):
        self.client = client

    @property
    def cfg(self):
        return self.client.cfg

    # ---- search -------------------------------------------------------------
    def build_query(self, p):
        formats = p.get("format") or []
        parts = ["filemime:" + FORMATS[formats[0]] if len(formats) == 1 else "filetype:office"]
        if p.get("_lang_category"):
            parts.append('deepcategory:"%s"' % p["_lang_category"])
        else:
            qid = self.client.resolve_language_qid(p)
            if qid:
                parts.append("haswbstatement:P407=%s" % qid)
        if p.get("category"):
            parts.append('incategory:"%s"' % re.sub(r'["\\|]', "", p["category"]))
        q = re.sub(r"[\x00-\x1f]", " ", p.get("q", "")).strip()
        q = re.sub(r"(?i)\b(insource|intitle):\s*/", r"\1 ", q)
        if q:
            parts.append(q)
        return " ".join(parts)

    def _search_page(self, query, offset, limit, sort):
        srsort = {"newest": "create_timestamp_desc", "random": "random"}.get(sort, "relevance")
        data = self.client.commons(
            action="query", list="search", srsearch=query, srnamespace=6,
            srlimit=limit, sroffset=offset, srsort=srsort, srprop="snippet", srinfo="totalhits",
        )
        result = data.get("query", {})
        rows = [(r["title"], r.get("snippet", "")) for r in result.get("search", [])]
        return rows, result.get("searchinfo", {}).get("totalhits"), "continue" in data

    def info(self, titles):
        """Return {title: normalised dict}; titles that are not PDF or DjVu are left out."""
        out, missing = {}, []
        for t in titles:
            hit = self.client.cache.get("di:" + t)
            if hit:
                out[t] = hit
            else:
                missing.append(t)
        for i in range(0, len(missing), 50):
            data = self.client.commons(
                action="query", titles="|".join(missing[i:i + 50]), prop="imageinfo",
                iiprop="url|size|mime|timestamp|extmetadata", iiurlwidth=330,
            )
            for page in data.get("query", {}).get("pages", []):
                ii = (page.get("imageinfo") or [None])[0]
                if not ii or ii.get("mime") not in FORMATS.values():
                    continue
                item = self._normalise(page, ii)
                self.client.cache.set("di:" + item["title"], item, self.cfg.TTL_SEARCH)
                out[item["title"]] = item
        return out

    def _normalise(self, page, ii):
        meta = ii.get("extmetadata") or {}

        def mv(key):
            return (meta.get(key) or {}).get("value", "")

        title = page["title"]
        pages = int(ii.get("pagecount") or 1)
        lic_name = strip_html(mv("LicenseShortName")) or strip_html(mv("UsageTerms"))
        template = page_template(safe_url(ii.get("thumburl"), MEDIA_HOSTS))
        return {
            "title": title,
            "name": title.split(":", 1)[1],
            "pageid": page.get("pageid"),
            "page_url": safe_url(ii.get("descriptionurl"), PAGE_HOSTS)
            or "%s/wiki/%s" % (self.cfg.COMMONS_BASE, quote(title.replace(" ", "_"))),
            "format": "djvu" if ii.get("mime") == FORMATS["djvu"] else "pdf",
            "mime": ii.get("mime", ""),
            "pages": pages,
            "pages_bucket": page_bucket(pages),
            "size": ii.get("size") or 0,
            "uploaded": ii.get("timestamp", ""),
            "license": {"name": lic_name, "key": classify_license(lic_name),
                        "url": safe_url(mv("LicenseUrl"))},
            "author": strip_html(mv("Artist"))[:200],
            "description": strip_html(mv("ImageDescription"))[:600],
            "categories": [c for c in mv("Categories").split("|") if c][:12],
            "thumb": safe_url(ii.get("thumburl"), MEDIA_HOSTS),
            "page_template": template,
            "url": safe_url(ii.get("url"), MEDIA_HOSTS),
            "languages": [], "depicts": [],
        }

    # ---- orchestration ------------------------------------------------------
    def search(self, p):
        """Search, enrich and filter, fetching further pages while filters thin the results."""
        cache = self.client.cache
        key = "docs:" + hashlib.sha1(json.dumps(p, sort_keys=True).encode()).hexdigest()
        sort = p.get("sort") or "relevance"
        hit = None if sort == "random" else cache.get(key)
        if hit is not None:
            return hit

        p = dict(p)
        notes = []
        page_size = p.get("limit") or self.cfg.PAGE_SIZE
        offset = int(p.get("offset") or 0)
        has_filters = bool(p.get("pages") or p.get("license"))
        max_fetches = self.cfg.BACKFILL_MAX_FETCHES if has_filters else 1
        language = self._language_label(p)
        # Later pages of a category fallback arrive with the flag set by the browser.
        if language and p.get("fallback"):
            p["_lang_category"] = "DjVu files in " + language
            notes.append("lang_category_fallback")

        collected, total, more, fetches = [], None, True, 0
        while len(collected) < page_size and more and fetches < max_fetches:
            rows, tot, more = self._search_page(self.build_query(p), offset, page_size, sort)
            if tot is not None and total is None:
                total = tot
            if not rows and not offset and language and not p.get("_lang_category"):
                # No language statements match: most files have none, so try the category.
                p["_lang_category"] = "DjVu files in " + language
                notes.append("lang_category_fallback")
                total, more = None, True
                continue
            fetches += 1
            offset += len(rows)
            if not rows:
                more = False
                break
            infos = self.info([t for t, _ in rows])
            batch = []
            for title, snippet in rows:
                if title in infos:
                    item = dict(infos[title])
                    item["match"] = snippet_parts(snippet) if p.get("q") else []
                    batch.append(item)
            batch = self._filter(batch, p)
            self.client.enrich(batch, p.get("ui_lang", "en"))
            collected.extend(batch)

        if sort == "pages":
            collected.sort(key=lambda i: -i["pages"])
        elif sort == "usage":
            counts = self.client.usage_counts([i["title"] for i in collected])
            for item in collected:
                item["usage"] = counts.get(item["title"], 0)
            collected.sort(key=lambda i: -i["usage"])

        result = {
            "items": collected,
            "next_offset": offset if more else None,
            "total_hits": total,
            "notes": notes,
        }
        if sort != "random":
            cache.set(key, result, self.cfg.TTL_SEARCH if collected else 300)
        return result

    def _language_label(self, p):
        qid = self.client.resolve_language_qid(p)
        return next((lang["label"] for lang in self.cfg.LANGUAGES if lang["qid"] == qid), "")

    @staticmethod
    def _filter(items, p):
        pages, lic = set(p.get("pages") or []), set(p.get("license") or [])
        return [i for i in items
                if (not pages or i["pages_bucket"] in pages) and (not lic or i["license"]["key"] in lic)]

    def detail(self, filename, ui_lang="en"):
        name = normalize_filename(filename)
        title = "File:" + name
        info = self.info([title]).get(title)
        if not info:
            return None
        info = dict(info)
        self.client.enrich([info], ui_lang)
        try:
            usage = self.client.usage_detail(title, limit=500)
        except UpstreamError:
            usage = []
        info["wikisource"] = wikisource_links(usage, info["name"])
        info["usage_pages"] = len(usage)
        return info
