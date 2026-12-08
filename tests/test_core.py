import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest

from app import create_app
from config import Config
from services.cache import HybridCache
from services.commons_api import (
    CommonsClient, build_sources, classify_license, duration_bucket,
    resolution_tier, srt_to_vtt, strip_html, thumb_srcset,
)


def test_srt_basic():
    srt = "1\n00:00:01,000 --> 00:00:02,500\nHello <i>world</i>\n\n2\n00:00:03,000 --> 00:00:04,000\nBye\n"
    out = srt_to_vtt(srt)
    assert out.startswith("WEBVTT\n\n")
    assert "00:00:01.000 --> 00:00:02.500" in out
    assert "Hello <i>world</i>" in out


def test_srt_malformed_is_skipped_not_fatal():
    srt = ("1\n00:00:01,000 --> 00:00:02,000\nok\n\n"
           "2\nnot a timestamp\nbroken\n\n"
           "3\n0:1:2,5 --> 0:1:3,5\nshort form &amp; <b>unclosed\n\n"
           "4\n00:00:09,000 --> 00:00:10,000\n\n")
    out = srt_to_vtt(srt)
    assert "broken" not in out
    assert "00:01:02.500 --> 00:01:03.500" in out
    assert "short form &amp; <b>unclosed</b>" in out
    assert out.count("-->") == 2


def test_srt_cleans_wikitext_and_arrow_in_text():
    out = srt_to_vtt("1\n00:00:01,000 --> 00:00:02,000\n{{tmpl}}[[Foo|bar]] a --> b <script>x</script>\n")
    assert "{{" not in out and "[[" not in out and "<script" not in out
    assert "a -&gt; b" in out


def test_srt_empty_and_bom():
    assert srt_to_vtt("") == "WEBVTT\n\n"
    assert "00:00:01.000" in srt_to_vtt("\ufeff1\r\n00:00:01,000 --> 00:00:02,000\r\nhi\r\n")


def test_buckets_and_tiers():
    assert duration_bucket(30) == "short" and duration_bucket(60) == "medium"
    assert duration_bucket(300) == "long" and duration_bucket(1200) == "feature"
    assert resolution_tier(640, 360)[0] == "sd"
    assert resolution_tier(1280, 720)[0] == "hd"
    assert resolution_tier(1920, 1080)[0] == "fhd"
    assert resolution_tier(3840, 2160)[0] == "4k"
    assert resolution_tier(1080, 1920)[0] == "fhd"      # portrait


def test_license_classes():
    assert classify_license("CC BY-SA 4.0") == "cc-by-sa"
    assert classify_license("CC BY 3.0") == "cc-by"
    assert classify_license("CC0") == "cc0"
    assert classify_license("Public domain") == "cc0"
    assert classify_license("GFDL") == "other"


def test_strip_html_is_text_only():
    assert strip_html('<a href="x" onclick="evil()">Jane</a> <script>alert(1)</script>') == "Jane alert(1)"


def test_thumb_srcset():
    s = thumb_srcset("https://thumb.wikimedia.org/wikipedia/commons/thumb/a/af/X.webm/330px-X.webm.jpg")
    assert "500px-" in s and "960px-" in s


