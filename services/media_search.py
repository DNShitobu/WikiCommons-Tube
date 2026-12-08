"""What document, audio and image search share: query building, details, filtering and paging.

A subclass says which files it covers and how to describe one.
"""
import hashlib
import html as htmllib
import json
import re
from urllib.parse import quote

import bleach

from services.commons_api import (MEDIA_HOSTS, PAGE_HOSTS, UpstreamError, classify_license,
                                  normalize_filename, safe_url, strip_html)

_MATCH = re.compile(r'(<span class="searchmatch">.*?</span>)', re.S)
# Hidden values of license templates that the search index runs together, e.g. "0falsefalse".
_TEMPLATE_RESIDUE = re.compile(r"\b\d*(?:true|false){2,}")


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


class MediaSearch:
    SEARCH_KEY = ""                 # cache key prefixes
    INFO_KEY = ""
    INFO_PROP = "imageinfo"         # "videoinfo" also lists the transcoded copies
    INFO_PARAMS = {}
    SORT_FIELDS = {}                # sort name -> item field, largest first
    FILTERS = {}                    # request parameter -> item value it must match
    ENRICH_RESULTS = True           # look up languages and depicts for the list, not only for details

    def __init__(self, client):
        self.client = client

    @property
    def cfg(self):
        return self.client.cfg

    # ---- to be provided by subclasses ---------------------------------------
    def scope_terms(self, p):
        raise NotImplementedError

    def fallback_category(self, p):
        """Category to try when no file states the chosen language ("" for none)."""
        return ""

    def initial_notes(self, p):
        """Anything the page should say about how the search was narrowed."""
        return []

    def accepts(self, raw):
        raise NotImplementedError

    def normalise(self, page, raw):
        raise NotImplementedError

    def extra_detail(self, item, usage):
        pass

    # ---- shared --------------------------------------------------------------
    def language(self, p):
        """The preset language the request asks for, or None."""
        qid = self.client.resolve_language_qid(p)
        return next((lang for lang in self.cfg.LANGUAGES if lang["qid"] == qid), None)

    def language_terms(self, p):
        if p.get("_lang_category"):
            return ['deepcategory:"%s"' % p["_lang_category"]]
        qid = self.client.resolve_language_qid(p)
        return ["haswbstatement:P407=%s" % qid] if qid else []

    def build_query(self, p):
        parts = self.scope_terms(p)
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
        """Return {title: normalised dict}; files of other kinds are left out."""
        out, missing = {}, []
        for t in titles:
            hit = self.client.cache.get(self.INFO_KEY + t)
            if hit:
                out[t] = hit
            else:
                missing.append(t)
        for i in range(0, len(missing), 50):
            data = self.client.commons(action="query", titles="|".join(missing[i:i + 50]),
                                       prop=self.INFO_PROP, **self.INFO_PARAMS)
            for page in data.get("query", {}).get("pages", []):
                raw = (page.get(self.INFO_PROP) or [None])[0]
                if not raw or not self.accepts(raw):
                    continue
                item = self.normalise(page, raw)
                self.client.cache.set(self.INFO_KEY + item["title"], item, self.cfg.TTL_SEARCH)
                out[item["title"]] = item
        return out

    def common_fields(self, page, raw):
        meta = raw.get("extmetadata") or {}

        def mv(key):
            return (meta.get(key) or {}).get("value", "")

        title = page["title"]
        lic_name = strip_html(mv("LicenseShortName")) or strip_html(mv("UsageTerms"))
        return {
            "title": title,
            "name": title.split(":", 1)[1],
            "pageid": page.get("pageid"),
            "page_url": safe_url(raw.get("descriptionurl"), PAGE_HOSTS)
            or "%s/wiki/%s" % (self.cfg.COMMONS_BASE, quote(title.replace(" ", "_"))),
            "mime": raw.get("mime", ""),
            "size": raw.get("size") or 0,
            "uploaded": raw.get("timestamp", ""),
            "license": {"name": lic_name, "key": classify_license(lic_name),
                        "url": safe_url(mv("LicenseUrl"))},
            "author": strip_html(mv("Artist"))[:200],
            "description": strip_html(mv("ImageDescription"))[:600],
            "categories": [c for c in mv("Categories").split("|") if c][:12],
            "url": safe_url(raw.get("url"), MEDIA_HOSTS),
            "languages": [], "depicts": [],
        }

    def _keep(self, item, p):
        for name, field in self.FILTERS.items():
            wanted = p.get(name)
            if not wanted:
                continue
            value = item["license"]["key"] if field == "license" else item[field]
            if value not in wanted:
                return False
        return True

    def search(self, p):
        """Search, enrich and filter, fetching further pages while filters thin the results."""
        cache = self.client.cache
        key = self.SEARCH_KEY + hashlib.sha1(json.dumps(p, sort_keys=True).encode()).hexdigest()
        sort = p.get("sort") or "relevance"
        hit = None if sort == "random" else cache.get(key)
        if hit is not None:
            return hit

        p = dict(p)
        notes = list(self.initial_notes(p))
        page_size = p.get("limit") or self.cfg.PAGE_SIZE
        offset = int(p.get("offset") or 0)
        has_filters = any(p.get(name) for name in self.FILTERS)
        max_fetches = self.cfg.BACKFILL_MAX_FETCHES if has_filters else 1
        fallback = self.fallback_category(p)
        # Later pages of a category fallback arrive with the flag set by the browser.
        if fallback and p.get("fallback"):
            p["_lang_category"] = fallback
            notes.append("lang_category_fallback")

        collected, total, more, fetches = [], None, True, 0
        while len(collected) < page_size and more and fetches < max_fetches:
            rows, tot, more = self._search_page(self.build_query(p), offset, page_size, sort)
            if tot is not None and total is None:
                total = tot
            if not rows and not offset and fallback and not p.get("_lang_category"):
                # No language statements match, so try the category instead.
                p["_lang_category"] = fallback
                notes.append("lang_category_fallback")
                total, more = None, True        # the empty answer must not end the loop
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
            batch = [item for item in batch if self._keep(item, p)]
            if self.ENRICH_RESULTS:
                self.client.enrich(batch, p.get("ui_lang", "en"))
            collected.extend(batch)

        if sort in self.SORT_FIELDS:
            collected.sort(key=lambda i: -i[self.SORT_FIELDS[sort]])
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

    def detail(self, filename, ui_lang="en"):
        title = "File:" + normalize_filename(filename)
        info = self.info([title]).get(title)
        if not info:
            return None
        info = dict(info)
        self.client.enrich([info], ui_lang)
        try:
            usage = self.client.usage_detail(title, limit=500)
        except UpstreamError:
            usage = []
        info["usage_pages"] = len(usage)
        self.extra_detail(info, usage)
        return info
