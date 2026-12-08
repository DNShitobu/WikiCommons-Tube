"""Audio discovery: pronunciations, spoken articles, music and everything else with sound."""
import re

from services.commons_api import MEDIA_HOSTS, safe_url
from services.media_search import MediaSearch

KINDS = {
    "pronunciation": "Lingua Libre pronunciation",
    "spoken": "Spoken Wikipedia",
    "music": "Audio files of music",
}
LENGTHS = {"clip": (0, 10), "short": (10, 60), "medium": (60, 300), "long": (300, float("inf"))}
# What a browser can usually play when handed the uploaded file itself. MIDI is not one of them.
_ORIGINAL_TYPES = {"audio/mpeg": "audio/mpeg", "audio/wav": "audio/wav", "application/ogg": "audio/ogg",
                   "audio/flac": "audio/flac", "audio/x-flac": "audio/flac", "audio/webm": "audio/webm"}
# Lingua Libre names its files "LL-Q32238 (dag)-Speaker-word.wav".
_LINGUA_LIBRE = re.compile(r"^LL-Q\d+ \([a-z-]+\)-([^-]+)-(.+)\.[A-Za-z0-9]+$")


def length_bucket(seconds):
    for key, (lo, hi) in LENGTHS.items():
        if lo <= seconds < hi:
            return key
    return "long"


def build_audio_sources(raw):
    """Playable copies, the MP3 transcode first because every current browser plays it."""
    found = []
    derivatives = sorted(raw.get("derivatives") or [], key=lambda d: d.get("transcodekey") != "mp3")
    for d in derivatives:
        mime = str(d.get("type") or "")
        url = safe_url(d.get("src"), MEDIA_HOSTS)
        if url and mime.startswith("audio/"):
            found.append({"url": url, "type": mime.split(";")[0]})
    original = safe_url(raw.get("url"), MEDIA_HOSTS)
    if original and raw.get("mime") in _ORIGINAL_TYPES:
        found.append({"url": original, "type": _ORIGINAL_TYPES[raw["mime"]]})
    return found


def pronunciation_parts(name):
    """(word, speaker) for a Lingua Libre file name, else ("", "")."""
    match = _LINGUA_LIBRE.match(name)
    return (match.group(2), match.group(1)) if match else ("", "")


class AudioSearch(MediaSearch):
    SEARCH_KEY = "audios:"
    INFO_KEY = "ai:"
    INFO_PROP = "videoinfo"
    INFO_PARAMS = {"viprop": "url|size|mime|mediatype|timestamp|extmetadata|derivatives"}
    SORT_FIELDS = {"duration": "duration"}
    FILTERS = {"length": "length_bucket", "license": "license"}

    def _pronunciation_category(self, p):
        language = self.language(p)
        return "Lingua Libre pronunciation-" + language["iso3"] if language else ""

    def scope_terms(self, p):
        parts = ["filetype:audio"]
        kind = p.get("kind")
        if kind == "pronunciation":
            # The per-language category holds more recordings than carry a language statement.
            category = self._pronunciation_category(p)
            if category:
                return parts + ['deepcategory:"%s"' % category]
        if kind in KINDS:
            parts.append('deepcategory:"%s"' % KINDS[kind])
        return parts + self.language_terms(p)

    def fallback_category(self, p):
        return "" if p.get("kind") else self._pronunciation_category(p)

    def accepts(self, raw):
        return raw.get("mediatype") == "AUDIO"

    def normalise(self, page, raw):
        item = self.common_fields(page, raw)
        duration = float(raw.get("duration") or 0)
        word, speaker = pronunciation_parts(item["name"])
        if speaker:
            item["author"] = speaker        # the metadata field lists speaker, recorder and more
        item.update(duration=round(duration, 2), length_bucket=length_bucket(duration),
                    label=word or re.sub(r"\.[A-Za-z0-9]+$", "", item["name"]),
                    pronunciation=bool(word), sources=build_audio_sources(raw))
        return item
