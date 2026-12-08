"""How many files of each kind a search term finds, so the page can say where the matches are."""
import hashlib

from services.audio import AudioSearch
from services.documents import DocumentSearch
from services.images import ImageSearch


def type_counts(client, q):
    """{"videos": n, "images": n, "audio": n, "documents": n} for q with no filters applied."""
    key = "counts:" + hashlib.sha1(q.encode()).hexdigest()
    hit = client.cache.get(key)
    if hit is not None:
        return hit
    p = {"q": q}
    queries = {
        "videos": client.build_search_query(p),
        "images": ImageSearch(client).build_query(p),
        "audio": AudioSearch(client).build_query(p),
        "documents": DocumentSearch(client).build_query(p),
    }
    counts = {}
    for kind, query in queries.items():
        data = client.commons(action="query", list="search", srsearch=query, srnamespace=6,
                              srlimit=1, srprop="", srinfo="totalhits")
        counts[kind] = data.get("query", {}).get("searchinfo", {}).get("totalhits")
    client.cache.set(key, counts, client.cfg.TTL_SEARCH)
    return counts
