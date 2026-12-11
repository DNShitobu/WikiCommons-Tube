"""HTML routes. The UI is a single-page app; every view shares index.html."""
from flask import Blueprint, current_app, render_template, request

bp = Blueprint("views", __name__)


def _pick_ui_lang():
    codes = [l["code"] for l in current_app.config["UI_LANGUAGES"]]
    wanted = request.args.get("ui")
    if wanted in codes:
        return wanted
    return request.accept_languages.best_match(codes, default="en")


@bp.get("/")
@bp.get("/search")
@bp.get("/documents")
@bp.get("/audio")
@bp.get("/pronunciation")
@bp.get("/images")
@bp.get("/category")
@bp.get("/about")
@bp.get("/reuse")
def index():
    cfg = current_app.config
    lang = _pick_ui_lang()
    ui = next(l for l in cfg["UI_LANGUAGES"] if l["code"] == lang)
    boot = {
        "uiLang": lang,
        "uiLanguages": cfg["UI_LANGUAGES"],
        "languages": cfg["LANGUAGES"],
        "shelves": [s["id"] for s in cfg["SHELVES"]],
        "hubs": cfg["HUBS"],
        "pageSize": cfg["PAGE_SIZE"],
        "maxDepth": cfg["MAX_CATEGORY_DEPTH"],
        "commonsBase": cfg["COMMONS_BASE"],
    }
    return render_template("index.html", lang=lang, dir=ui["dir"], boot=boot)


SECURITY_TXT = """Contact: https://github.com/DNShitobu/WikiCommons-Tube/issues
Expires: 2027-12-01T00:00:00Z
Preferred-Languages: en
Policy: https://github.com/DNShitobu/WikiCommons-Tube/blob/main/CONTRIBUTING.md#report-a-problem
"""


@bp.get("/.well-known/security.txt")
def security_txt():
    return SECURITY_TXT, 200, {"Content-Type": "text/plain; charset=utf-8"}


@bp.get("/healthz")
def healthz():
    return "ok"
