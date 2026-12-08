"""Image discovery: photographs, drawings, diagrams and maps."""
from services.commons_api import MEDIA_HOSTS, safe_url, strip_html
from services.media_search import MediaSearch

FORMATS = {"jpeg": "image/jpeg", "png": "image/png", "svg": "image/svg+xml",
           "gif": "image/gif", "tiff": "image/tiff", "webp": "image/webp"}
# Commons records its community assessments as P6731 statements.
QUALITIES = {"featured": "Q63348049", "quality": "Q63348069", "valued": "Q63348040"}
SIZES = {"large": 1920, "huge": 4000}          # least width in pixels
ORIENTATIONS = ("landscape", "portrait", "square")
# Browsers cannot show TIFF, so only its rendered copies are offered for viewing.
_SHOWABLE = {"image/jpeg", "image/png", "image/svg+xml", "image/gif", "image/webp"}
# The thumbnail server only accepts a few widths.
_WIDTHS = (330, 500, 960, 1280, 1920, 3840)
_THUMB_WIDTH = 500


def orientation(width, height):
    ratio = width / height if width and height else 1
    return "landscape" if ratio > 1.05 else "portrait" if ratio < 0.95 else "square"


def thumb_template(thumb_url):
    """Turn a thumbnail address into one with a {width} slot ("" if it is not one)."""
    path = (thumb_url or "").split("?")[0]
    head, slash, last = path.rpartition("/")
    marker = "%dpx-" % _THUMB_WIDTH
    if "/thumb/" not in head or marker not in last:
        return ""
    return head + slash + last.replace(marker, "{width}px-", 1)


def renditions(template, width, mime):
    """{width: address} for the rendered copies that exist for a file."""
    if not template:
        return {}
    # A bitmap is never scaled up; a drawing can be rendered at any width.
    return {w: template.replace("{width}", str(w)) for w in _WIDTHS
            if w < width or mime == "image/svg+xml"}


def _pick(copies, wanted, fallback):
    """The widest copy no wider than wanted, else the fallback."""
    fitting = [w for w in copies if w <= wanted]
    return copies[max(fitting)] if fitting else fallback


class ImageSearch(MediaSearch):
    SEARCH_KEY = "images:"
    INFO_KEY = "im:"
    INFO_PARAMS = {"iiprop": "url|size|mime|timestamp|extmetadata", "iiurlwidth": _THUMB_WIDTH}
    SORT_FIELDS = {"largest": "pixels"}
    FILTERS = {"orientation": "orientation", "license": "license"}
    ENRICH_RESULTS = False          # tiles show no depicts, so spare the visitor the wait

    @staticmethod
    def _shows_featured(p):
        """With nothing chosen, open on featured pictures, not on all 138 million files."""
        chosen = any(p.get(k) for k in ("q", "category", "format", "quality", "size"))
        return not chosen and p.get("sort") != "newest"

    def initial_notes(self, p):
        return ["featured_default"] if self._shows_featured(p) else []

    def scope_terms(self, p):
        formats = p.get("format") or []
        parts = ["filemime:" + FORMATS[formats[0]] if len(formats) == 1 else "filetype:bitmap|drawing"]
        quality = "featured" if self._shows_featured(p) else p.get("quality")
        if quality in QUALITIES:
            parts.append("haswbstatement:P6731=" + QUALITIES[quality])
        if p.get("size") in SIZES:
            parts.append("filew:>%d" % (SIZES[p["size"]] - 1))
        return parts

    def accepts(self, raw):
        return raw.get("mime") in FORMATS.values()

    def normalise(self, page, raw):
        item = self.common_fields(page, raw)
        meta = raw.get("extmetadata") or {}
        mime = item["mime"]
        width, height = int(raw.get("width") or 0), int(raw.get("height") or 0)
        thumb = safe_url(raw.get("thumburl"), MEDIA_HOSTS)
        original = item["url"]
        copies = renditions(thumb_template(thumb), width, mime)
        full = original if mime in _SHOWABLE else ""
        assessed = str((meta.get("Assessments") or {}).get("value", "")).split("|")
        item.update(
            format=next(k for k, v in FORMATS.items() if v == mime),
            width=width, height=height, pixels=width * height,
            orientation=orientation(width, height),
            thumb=thumb,
            thumb_small=copies.get(330, thumb),
            view=_pick(copies, 1280, full or thumb),
            large=copies.get(3840) or (full if mime != "image/svg+xml" else "") or _pick(copies, 3840, thumb),
            downloads=[{"width": w, "height": round(w * height / width), "url": copies[w]}
                       for w in (500, 960, 1920, 3840) if w in copies and width],
            assessments=[a for a in QUALITIES if a in assessed],
            taken=strip_html((meta.get("DateTimeOriginal") or {}).get("value", ""))[:40],
        )
        return item
