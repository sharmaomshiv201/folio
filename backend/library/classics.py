"""Free classics: Project Gutenberg's public-domain books, searched through Gutendex.

Only Gutenberg's own catalogue and file addresses are ever fetched: a visitor
sends a search phrase or a book number, never a link.
"""
import logging
from urllib.parse import urlparse

import requests
from django.conf import settings
from django.core.cache import cache

log = logging.getLogger(__name__)

CATALOGUE = "https://gutendex.com/books"
HEADERS = {"User-Agent": "Folio/1.0 (a personal book reader; one book per reader request)"}
TIMEOUT = 15


class Unavailable(Exception):
    """Gutenberg or its catalogue didn't answer in time."""


def _name(person: dict) -> str:
    """Gutenberg lists people as 'Austen, Jane'; readers expect 'Jane Austen'."""
    raw = (person.get("name") or "").strip()
    if "," in raw:
        last, first = [p.strip() for p in raw.split(",", 1)]
        return f"{first} {last}".strip()
    return raw


def _epub_url(formats: dict) -> str | None:
    for kind, url in formats.items():
        if kind.startswith("application/epub+zip") and _is_gutenberg(url):
            return url
    return None


def _is_gutenberg(url: str) -> bool:
    host = (urlparse(url).hostname or "").lower()
    return urlparse(url).scheme == "https" and (host == "gutenberg.org" or host.endswith(".gutenberg.org"))


def _card(b: dict) -> dict | None:
    if not _epub_url(b.get("formats", {})) or b.get("copyright"):
        return None
    cover = b.get("formats", {}).get("image/jpeg")
    return {
        "id": b["id"],
        "title": " ".join((b.get("title") or "Untitled").split())[:300],
        "author": ", ".join(filter(None, (_name(p) for p in b.get("authors", []))))[:300],
        "languages": b.get("languages", []),
        "cover": cover if cover and _is_gutenberg(cover) else None,
        "downloads": b.get("download_count", 0),
    }


def search(query: str, page: int = 1) -> dict:
    """Books matching `query` (or the most read, without one), 32 to a page."""
    query = " ".join(query.split())[:120]
    page = max(1, min(page, 200))
    key = f"classics:search:{query.lower()}:{page}"
    hit = cache.get(key)
    if hit is not None:
        return hit
    params = {"page": page, "mime_type": "application/epub"}
    if query:
        params["search"] = query
    try:
        r = requests.get(CATALOGUE, params=params, headers=HEADERS, timeout=TIMEOUT)
        r.raise_for_status()
        data = r.json()
    except (requests.RequestException, ValueError) as exc:
        log.warning("Gutendex search failed: %s", exc)
        raise Unavailable from exc
    out = {"results": [c for c in map(_card, data.get("results", [])) if c], "more": bool(data.get("next"))}
    cache.set(key, out, 60 * 60 * 6)
    return out


def book(book_id: int) -> dict:
    """One book's details, including where its EPUB is."""
    key = f"classics:book:{book_id}"
    hit = cache.get(key)
    if hit is not None:
        return hit
    try:
        r = requests.get(f"{CATALOGUE}/{int(book_id)}", headers=HEADERS, timeout=TIMEOUT)
        if r.status_code == 404:
            raise LookupError("No such book.")
        r.raise_for_status()
        data = r.json()
    except (requests.RequestException, ValueError) as exc:
        raise Unavailable from exc
    card = _card(data)
    if not card:
        raise LookupError("That book has no EPUB edition.")
    card["epub"] = _epub_url(data["formats"])
    cache.set(key, card, 60 * 60 * 24)
    return card


def download(card: dict) -> bytes:
    """The book's EPUB, refusing anything too big or not from Gutenberg."""
    url = card["epub"]
    limit = settings.FOLIO_MAX_UPLOAD_MB * 1024 * 1024
    try:
        with requests.get(url, headers=HEADERS, timeout=TIMEOUT * 4, stream=True) as r:
            r.raise_for_status()
            if not _is_gutenberg(r.url):
                raise Unavailable("Redirected away from Gutenberg.")
            chunks, size = [], 0
            for chunk in r.iter_content(64 * 1024):
                size += len(chunk)
                if size > limit:
                    raise LookupError("That book is too large.")
                chunks.append(chunk)
    except requests.RequestException as exc:
        raise Unavailable from exc
    data = b"".join(chunks)
    if data[:4] != b"PK\x03\x04":
        raise Unavailable("Gutenberg sent something that isn't an EPUB.")
    return data
