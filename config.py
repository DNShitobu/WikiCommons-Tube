"""Configuration for Commons Hub.

Everything that may differ between local development and Toolforge is read
from environment variables (set on Toolforge with `toolforge envvars create`).
"""
import os


def _int(name, default):
    try:
        return int(os.environ.get(name, default))
    except ValueError:
        return default


class Config:
    ENV = os.environ.get("FLASK_ENV", "production")
    DEBUG = ENV == "development"

    # Wikimedia User-Agent policy: tool name/version, URL and contact info.
    USER_AGENT = os.environ.get(
        "USER_AGENT",
        "CommonsHub/5.0 (https://commons-hub.toolforge.org/; "
        "https://github.com/DNShitobu/WikiCommons-Tube) Python/3.13",
    )

    COMMONS_API = os.environ.get("COMMONS_API", "https://commons.wikimedia.org/w/api.php")
    WIKIDATA_API = os.environ.get("WIKIDATA_API", "https://www.wikidata.org/w/api.php")
    COMMONS_BASE = "https://commons.wikimedia.org"

    # Shared Toolforge Redis (tools-redis). Empty REDIS_URL => memory only,
    # except in production where the Toolforge host is tried first.
    REDIS_URL = os.environ.get("REDIS_URL", "")
    TOOLFORGE_REDIS_URL = os.environ.get("TOOL_REDIS_URI", "redis://redis.svc.tools.eqiad1.wikimedia.cloud:6379")
    REDIS_KEY_PREFIX = os.environ.get("REDIS_KEY_PREFIX", "cve_")

    # Toolforge Redis is shared by all tools, so cached values are signed with this
    # secret. Without it Redis is not used (memory cache only).
    CACHE_SECRET = os.environ.get("CACHE_SECRET", "")
    MAX_CONTENT_LENGTH = 16 * 1024
    # Memory cache limit per process, measured as stored JSON (real memory use is a few times higher).
    CACHE_MAX_BYTES = _int("CACHE_MAX_BYTES", 16 * 1024 * 1024)

    # Cache lifetimes (seconds)
    TTL_SEARCH = _int("TTL_SEARCH", 3600)          # 1 hour
    TTL_SUBTITLES = _int("TTL_SUBTITLES", 86400)   # 24 hours
    TTL_ENTITY = _int("TTL_ENTITY", 7 * 86400)     # Wikidata labels, SDC
    TTL_CATEGORY = _int("TTL_CATEGORY", 6 * 3600)
    TTL_SHELF = _int("TTL_SHELF", 900)

    PAGE_SIZE = _int("PAGE_SIZE", 24)
    BACKFILL_MAX_FETCHES = 3
    MAX_CATEGORY_DEPTH = 3
    MAX_DEEP_CATEGORIES = _int("MAX_DEEP_CATEGORIES", 20)
    UPSTREAM_CONCURRENCY = _int("UPSTREAM_CONCURRENCY", 4)
    UPSTREAM_TIMEOUT = _int("UPSTREAM_TIMEOUT", 10)
    # Calls to Wikimedia allowed per process: a burst, then a steady rate per second.
    UPSTREAM_BURST = _int("UPSTREAM_BURST", 200)
    UPSTREAM_RATE = _int("UPSTREAM_RATE", 10)
    REQUEST_DEADLINE = _int("REQUEST_DEADLINE", 25)   # seconds one visitor request may spend upstream
    BREAKER_THRESHOLD = _int("BREAKER_THRESHOLD", 6)  # consecutive failures before pausing
    BREAKER_SECONDS = _int("BREAKER_SECONDS", 20)

    # Shelf queries on the home page. Each shelf tries its queries in order
    # until one returns results (category names on Commons occasionally move).
    SHELVES = [
        {"id": "explore", "queries": [""], "sort": "random"},
        {"id": "featured", "queries": ['deepcategory:"Featured videos"']},
        {"id": "quality", "queries": ['deepcategory:"Quality videos"',
                                      'incategory:"Quality videos by PIERRE ANDRE LECLERCQ"']},
        {"id": "recent", "queries": [""], "sort": "newest"},
    ]

    HUBS = [
        {"id": "science", "category": "Videos of science"},
        {"id": "history", "category": "Videos of history"},
        {"id": "music", "category": "Videos of music"},
        {"id": "animations", "category": "Animations"},
        {"id": "languages", "category": "Videos by language"},
    ]

    # Language scope presets: Wikidata QID, Wikimedia language code (P424), and the ISO 639-3
    # code that Lingua Libre uses in its category names.
    LANGUAGES = [
        {"qid": "Q1860", "code": "en", "iso3": "eng", "label": "English"},
        {"qid": "Q150", "code": "fr", "iso3": "fra", "label": "French"},
        {"qid": "Q1321", "code": "es", "iso3": "spa", "label": "Spanish"},
        {"qid": "Q188", "code": "de", "iso3": "deu", "label": "German"},
        {"qid": "Q5146", "code": "pt", "iso3": "por", "label": "Portuguese"},
        {"qid": "Q13955", "code": "ar", "iso3": "ara", "label": "Arabic"},
        {"qid": "Q9168", "code": "fa", "iso3": "fas", "label": "Persian"},
        {"qid": "Q5287", "code": "ja", "iso3": "jpn", "label": "Japanese"},
        {"qid": "Q1571", "code": "mr", "iso3": "mar", "label": "Marathi"},
        {"qid": "Q9027", "code": "sv", "iso3": "swe", "label": "Swedish"},
        {"qid": "Q8752", "code": "eu", "iso3": "eus", "label": "Basque"},
        {"qid": "Q7838", "code": "sw", "iso3": "swa", "label": "Swahili"},
        {"qid": "Q56475", "code": "ha", "iso3": "hau", "label": "Hausa"},
        {"qid": "Q34311", "code": "yo", "iso3": "yor", "label": "Yoruba"},
        {"qid": "Q36850", "code": "tw", "iso3": "twi", "label": "Twi"},
        {"qid": "Q32238", "code": "dag", "iso3": "dag", "label": "Dagbani"},
    ]
    UI_LANGUAGES = [
        {"code": "en", "name": "English", "dir": "ltr"},
        {"code": "fr", "name": "Français", "dir": "ltr"},
        {"code": "es", "name": "Español", "dir": "ltr"},
        {"code": "ar", "name": "العربية", "dir": "rtl"},
    ]
