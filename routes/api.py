"""REST endpoints consumed by the frontend (AJAX)."""
import re

from flask import Blueprint, Response, current_app, jsonify, request

from services.audio import KINDS, LENGTHS, AudioSearch
from services.commons_api import (LANG_RE, QID_RE, UpstreamBusy, UpstreamError, normalize_filename,
                                  valid_title)
from services.documents import FORMATS, PAGE_BUCKETS, DocumentSearch
from services.images import FORMATS as IMAGE_FORMATS
from services.images import ORIENTATIONS, QUALITIES, SIZES, ImageSearch
from services.type_counts import type_counts

bp = Blueprint("api", __name__, url_prefix="/api")

SORTS = {"relevance", "newest", "duration", "usage", "random"}
DURATIONS = {"short", "medium", "long", "feature"}
RES = {"sd", "hd", "fhd", "4k"}
LICENSES = {"cc0", "cc-by", "cc-by-sa"}
DOCUMENT_SORTS = {"relevance", "newest", "pages", "usage", "random"}
AUDIO_SORTS = {"relevance", "newest", "duration", "usage", "random"}
IMAGE_SORTS = {"relevance", "newest", "largest", "usage", "random"}


def _csv(name, allowed):
    raw = request.args.get(name, "")
    return [v for v in (s.strip().lower() for s in raw.split(",")) if v in allowed]


def parse_params():
    a = request.args
    ui = a.get("ui_lang", "en")
    qid = a.get("lang_qid", "").strip().upper()
    code = a.get("lang_code", "").strip().lower()
    try:
        offset = max(0, min(int(a.get("offset", 0)), 9000))
    except ValueError:
        offset = 0
    try:
        depth = max(1, min(int(a.get("depth", 3)), current_app.config["MAX_CATEGORY_DEPTH"]))
    except ValueError:
        depth = 3
    cap_lang = a.get("caption_lang", "").strip()
    cat = re.sub(r"^Category:", "", a.get("category", "").strip(), flags=re.I).replace("_", " ")
    p = {
        "q": a.get("q", "")[:200],
        "category": cat[:200] if valid_title(cat) else "",
        "deep": a.get("deep") in ("1", "true", "on"),
        "depth": depth,
        "duration": _csv("duration", DURATIONS),
        "res": _csv("res", RES),
        "license": _csv("license", LICENSES),
        "captions": a.get("captions") if a.get("captions") in ("has", "needs") else "",
        "caption_lang": cap_lang if LANG_RE.match(cap_lang) else "",
        "lang_qid": qid if QID_RE.match(qid) else "",
        "lang_code": code if LANG_RE.match(code) else "",
        "ui_lang": ui if LANG_RE.match(ui) else "en",
        "sort": a.get("sort") if a.get("sort") in SORTS else "relevance",
        "offset": offset,
    }
    return p


def _client():
    return current_app.extensions["cve_client"]


def _json(payload, status=200, max_age=300):
    resp = jsonify(payload)
    resp.status_code = status
    if status == 200 and max_age:
        resp.headers["Cache-Control"] = "public, max-age=%d" % max_age
    return resp


@bp.errorhandler(UpstreamError)
def upstream_error(err):
    return _json({"error": "upstream"}, 502, 0)


@bp.errorhandler(UpstreamBusy)
def upstream_busy(err):
    resp = _json({"error": "busy"}, 503, 0)
    resp.headers["Retry-After"] = "10"
    return resp


@bp.get("/videos")
def videos():
    return _json(_client().get_videos(parse_params()))


@bp.get("/search")  # alias used by the KPI wording in the PRD
def search():
    return videos()


@bp.get("/video/<path:filename>")
def video(filename):
    if not valid_title(normalize_filename(filename)):
        return _json({"error": "bad_title"}, 400, 0)
    ui = request.args.get("ui_lang", "en")
    detail = _client().video_detail(filename, ui if LANG_RE.match(ui) else "en")
    if not detail:
        return _json({"error": "not_found"}, 404, 0)
    return _json(detail, max_age=600)


def _media_params(sorts):
    """What document, audio and image search have in common."""
    p = parse_params()
    sort = request.args.get("sort")
    return {
        "q": p["q"], "category": p["category"], "license": p["license"],
        "lang_qid": p["lang_qid"], "ui_lang": p["ui_lang"], "offset": p["offset"],
        "fallback": request.args.get("fallback") == "1",
        "sort": sort if sort in sorts else "relevance",
    }