def _d(key, h, mime="video/webm"):
    return {"src": "https://u/" + key, "type": mime + '; codecs="vp9, opus"', "transcodekey": key, "height": h, "width": h * 16 // 9, "bandwidth": 1}


def test_transcode_chain_order():
    info = {"url": "https://u/orig.webm", "mime": "video/webm", "derivatives": [
        _d("1080p.vp9.webm", 1080), _d("360p.webm", 360), _d("480p.vp9.webm", 480),
        _d("720p.vp9.webm", 720), _d("240p.vp9.webm", 240), _d("360p.mpeg4.mov", 360, "video/quicktime")]}
    keys = [s["key"] for s in build_sources(info)]
    assert keys[:4] == ["720p.vp9.webm", "480p.vp9.webm", "360p.webm", "1080p.vp9.webm"]
    assert keys[-1] == "original" and "360p.mpeg4.mov" not in keys and "240p.vp9.webm" in keys


def test_legacy_ogv_flagged():
    src = build_sources({"url": "https://u/x.ogv", "mime": "video/ogg", "derivatives": []})
    assert src[0]["legacy"] is True


def test_cache_fallback_to_memory():
    c = HybridCache("redis://127.0.0.1:1/0", "t_")
    c.set("k", {"a": 1}, 60)
    assert c.get("k") == {"a": 1} and c.backend == "memory"


# ---- pipeline with a stubbed network layer --------------------------------
class FakeClient(CommonsClient):
    def __init__(self):
        super().__init__(Config, HybridCache("", "f_"))
        self.calls = 0

    def _search_page(self, query, offset, limit, sort):
        self.calls += 1
        titles = ["File:V%d.webm" % i for i in range(offset, offset + limit)]
        return titles, 500, True

    def video_info(self, titles):
        out = {}
        for t in titles:
            i = int(t[6:-5])
            out[t] = {"title": t, "name": t[5:], "pageid": i + 1, "duration": 30 if i % 4 == 0 else 400,
                      "duration_bucket": "short" if i % 4 == 0 else "long", "res_tier": "hd",
                      "license": {"key": "cc0", "name": "CC0", "url": ""}, "languages": [], "depicts": [],
                      "derivatives": []}
        return out

    def enrich(self, items, ui_lang="en"):
        pass


def test_backfill_fetches_until_page_filled():
    c = FakeClient()
    res = c.get_videos({"q": "x", "duration": ["short"], "offset": 0})
    # 25% of videos match; backfill is capped at 3 upstream pages (PRD 4.6)
    assert c.calls == 3 and len(res["items"]) == 18 and res["next_offset"] == 72
    assert all(i["duration_bucket"] == "short" for i in res["items"])


def test_no_backfill_without_filters():
    c = FakeClient()
    c.get_videos({"q": "y"})
    assert c.calls == 1


def test_search_query_scoping():
    c = FakeClient()
    q = c.build_search_query({"q": "frogs", "lang_qid": "Q32238", "_categories": ["A", "B"]})
    assert q.startswith("filetype:video") and "haswbstatement:P407=Q32238" in q and 'incategory:"A|B"' in q


@pytest.fixture
def client():
    app = create_app(client=FakeClient())
    app.config["TESTING"] = True
    return app.test_client()


def test_routes(client):
    assert client.get("/").status_code == 200
    assert client.get("/healthz").data == b"ok"
    r = client.get("/api/videos?q=cats&duration=short,bogus&sort=weird&lang_qid=notqid")
    assert r.status_code == 200 and r.json["items"]
    assert "Content-Security-Policy" in r.headers
    assert client.get("/api/languages").json["languages"]


def test_ui_lang_rtl(client):
    assert 'dir="rtl"' in client.get("/?ui=ar").get_data(as_text=True)


# ---------------------------------------------------------------- security
def test_safe_url_rejects_script_and_foreign_hosts():
    from services.commons_api import MEDIA_HOSTS, safe_url

    for bad in ("javascript:alert(1)", "data:text/html,x", 'https://a.org/"onmouseover="x',
                "https://user@upload.wikimedia.org/x", ""):
        assert safe_url(bad) == ""
    assert safe_url("https://evil.example/a.webm", MEDIA_HOSTS) == ""
    assert safe_url("//creativecommons.org/licenses/by/4.0").startswith("https://")


def test_titles_with_api_separators_are_rejected():
    from services.commons_api import valid_title

    assert valid_title("Edison speech, 1920s.ogv")
    for bad in ("a.webm|File:b.webm", "a<script>", "a\x00b", "x" * 300, ""):
        assert not valid_title(bad)


def test_category_names_cannot_break_out_of_search_quotes():
    from config import Config
    from services.cache import HybridCache
    from services.commons_api import CommonsClient

    q = CommonsClient(Config, HybridCache()).build_search_query(
        {"q": "insource:/a+/", "_categories": ['Cats\\" OR x']})
    assert '\\' not in q and q.count('"') == 2 and "insource:/" not in q


def test_cache_rejects_tampered_redis_values():
    from services.cache import HybridCache

    cache = HybridCache("redis://localhost:1/0", secret="s3cret")
    packed = cache._pack("cve_k", {"a": 1}, 60)
    assert cache._unpack("cve_k", packed) == {"a": 1}
    assert cache._unpack("cve_other", packed) is None
    assert cache._unpack("cve_k", packed.replace(b'"a": 1', b'"a": 2')) is None
    assert cache._unpack("cve_k", cache._pack("cve_k", {"a": 1}, -1)) is None      # replayed after expiry
    assert HybridCache("redis://localhost:1/0")._redis_url is None


def test_security_headers_and_bad_requests():
    from app import create_app

    client = create_app().test_client()
    resp = client.get("/?q=%3C/script%3E")
    csp = resp.headers["Content-Security-Policy"]
    assert "script-src 'self'" in csp and "require-trusted-types-for" in csp
    assert resp.headers["X-Frame-Options"] == "DENY"
    assert client.get("/api/video/a.webm%7Cb.webm").status_code == 400
    assert client.get("/api/category?title=a%7Cb").status_code == 400
    assert client.get("/?q=" + "a" * 5000).status_code == 414


def test_hostile_subtitles_are_parsed_quickly():
    import time

    from services.commons_api import MAX_SUBTITLE_CHARS, srt_to_vtt

    cue = "1\n00:00:01,000 --> 00:00:02,000\n"
    for filler in ("[[", "<", "{{", "<pre", "<nowiki "):
        body = cue + (filler * MAX_SUBTITLE_CHARS)[: MAX_SUBTITLE_CHARS - 100]
        lines = cue + "\n".join([(filler * 1000)[:1000]] * 250)
        started = time.time()
        srt_to_vtt(body)
        srt_to_vtt(lines)
        assert time.time() - started < 3, filler
    assert srt_to_vtt("x" * (MAX_SUBTITLE_CHARS + 1)) == "WEBVTT\n\n"


def test_call_budget_refills_over_time():
    from services.commons_api import CallBudget

    now = [0.0]
    budget = CallBudget(rate=2, burst=3, clock=lambda: now[0])
    assert [budget.take() for _ in range(4)] == [True, True, True, False]
    now[0] = 1.0
    assert [budget.take() for _ in range(3)] == [True, True, False]


def test_failures_open_the_breaker_without_leaking_search_terms(caplog):
    import requests

    from config import Config
    from services.cache import HybridCache
    from services.commons_api import CommonsClient, UpstreamError

    client = CommonsClient(Config, HybridCache())
    calls = []

    def boom(url, params=None, timeout=None):
        calls.append(1)
        raise requests.ConnectionError("url: /w/api.php?srsearch=private+words")

    client.session.get = boom
    client.cfg = type("Fast", (Config,), {"REQUEST_DEADLINE": 0.5})
    for _ in range(8):
        client.start_request()
        try:
            client.commons(action="query")
        except UpstreamError:
            pass
    assert len(calls) == Config.BREAKER_THRESHOLD
    assert "private" not in caplog.text


def test_only_videos_are_accepted():
    from services.commons_api import is_video

    assert is_video({"mediatype": "VIDEO", "mime": "application/ogg"})
    assert not is_video({"mediatype": "BITMAP", "mime": "image/jpeg"})
    assert not is_video({"mediatype": "AUDIO", "mime": "application/ogg"})


def test_memory_cache_is_bounded_by_size():
    cache = HybridCache(max_bytes=8000)
    for i in range(100):
        cache.set("k%d" % i, "x" * 500, 60)
    cache.set("huge", "x" * 5000, 60)
    assert cache._mem.currsize <= 8000
    assert cache.get("huge") is None and cache.get("k99") == "x" * 500


def test_escaped_tags_do_not_come_back():
    assert strip_html("&lt;img src=x onerror=alert(1)&gt;hi") == "hi"
    assert strip_html("&lt;&lt;b&gt;img src=x&gt;ok") == "ok"
    assert strip_html("5 &lt; 6 and 7 &gt; 2") == "5 < 6 and 7 > 2"


def test_health_hides_setup_and_security_txt_exists():
    app = create_app()
    app.config["ENV"] = "production"
    client = app.test_client()
    assert client.get("/api/health").json == {"status": "ok"}
    r = client.get("/.well-known/security.txt")
    assert r.status_code == 200 and b"Contact:" in r.data and b"Expires:" in r.data
