"""Wikimedia client for Commons Hub.

Contains:
  * the Action API client (rate-limit aware, User-Agent compliant)
  * CirrusSearch query building and pagination auto-backfilling
  * Structured Data on Commons (P407 / P180) + Wikidata label / P424 resolution
  * iiprop-style derivative (transcode) selection (via prop=videoinfo)
  * bleach HTML sanitisation of extmetadata
  * TimedText SRT -> WebVTT conversion
"""
import hashlib
import html as htmllib
import json
import logging
import re
import threading
import time
from types import SimpleNamespace
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import quote, urlsplit

import bleach
import requests


log = logging.getLogger(__name__)


class UpstreamError(Exception):
    """Raised when Wikimedia APIs fail after retries."""


# --------------------------------------------------------------------------
# Pure helpers (unit-tested without network)
# --------------------------------------------------------------------------
DURATION_BUCKETS = {
    "short": (0, 60),
    "medium": (60, 300),
    "long": (300, 1200),
    "feature": (1200, float("inf")),
}
RES_TIERS = ("sd", "hd", "fhd", "4k")
TRANSCODE_CHAIN = ["720p.vp9.webm", "480p.vp9.webm", "360p.webm", "1080p.vp9.webm"]
PLAYABLE_MIMES = ("video/webm", "video/mp4")


_TAG_SHAPE = re.compile(r"</?[A-Za-z!][^<>]*>")


def strip_html(value):
    """Sanitise with bleach (no tags allowed), then unescape for textContent use."""
    if not value:
        return ""
    cleaned = bleach.clean(str(value), tags=[], attributes={}, strip=True)
    text = htmllib.unescape(cleaned)
    # Unescaping can turn "&lt;img&gt;" back into a tag. The page shows this as text, but
    # drop it anyway in case it is ever used another way. "a < b > c" is left alone.
    found = 1
    while found:
        text, found = _TAG_SHAPE.subn("", text)
    return re.sub(r"\s+", " ", text).strip()


MEDIA_HOSTS = ("upload.wikimedia.org", "thumb.wikimedia.org")
PAGE_HOSTS = ("commons.wikimedia.org",)
# Characters MediaWiki forbids in titles. "|" matters most: the API reads it as a list separator.
_BAD_TITLE = re.compile(r"[\x00-\x1f\x7f#<>\[\]{}|]")


def safe_url(url, hosts=None):
    """Return url only if it is plain https (optionally on an allowed host), else ""."""
    url = str(url or "").strip()
    if url.startswith("//"):
        url = "https:" + url
    elif url.startswith("http://"):
        url = "https://" + url[7:]
    if not url.startswith("https://") or re.search(r"[\s\x00-\x1f\"'<>\\`]", url):
        return ""
    try:
        parts = urlsplit(url)
    except ValueError:
        return ""
    if parts.username or parts.password or not parts.hostname:
        return ""
    if hosts and parts.hostname not in hosts:
        return ""
    return url


def valid_title(name):
    return bool(name) and len(name.encode("utf-8")) <= 255 and not _BAD_TITLE.search(name)


def is_video(info):
    """Commons reports a media type; .ogg containers can be audio, so MIME alone is not enough."""
    kind = info.get("mediatype")
    return kind == "VIDEO" if kind else str(info.get("mime", "")).startswith("video/")


def normalize_filename(name):
    name = (name or "").strip()
    name = re.sub(r"^(File|Fichier|Archivo):", "", name, flags=re.I)
    return name.replace("_", " ").strip()


def duration_bucket(seconds):
    for key, (lo, hi) in DURATION_BUCKETS.items():
        if lo <= seconds < hi:
            return key
    return "feature"


def resolution_tier(width, height):
    """sd <720p, hd 720p+, fhd 1080p+, 4k 2160p+ (portrait/scope aware)."""
    if not width or not height:
        return "sd", 0
    eff = int(max(min(width, height), max(width, height) * 9 / 16))
    if eff >= 2160:
        return "4k", eff
    if eff >= 1080:
        return "fhd", eff
    if eff >= 720:
        return "hd", eff
    return "sd", eff


def classify_license(short_name):
    s = (short_name or "").lower().replace("-", " ")
    if "cc0" in s or "public domain" in s or s.startswith("pd") or "cc zero" in s:
        return "cc0"
    if "cc by sa" in s:
        return "cc-by-sa"
    if "cc by" in s:
        return "cc-by"
    return "other"