def parse_document_params():
    return dict(_media_params(DOCUMENT_SORTS),
                format=_csv("format", FORMATS), pages=_csv("pages", PAGE_BUCKETS))


def parse_audio_params():
    kind = request.args.get("kind", "")
    return dict(_media_params(AUDIO_SORTS), kind=kind if kind in KINDS else "",
                length=_csv("length", LENGTHS))


def parse_image_params():
    p = _media_params(IMAGE_SORTS)
    del p["lang_qid"], p["fallback"]          # pictures have no language filter
    quality, size = request.args.get("quality", ""), request.args.get("size", "")
    return dict(p, format=_csv("format", IMAGE_FORMATS),
                quality=quality if quality in QUALITIES else "",
                size=size if size in SIZES else "",
                orientation=_csv("orientation", ORIENTATIONS))


def _media_detail(search, filename):
    if not valid_title(normalize_filename(filename)):
        return _json({"error": "bad_title"}, 400, 0)
    ui = request.args.get("ui_lang", "en")
    detail = search.detail(filename, ui if LANG_RE.match(ui) else "en")
    if not detail:
        return _json({"error": "not_found"}, 404, 0)
    return _json(detail, max_age=600)


@bp.get("/documents")
def documents():
    return _json(DocumentSearch(_client()).search(parse_document_params()))


@bp.get("/document/<path:filename>")
def document(filename):
    return _media_detail(DocumentSearch(_client()), filename)


@bp.get("/audio")
def audio():
    return _json(AudioSearch(_client()).search(parse_audio_params()))


@bp.get("/audio/<path:filename>")
def audio_file(filename):
    return _media_detail(AudioSearch(_client()), filename)


@bp.get("/images")
def images():
    return _json(ImageSearch(_client()).search(parse_image_params()))


@bp.get("/image/<path:filename>")
def image(filename):
    return _media_detail(ImageSearch(_client()), filename)


@bp.get("/counts")
def counts():
    q = request.args.get("q", "")[:200].strip()
    return _json({"counts": type_counts(_client(), q) if q else {}})


@bp.get("/shelves/<shelf_id>")
def shelf(shelf_id):
    ui = request.args.get("ui_lang", "en")
    data = _client().shelf(shelf_id, ui if LANG_RE.match(ui) else "en")
    if data is None:
        return _json({"error": "not_found"}, 404, 0)
    return _json(data, max_age=0 if shelf_id == "explore" else 300)


@bp.get("/category")
def category():
    title = re.sub(r"^Category:", "", request.args.get("title", "").strip(), flags=re.I).replace("_", " ")
    if not valid_title(title):
        return _json({"error": "bad_title"}, 400, 0)
    c = _client()
    trail = [t for t in request.args.get("trail", "").split("|")[-8:] if valid_title(t)]
    found = c.existing_categories([title] + trail)
    if title not in found:
        return _json({"title": title, "exists": False, "trail": [], "subcategories": [], "parents": []}, max_age=300)
    return _json({
        "title": title,
        "exists": True,
        "trail": [t for t in trail if t in found],
        "subcategories": c.subcategory_details(title),
        "parents": c.parent_categories(title),
        "url": "%s/wiki/Category:%s" % (current_app.config["COMMONS_BASE"], title.replace(" ", "_")),
    })


@bp.get("/languages")
def languages():
    return _json({"languages": current_app.config["LANGUAGES"]}, max_age=3600)


@bp.get("/captions/<path:filename>")
def captions(filename):
    if not valid_title(normalize_filename(filename)):
        return _json({"error": "bad_title"}, 400, 0)
    return _json({"langs": _client().caption_langs(normalize_filename(filename))}, max_age=600)


@bp.get("/subtitles/<path:filename>/<lang>.vtt")
def subtitles(filename, lang):
    ok = valid_title(normalize_filename(filename)) and LANG_RE.match(lang)
    vtt = _client().subtitles_vtt(filename, lang) if ok else None
    if vtt is None:
        return Response("WEBVTT\n\n", status=404, mimetype="text/vtt")
    resp = Response(vtt, mimetype="text/vtt")
    resp.headers["Content-Type"] = "text/vtt; charset=utf-8"
    resp.headers["Cache-Control"] = "public, max-age=3600"
    return resp


@bp.get("/health")
def health():
    cache = current_app.extensions["cve_cache"]
    payload = {"status": "ok"}
    if current_app.config["ENV"] != "production":    # do not describe the setup to strangers
        cache.get("health-probe")  # touches redis so .backend is accurate
        payload["cache"] = cache.backend
    return _json(payload, max_age=0)
