"""WSGI entry point: `gunicorn app:app` (or Toolforge's python webservice)."""
from flask import Flask, abort, request

from config import Config
from routes import api, views
from services.cache import HybridCache
from services.commons_api import CommonsClient

CSP = (
    "default-src 'self'; "
    "img-src 'self' https://upload.wikimedia.org https://thumb.wikimedia.org data:; "
    "media-src 'self' https://upload.wikimedia.org; "
    "style-src 'self'; script-src 'self'; connect-src 'self'; "
    "object-src 'none'; frame-src 'none'; worker-src 'none'; "
    "frame-ancestors 'none'; base-uri 'none'; form-action 'self'; "
    "require-trusted-types-for 'script'; trusted-types 'none'"
)


def create_app(config_object=Config, client=None):
    app = Flask(__name__)
    app.config.from_object(config_object)
    app.json.sort_keys = False

    redis_url = app.config["REDIS_URL"]
    if not redis_url and app.config["ENV"] == "production":
        redis_url = app.config["TOOLFORGE_REDIS_URL"]
    cache = HybridCache(redis_url, app.config["REDIS_KEY_PREFIX"], secret=app.config["CACHE_SECRET"],
                        max_bytes=app.config["CACHE_MAX_BYTES"])
    app.extensions["cve_cache"] = cache
    app.extensions["cve_client"] = client or CommonsClient(app.config, cache)

    app.register_blueprint(views.bp)
    app.register_blueprint(api.bp)

    @app.before_request
    def limit_request():
        if len(request.query_string) > 4000 or len(request.path) > 1000:
            abort(414)
        app.extensions["cve_client"].start_request()

    @app.after_request
    def security_headers(resp):
        resp.headers.setdefault("Content-Security-Policy", CSP)
        resp.headers.setdefault("X-Content-Type-Options", "nosniff")
        resp.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        resp.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        resp.headers.setdefault("X-Frame-Options", "DENY")
        resp.headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")
        resp.headers.setdefault("Cross-Origin-Resource-Policy", "same-origin")
        if app.config["ENV"] == "production":
            resp.headers.setdefault("Strict-Transport-Security", "max-age=31536000")
        return resp

    return app


app = create_app()

if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=app.config["DEBUG"])