def thumb_srcset(thumb_url):
    """Derive a srcset from a thumb.wikimedia.org URL (standard thumb steps)."""
    if not thumb_url or not re.search(r"/\d+px-", thumb_url):
        return ""
    parts = []
    for w in (330, 500, 960):
        parts.append("%s %dw" % (re.sub(r"/\d+px-", "/%dpx-" % w, thumb_url, count=1), w))
    return ", ".join(parts)


def build_sources(info):
    """Playable source list following the strict transcode fallback chain.

    720p.vp9.webm -> 480p.vp9.webm -> 360p.webm -> 1080p.vp9.webm -> original.
    Any other web-playable derivative is appended (by height) so the quality
    selector can offer it; the original file is always the last resort.
    """
    derivs = {}
    for d in info.get("derivatives") or []:
        mime = (d.get("type") or "").split(";")[0].strip()
        if mime in PLAYABLE_MIMES and d.get("src"):
            derivs[d.get("transcodekey")] = d

    def to_src(d, kind):
        key = d.get("transcodekey", "")
        h = d.get("height") or 0
        return {
            "key": key,
            "label": ("%dp" % h if h else key) + (" · " + key.split(".")[1].upper()
                                                  if key.count(".") >= 2 and key.split(".")[1] in ("vp9", "vp8", "av1", "h264") else ""),
            "url": d["src"],
            "type": d.get("type", ""),
            "height": h,
            "width": d.get("width") or 0,
            "bandwidth": d.get("bandwidth") or 0,
            "kind": kind,
        }

    ordered, seen = [], set()
    for key in TRANSCODE_CHAIN:
        if key in derivs:
            ordered.append(to_src(derivs[key], "derivative"))
            seen.add(key)
    rest = [d for k, d in derivs.items() if k not in seen]
    rest.sort(key=lambda d: -(d.get("height") or 0))
    ordered.extend(to_src(d, "derivative") for d in rest)

    mime = info.get("mime", "")
    if info.get("url"):
        ordered.append({
            "key": "original",
            "label": "Original",
            "url": info["url"],
            "type": mime,
            "height": info.get("height") or 0,
            "width": info.get("width") or 0,
            "bandwidth": 0,
            "kind": "original",
            "legacy": mime not in PLAYABLE_MIMES,
        })
    return ordered


# ---------------------------- SRT -> WebVTT -------------------------------
_TS = r"(?:(\d{1,2}):)?(\d{1,2}):(\d{1,2})(?:[,.:](\d{1,3}))?"
_CUE_RE = re.compile(r"^\s*" + _TS + r"\s*-+>\s*" + _TS + r"\s*(?:\S.*)?$")
_TAG_KEEP = re.compile(r"(</?[ibu]>)", re.I)


MAX_SUBTITLE_CHARS = 300_000      # a feature film's subtitles are well under this
MAX_SUBTITLE_LINE = 1_000


def _fmt_ts(h, m, s, ms):
    ms = (ms or "0").ljust(3, "0")[:3]
    return "%02d:%02d:%02d.%s" % (int(h or 0), int(m), int(s), ms)


def _clean_cue_text(line):
    line = re.sub(r"</?nowiki\s*/?>", "", line, flags=re.I)
    line = re.sub(r"\{\{[^{}]*\}\}", "", line)
    line = re.sub(r"\[\[(?:[^\[\]|]*\|)?([^\[\]]*)\]\]", r"\1", line)
    line = re.sub(r"'''?", "", line)
    out = []
    for tok in _TAG_KEEP.split(line):
        if _TAG_KEEP.fullmatch(tok):
            out.append(tok.lower())
            continue
        tok = re.sub(r"<[^<>]*>", "", tok)      # drop any other tag
        tok = htmllib.unescape(tok)
        tok = tok.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
        out.append(tok)
    text = "".join(out).replace("--&gt;", "-&gt;").strip()
    # close unbalanced inline tags so one bad cue cannot disturb the next
    for t in "ibu":
        opens = len(re.findall("<%s>" % t, text))
        closes = len(re.findall("</%s>" % t, text))
        text += ("</%s>" % t) * max(0, opens - closes)
        if closes > opens:
            text = re.sub("</%s>" % t, "", text, count=closes - opens)
    return text


