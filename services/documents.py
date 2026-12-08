"""PDF and DjVu discovery. Commons accepts no other document formats.

Search runs through CirrusSearch, which also indexes the text layer inside a
file, so a query can match words on page 200 as well as the title.
"""
import re
from urllib.parse import urlsplit

from services.commons_api import MEDIA_HOSTS, safe_url
from services.media_search import MediaSearch, snippet_parts  # noqa: F401  (re-exported)

FORMATS = {"pdf": "application/pdf", "djvu": "image/vnd.djvu"}
PAGE_BUCKETS = {"short": (1, 10), "medium": (11, 50), "long": (51, 200), "book": (201, float("inf"))}
_PAGE_THUMB = re.compile(r"/page1-\d+px-")


def page_bucket(pages):
    for key, (lo, hi) in PAGE_BUCKETS.items():
        if lo <= pages <= hi:
            return key
    return "short"


def page_template(thumb_url):
    """Turn a first-page thumbnail address into one with {page} and {width} slots.

    The thumbnail server only accepts a few widths: 330, 500, 960 and 1280 are among them.
    """
    if not thumb_url or not _PAGE_THUMB.search(thumb_url):
        return ""
    return _PAGE_THUMB.sub("/page{page}-{width}px-", thumb_url, count=1)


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


class DocumentSearch(MediaSearch):
    SEARCH_KEY = "docs:"
    INFO_KEY = "di:"
    INFO_PARAMS = {"iiprop": "url|size|mime|timestamp|extmetadata", "iiurlwidth": 330}
    SORT_FIELDS = {"pages": "pages"}
    FILTERS = {"pages": "pages_bucket", "license": "license"}

    def scope_terms(self, p):
        formats = p.get("format") or []
        kind = "filemime:" + FORMATS[formats[0]] if len(formats) == 1 else "filetype:office"
        return [kind] + self.language_terms(p)

    def fallback_category(self, p):
        language = self.language(p)
        return "DjVu files in " + language["label"] if language else ""

    def accepts(self, raw):
        return raw.get("mime") in FORMATS.values()

    def normalise(self, page, raw):
        item = self.common_fields(page, raw)
        pages = int(raw.get("pagecount") or 1)
        thumb = safe_url(raw.get("thumburl"), MEDIA_HOSTS)
        item.update(format="djvu" if raw.get("mime") == FORMATS["djvu"] else "pdf",
                    pages=pages, pages_bucket=page_bucket(pages),
                    thumb=thumb, page_template=page_template(thumb))
        return item

    def extra_detail(self, item, usage):
        item["wikisource"] = wikisource_links(usage, item["name"])