def srt_to_vtt(srt_text):
    """Resilient SRT(wikitext) -> WebVTT. Malformed blocks are skipped silently."""
    if not srt_text or len(srt_text) > MAX_SUBTITLE_CHARS:
        return "WEBVTT\n\n"
    text = srt_text.lstrip("﻿").replace("\r\n", "\n").replace("\r", "\n")
    text = "\n".join(line[:MAX_SUBTITLE_LINE] for line in text.split("\n"))
    text = re.sub(r"</?(?:pre|syntaxhighlight)[^<>]*>", "", text, flags=re.I)
    blocks = re.split(r"\n\s*\n", text.strip())
    cues = []
    for block in blocks:
        lines = [ln for ln in block.split("\n")]
        idx = None
        for i, ln in enumerate(lines[:3]):
            if _CUE_RE.match(ln):
                idx = i
                break
        if idx is None:
            continue
        m = _CUE_RE.match(lines[idx])
        g = m.groups()
        try:
            start = _fmt_ts(*g[0:4])
            end = _fmt_ts(*g[4:8])
        except (TypeError, ValueError):
            continue
        body = [_clean_cue_text(ln) for ln in lines[idx + 1:]]
        body = [b for b in body if b]
        if not body:
            continue
        cues.append((start, end, "\n".join(body)))
    out = ["WEBVTT", ""]
    for n, (start, end, body) in enumerate(cues, 1):
        out.extend([str(n), "%s --> %s" % (start, end), body, ""])
    return "\n".join(out) + "\n"


# --------------------------------------------------------------------------
# Client
# --------------------------------------------------------------------------
LANG_RE = re.compile(r"^(?=.{2,35}\Z)[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*\Z")
QID_RE = re.compile(r"^Q[0-9]{1,12}\Z")


class UpstreamBusy(Exception):
    """Our own call budget is spent. Not an UpstreamError, so no helper swallows it and caches a gap."""


class CallBudget:
    """Token bucket shared by all threads of one process."""

    def __init__(self, rate, burst, clock=time.monotonic):
        self.rate, self.burst, self.clock = float(rate), float(burst), clock
        self.tokens, self.last = float(burst), clock()
        self.lock = threading.Lock()

    def take(self):
        with self.lock:
            now = self.clock()
            self.tokens = min(self.burst, self.tokens + (now - self.last) * self.rate)
            self.last = now
            if self.tokens < 1:
                return False
            self.tokens -= 1
            return True


class CommonsClient:
    def __init__(self, config, cache):
        # Accept a Flask config (dict) or a plain Config class.
        self.cfg = SimpleNamespace(**config) if isinstance(config, dict) else config
        config = self.cfg
        self.cache = cache
        self.session = requests.Session()
        self.session.headers.update({"User-Agent": config.USER_AGENT, "Accept-Encoding": "gzip"})
        self._sem = threading.Semaphore(config.UPSTREAM_CONCURRENCY)
        self.budget = CallBudget(config.UPSTREAM_RATE, config.UPSTREAM_BURST)
        self._local = threading.local()
        self._failures = 0
        self._open_until = 0.0
        self._lang_by_qid = {l["qid"]: l for l in config.LANGUAGES}
        self._lang_by_code = {l["code"]: l for l in config.LANGUAGES}

    # ---- transport --------------------------------------------------------
    def start_request(self):
        """Call at the start of each incoming request: bounds the time it may spend upstream."""
        self._local.deadline = time.monotonic() + self.cfg.REQUEST_DEADLINE

    def _time_left(self):
        deadline = getattr(self._local, "deadline", None)
        return self.cfg.UPSTREAM_TIMEOUT if deadline is None else deadline - time.monotonic()

    def _request(self, base, params, retries=2):
        params = dict(params)
        params.setdefault("format", "json")
        params.setdefault("formatversion", "2")
        delay = 1.0
        last = None
        for attempt in range(retries + 1):
            if time.monotonic() < self._open_until:
                raise UpstreamError("Wikimedia API paused after repeated failures")
            left = self._time_left()
            if left <= 0:
                raise UpstreamError("Request took too long")
            if not self.budget.take():
                raise UpstreamBusy()
            try:
                if not self._sem.acquire(timeout=left):
                    raise UpstreamError("Request took too long")
                try:
                    r = self.session.get(base, params=params, timeout=min(self.cfg.UPSTREAM_TIMEOUT, left))
                finally:
                    self._sem.release()
                if r.status_code == 429 or r.status_code >= 500:
                    wait = r.headers.get("Retry-After")
                    delay = float(wait) if wait and wait.isdigit() else delay
                    last = "HTTP %d" % r.status_code
                else:
                    r.raise_for_status()
                    data = r.json()
                    self._failures = 0
                    if "error" in data:
                        log.warning("API error code: %s", data["error"].get("code"))
                        raise UpstreamError("Wikimedia API error")
                    return data
            except (requests.RequestException, ValueError) as exc:
                last = type(exc).__name__      # never the message: it holds the visitor's search terms
            self._failures += 1
            if self._failures >= self.cfg.BREAKER_THRESHOLD:
                self._open_until = time.monotonic() + self.cfg.BREAKER_SECONDS
                break
            # Waiting longer than this is not worth holding a thread for.
            if attempt < retries and delay <= 2 and delay < self._time_left():
                time.sleep(delay)
                delay *= 2
            else:
                break
        log.warning("Wikimedia API unavailable: %s", last)
        raise UpstreamError("Wikimedia API unavailable")

    def commons(self, **params):
        return self._request(self.cfg.COMMONS_API, params)

    def wikidata(self, **params):
        return self._request(self.cfg.WIKIDATA_API, params)

    # ---- search -------------------------------------------------------------
    def build_search_query(self, p, extra_terms=()):
        parts = ["filetype:video"]
        qid = self.resolve_language_qid(p)
        if qid and not p.get("_lang_fallback"):
            parts.append("haswbstatement:P407=%s" % qid)
        if p.get("_lang_fallback"):
            parts.append('deepcategory:"%s"' % p["_lang_fallback"])
        parts.extend(extra_terms)
        cats = p.get("_categories")
        if cats:
            joined = "|".join(re.sub(r'["\\]', "", c) for c in cats)
            parts.append('incategory:"%s"' % joined)
        q = re.sub(r"[\x00-\x1f]", " ", p.get("q", "")).strip()
        q = re.sub(r"(?i)\b(insource|intitle):\s*/", r"\1 ", q)
        if q:
            parts.append(q)
        return " ".join(parts)

    def resolve_language_qid(self, p):
        qid = p.get("lang_qid") or ""
        if QID_RE.match(qid):
            return qid
        code = p.get("lang_code")
        if code and code in self._lang_by_code:
            return self._lang_by_code[code]["qid"]
        return ""

    def _search_page(self, query, offset, limit, sort):
        srsort = {"newest": "create_timestamp_desc", "random": "random"}.get(sort, "relevance")
        data = self.commons(
            action="query", list="search", srsearch=query, srnamespace=6,
            srlimit=limit, sroffset=offset, srsort=srsort,
            srprop="size|wordcount|timestamp|snippet", srinfo="totalhits",
        )
        res = data.get("query", {}).get("search", [])
        total = data.get("query", {}).get("searchinfo", {}).get("totalhits")
        more = "continue" in data
        return [r["title"] for r in res], total, more

    # ---- video info ---------------------------------------------------------
    def video_info(self, titles):
        """Return {title: normalised dict} for up to 50 titles per call; cached."""
        out, missing = {}, []
        for t in titles:
            hit = self.cache.get("vi:" + t)
            if hit:
                out[t] = hit
            else:
                missing.append(t)
        for i in range(0, len(missing), 50):
            chunk = missing[i:i + 50]
            data = self.commons(
                action="query", titles="|".join(chunk), prop="videoinfo",
                viprop="url|size|mime|mediatype|timestamp|extmetadata|derivatives", viurlwidth=330,
            )
            for page in data.get("query", {}).get("pages", []):
                vi = (page.get("videoinfo") or [None])[0]
                if not vi:
                    continue
                item = self._normalise(page, vi)
                self.cache.set("vi:" + item["title"], item, self.cfg.TTL_SEARCH)
                out[item["title"]] = item
        return out

    def _normalise(self, page, vi):
        meta = vi.get("extmetadata") or {}

        def mv(key):
            return (meta.get(key) or {}).get("value", "")

        width, height = vi.get("width") or 0, vi.get("height") or 0
        tier, eff = resolution_tier(width, height)
        lic_name = strip_html(mv("LicenseShortName")) or strip_html(mv("UsageTerms"))
        title = page["title"]
        name = title.split(":", 1)[1]
        thumb = safe_url(vi.get("thumburl"), MEDIA_HOSTS)
        duration = float(vi.get("duration") or 0)
        return {
            "title": title,
            "name": name,
            "pageid": page.get("pageid"),
            "page_url": safe_url(vi.get("descriptionurl"), PAGE_HOSTS) or "%s/wiki/%s" % (self.cfg.COMMONS_BASE, quote(title.replace(" ", "_"))),
            "duration": round(duration, 2),
            "duration_bucket": duration_bucket(duration),
            "width": width, "height": height,
            "res_tier": tier, "res_label": ("%dp" % eff) if eff else "",
            "size": vi.get("size") or 0,
            "mime": vi.get("mime", ""),
            "mediatype": vi.get("mediatype", ""),
            "uploaded": vi.get("timestamp", ""),
            "license": {"name": lic_name, "key": classify_license(lic_name),
                        "url": safe_url(mv("LicenseUrl"))},
            "author": strip_html(mv("Artist")),
            "credit": strip_html(mv("Credit")),
            "description": strip_html(mv("ImageDescription"))[:600],
            "categories": [c for c in mv("Categories").split("|") if c][:12],
            "thumb": thumb,
            "thumb_srcset": thumb_srcset(thumb),
            "thumb_large": (re.sub(r"/\d+px-", "/960px-", thumb, count=1) if thumb else ""),
            "url": safe_url(vi.get("url"), MEDIA_HOSTS),
            "derivatives": [d for d in vi.get("derivatives") or [] if safe_url(d.get("src"), MEDIA_HOSTS)],
            "languages": [], "depicts": [],
        }

    # ---- SDC + Wikidata -------------------------------------------------------
    def enrich(self, items, ui_lang="en"):
        """Attach languages (P407 + label + P424) and depicts (P180) to items."""
        if not items:
            return
        ui_lang = ui_lang if LANG_RE.match(ui_lang or "") else "en"
        sdc = {}
        need = []
        for it in items:
            mid = "M%s" % it["pageid"]
            hit = self.cache.get("sdc:" + mid)
            if hit is not None:
                sdc[mid] = hit
            else:
                need.append(mid)
        for i in range(0, len(need), 50):
            chunk = need[i:i + 50]
            try:
                data = self.commons(action="wbgetentities", ids="|".join(chunk), props="claims", formatversion="1")
            except UpstreamError:
                continue
            for mid, ent in (data.get("entities") or {}).items():
                claims = ent.get("claims") or ent.get("statements") or {}
                if isinstance(claims, list):
                    claims = {}
                rec = {
                    "lang": self._qids(claims.get("P407")),
                    "depicts": self._qids(claims.get("P180")),
                }
                sdc[mid] = rec
                self.cache.set("sdc:" + mid, rec, self.cfg.TTL_ENTITY)
        all_q = set()
        for rec in sdc.values():
            all_q.update(rec["lang"], rec["depicts"])
        lang_q = {q for rec in sdc.values() for q in rec["lang"]}
        labels = self._labels(all_q, ui_lang)
        codes = self._lang_codes(lang_q)
        for it in items:
            rec = sdc.get("M%s" % it["pageid"]) or {"lang": [], "depicts": []}
            it["languages"] = [{"qid": q, "label": labels.get(q, q), "code": codes.get(q, "")}
                               for q in rec["lang"]]
            it["depicts"] = [{"qid": q, "label": labels.get(q, q)} for q in rec["depicts"]]

    @staticmethod
    def _qids(statements):
        res = []
        for st in statements or []:
            try:
                v = st["mainsnak"]["datavalue"]["value"]["id"]
            except (KeyError, TypeError):
                continue
            if v not in res:
                res.append(v)
        return res

    def _labels(self, qids, ui_lang):
        out, need = {}, []
        for q in qids:
            hit = self.cache.get("lbl:%s:%s" % (ui_lang, q))
            if hit is not None:
                out[q] = hit
            else:
                need.append(q)
        langs = "|".join(dict.fromkeys([ui_lang, "en"]))
        for i in range(0, len(need), 50):
            chunk = need[i:i + 50]
            try:
                data = self.wikidata(action="wbgetentities", ids="|".join(chunk),
                                     props="labels", languages=langs, formatversion="1")
            except UpstreamError:
                continue
            for q, ent in (data.get("entities") or {}).items():
                lbls = ent.get("labels") or {}
                label = (lbls.get(ui_lang) or lbls.get("en") or {}).get("value", q)
                out[q] = label
                self.cache.set("lbl:%s:%s" % (ui_lang, q), label, self.cfg.TTL_ENTITY)
        return out

    def _lang_codes(self, qids):
        out, need = {}, []
        for q in qids:
            if q in self._lang_by_qid:
                out[q] = self._lang_by_qid[q]["code"]
                continue
            hit = self.cache.get("p424:" + q)
            if hit is not None:
                out[q] = hit
            else:
                need.append(q)
        for i in range(0, len(need), 50):
            chunk = need[i:i + 50]
            try:
                data = self.wikidata(action="wbgetentities", ids="|".join(chunk),
                                     props="claims", formatversion="1")
            except UpstreamError:
                continue
            for q, ent in (data.get("entities") or {}).items():
                code = ""
                for st in (ent.get("claims") or {}).get("P424", []):
                    try:
                        code = st["mainsnak"]["datavalue"]["value"]
                        break
                    except (KeyError, TypeError):
                        pass
                out[q] = code
                self.cache.set("p424:" + q, code, self.cfg.TTL_ENTITY)
        return out

    # ---- usage ------------------------------------------------------------------
    def usage_counts(self, titles):
        out, need = {}, []
        for t in titles:
            hit = self.cache.get("gu:" + t)
            if hit is not None:
                out[t] = hit
            else:
                need.append(t)
        for i in range(0, len(need), 50):
            chunk = need[i:i + 50]
            counts = {t: set() for t in chunk}
            cont, failed = {}, False
            for _ in range(4):
                try:
                    data = self.commons(action="query", titles="|".join(chunk), prop="globalusage",
                                        gulimit=500, guprop="url", **cont)
                except UpstreamError:
                    failed = True
                    break
                for pg in data.get("query", {}).get("pages", []):
                    for u in pg.get("globalusage") or []:
                        counts.setdefault(pg["title"], set()).add((u.get("wiki"), u.get("title")))
                if "continue" in data:
                    cont = data["continue"]
                else:
                    break
            for t, s in counts.items():
                out[t] = len(s)
                if not failed:
                    self.cache.set("gu:" + t, len(s), self.cfg.TTL_CATEGORY)
        return out

    def usage_detail(self, title, limit=12):
        data = self.commons(action="query", titles=title, prop="globalusage", gulimit=limit, guprop="url")
        pages = data.get("query", {}).get("pages", [])
        use = (pages[0].get("globalusage") if pages else None) or []
        return [{"wiki": u.get("wiki"), "title": u.get("title"), "url": safe_url(u.get("url"))} for u in use]

    # ---- TimedText ---------------------------------------------------------------
    def caption_langs(self, filename):
        name = normalize_filename(filename)
        key = "cap:" + hashlib.sha1(name.encode()).hexdigest()
        hit = self.cache.get(key)
        if hit is not None:
            return hit
        prefix = name + "."
        data = self.commons(action="query", list="allpages", apnamespace=102,
                            apprefix=prefix, aplimit=100)
        langs = []
        for pg in data.get("query", {}).get("allpages", []):
            t = pg["title"].split(":", 1)[1]
            if t.startswith(prefix) and t.endswith(".srt"):
                lang = t[len(prefix):-4]
                if LANG_RE.match(lang):
                    langs.append(lang)
        self.cache.set(key, langs, self.cfg.TTL_SUBTITLES)
        return langs

    def subtitles_vtt(self, filename, lang):
        name = normalize_filename(filename)
        if not name or not LANG_RE.match(lang or ""):
            return None
        key = "subtitles:%s:%s" % (hashlib.sha1(name.encode()).hexdigest(), lang)
        hit = self.cache.get(key)
        if hit is not None:
            return hit or None
        data = self.commons(action="query", titles="TimedText:%s.%s.srt" % (name, lang),
                            prop="revisions", rvprop="content", rvslots="main")
        pages = data.get("query", {}).get("pages", [])
        if not pages or pages[0].get("missing"):
            self.cache.set(key, "", 3600)
            return None
        try:
            raw = pages[0]["revisions"][0]["slots"]["main"]["content"]
        except (KeyError, IndexError):
            return None
        vtt = srt_to_vtt(raw)
        self.cache.set(key, vtt, self.cfg.TTL_SUBTITLES)
        return vtt

    @staticmethod
    def caption_edit_url(base, filename, lang):
        name = normalize_filename(filename)
        return "%s/w/index.php?title=%s&action=edit" % (
            base, quote("TimedText:%s.%s.srt" % (name, lang), safe=":")
        )

    # ---- categories ----------------------------------------------------------------
    def subcategories(self, category):
        key = "sub:" + category
        hit = self.cache.get(key)
        if hit is not None:
            return hit
        names, cont = [], {}
        for _ in range(4):
            data = self.commons(action="query", list="categorymembers",
                                cmtitle="Category:" + category, cmtype="subcat", cmlimit=500, **cont)
            names += [m["title"].split(":", 1)[1] for m in data.get("query", {}).get("categorymembers", [])]
            if "continue" in data:
                cont = {"cmcontinue": data["continue"]["cmcontinue"]}
            else:
                break
        self.cache.set(key, names, self.cfg.TTL_CATEGORY if names else 600)
        return names

    def subcategory_details(self, category):
        """Subcategories with their file and subcategory counts, biggest first."""
        key = "subd:" + category
        hit = self.cache.get(key)
        if hit is not None:
            return hit
        rows, cont = {}, {}
        for _ in range(4):
            data = self.commons(action="query", generator="categorymembers",
                                gcmtitle="Category:" + category, gcmtype="subcat", gcmlimit=500,
                                prop="categoryinfo", **cont)
            for page in data.get("query", {}).get("pages", []):
                name = page["title"].split(":", 1)[1]
                info = page.get("categoryinfo") or {}
                row = rows.setdefault(name, {"name": name, "files": 0, "subcats": 0})
                if info:
                    row.update(files=info.get("files", 0), subcats=info.get("subcats", 0))
            if "continue" not in data:
                break
            cont = dict(data["continue"])
        out = sorted(rows.values(), key=lambda r: (-r["files"], -r["subcats"], r["name"]))
        self.cache.set(key, out, self.cfg.TTL_CATEGORY if out else 600)
        return out

    def existing_categories(self, names):
        """The subset of names that Commons has a page or members for."""
        known, need = {}, []
        for n in names:
            hit = self.cache.get("catx:" + n)
            if hit is None:
                need.append(n)
            else:
                known[n] = hit
        if need:
            data = self.commons(action="query", titles="|".join("Category:" + n for n in need),
                                prop="categoryinfo")
            query = data.get("query", {})
            renamed = {x["to"]: x["from"] for x in query.get("normalized", [])}
            for page in query.get("pages", []):
                title = renamed.get(page["title"], page["title"])
                name = title.split(":", 1)[-1]
                found = not page.get("missing") or bool((page.get("categoryinfo") or {}).get("size"))
                known[name] = found
                self.cache.set("catx:" + name, found, self.cfg.TTL_CATEGORY if found else 600)
        return [n for n in names if known.get(n)]

    def parent_categories(self, category):
        key = "par:" + category
        hit = self.cache.get(key)
        if hit is not None:
            return hit
        data = self.commons(action="query", titles="Category:" + category, prop="categories",
                            cllimit=50, clshow="!hidden")
        pages = data.get("query", {}).get("pages", [])
        names = [c["title"].split(":", 1)[1] for c in (pages[0].get("categories") or [])] if pages else []
        self.cache.set(key, names, self.cfg.TTL_CATEGORY if names else 600)
        return names

    def crawl_categories(self, root, depth):
        """Breadth-first subcategory crawl, depth capped at MAX_CATEGORY_DEPTH."""
        depth = max(0, min(int(depth), self.cfg.MAX_CATEGORY_DEPTH))
        cap = self.cfg.MAX_DEEP_CATEGORIES
        found, frontier = [root], [root]
        for _ in range(depth):
            if len(found) >= cap or not frontier:
                break
            nxt = []
            with ThreadPoolExecutor(max_workers=4) as pool:
                for subs in pool.map(self._inherit_deadline(self._safe_subs), frontier):
                    for s in subs:
                        if s not in found and len(found) < cap:
                            found.append(s)
                            nxt.append(s)
            frontier = nxt
        return found

    def _inherit_deadline(self, func):
        deadline = getattr(self._local, "deadline", None)

        def run(arg):
            self._local.deadline = deadline
            return func(arg)
        return run

    def _safe_subs(self, c):
        try:
            return self.subcategories(c)
        except UpstreamError:
            return []

    # ---- orchestration ---------------------------------------------------------------
    def get_videos(self, p):
        """Search + enrich + filter with pagination auto-backfilling."""
        key = "search:" + hashlib.sha1(json.dumps(p, sort_keys=True).encode()).hexdigest()
        random_sort = p.get("sort") == "random"
        hit = None if random_sort else self.cache.get(key)
        if hit is not None:
            return hit

        p = dict(p)
        notes = []
        page_size = p.get("limit") or self.cfg.PAGE_SIZE
        if p.get("category"):
            if p.get("deep"):
                cats = self.crawl_categories(p["category"], p.get("depth", self.cfg.MAX_CATEGORY_DEPTH))
                p["_categories"] = cats
                if len(cats) >= self.cfg.MAX_DEEP_CATEGORIES:
                    notes.append("deep_capped")
            else:
                p["_categories"] = [p["category"]]

        qid = self.resolve_language_qid(p)
        lang_code_only = bool(p.get("lang_code")) and not qid
        has_filters = bool(
            p.get("duration") or p.get("res") or p.get("license") or p.get("captions") or lang_code_only
        )
        offset = int(p.get("offset") or 0)
        sort = p.get("sort", "relevance")
        ui_lang = p.get("ui_lang", "en")

        collected, total, more, fetches = [], None, True, 0
        max_fetches = self.cfg.BACKFILL_MAX_FETCHES if has_filters and not p.get("captions") else 1
        while len(collected) < page_size and more and fetches < max_fetches:
            query = self.build_search_query(p)
            titles, tot, more = self._search_page(query, offset, page_size, sort)
            if tot is not None and total is None:
                total = tot
            if not titles and fetches == 0 and qid and not p.get("_lang_fallback"):
                label = (self._lang_by_qid.get(qid) or {}).get("label")
                if label:       # SDC has no hits: fall back to Videos_in_<Language>
                    p["_lang_fallback"] = "Videos in " + label
                    notes.append("lang_category_fallback")
                    total, more = None, True       # the empty answer must not end the loop
                    continue
            fetches += 1
            offset += len(titles)
            if not titles:
                more = False
                break
            infos = self.video_info(titles)
            batch = [infos[t] for t in titles if t in infos]
            self.enrich(batch, ui_lang)
            batch = self._filter(batch, p, lang_code_only)
            collected.extend(batch)

        items = [dict(i) for i in collected]
        if sort == "duration":
            items.sort(key=lambda i: -i["duration"])
        elif sort == "usage":
            counts = self.usage_counts([i["title"] for i in items])
            for i in items:
                i["usage"] = counts.get(i["title"], 0)
            items.sort(key=lambda i: -i["usage"])
        for i in items:
            i.pop("derivatives", None)

        result = {
            "items": items,
            "next_offset": offset if more else None,
            "total_hits": total,
            "notes": notes,
            "fetches": fetches,
        }
        if not random_sort:
            # Empty answers are cheap to ask for again and easy to create in bulk: keep them briefly.
            self.cache.set(key, result, self.cfg.TTL_SEARCH if result["items"] else 300)
        return result

    def _filter(self, items, p, lang_code_only):
        dur = set(p.get("duration") or [])
        res = set(p.get("res") or [])
        lic = set(p.get("license") or [])
        out = []
        for it in items:
            if dur and it["duration_bucket"] not in dur:
                continue
            if res and it["res_tier"] not in res:
                continue
            if lic and it["license"]["key"] not in lic:
                continue
            if lang_code_only and p["lang_code"] not in {l["code"] for l in it["languages"]}:
                continue
            out.append(it)
        if p.get("captions") and out:
            want = p.get("caption_lang") or ""
            with ThreadPoolExecutor(max_workers=self.cfg.UPSTREAM_CONCURRENCY) as pool:
                langs = list(pool.map(self._inherit_deadline(lambda i: self._safe_caps(i["name"])), out))
            kept = []
            for it, ls in zip(out, langs):
                if ls is None:
                    continue
                it["captions"] = ls
                has = (want in ls) if want else bool(ls)
                if (p["captions"] == "has") == has:
                    kept.append(it)
            out = kept
        return out

    def _safe_caps(self, name):
        try:
            return self.caption_langs(name)
        except UpstreamError:
            return None

    def video_detail(self, filename, ui_lang="en"):
        title = "File:" + normalize_filename(filename)
        infos = self.video_info([title])
        info = infos.get(title)
        if not info or not is_video(info):
            return None
        info = dict(info)
        self.enrich([info], ui_lang)
        info["sources"] = build_sources(info)
        info["playable"] = any(not s.get("legacy") for s in info["sources"])
        try:
            caps = self.caption_langs(info["name"])
        except UpstreamError:
            caps = []
        info["captions"] = [
            {"lang": l, "vtt": "/api/subtitles/%s/%s.vtt" % (quote(info["name"], safe=""), l),
             "edit_url": self.caption_edit_url(self.cfg.COMMONS_BASE, info["name"], l)}
            for l in caps
        ]
        info["caption_edit_base"] = "%s/w/index.php?title=%s&action=edit" % (
            self.cfg.COMMONS_BASE, quote("TimedText:%s." % info["name"], safe=":"))
        try:
            info["usage_sample"] = self.usage_detail(title)
        except UpstreamError:
            info["usage_sample"] = []
        info.pop("derivatives", None)
        return info

    def shelf(self, shelf_id, ui_lang="en"):
        conf = next((s for s in self.cfg.SHELVES if s["id"] == shelf_id), None)
        if not conf:
            return None
        for q in conf["queries"]:
            p = {"q": q, "sort": conf.get("sort", "relevance"), "limit": 14, "ui_lang": ui_lang}
            res = self.get_videos(p)
            if res["items"]:
                return {"id": shelf_id, "items": res["items"], "query": q}
        return {"id": shelf_id, "items": [], "query": ""}
