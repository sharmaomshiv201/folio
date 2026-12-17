"""Free classics: Project Gutenberg's public-domain books.

Search runs on Folio's own copy of Gutenberg's official catalogue (see
`load_catalogue`, refreshed weekly in the background), so it is instant and
never waits on another service. Files come straight from gutenberg.org, at the
addresses Gutenberg uses for every book. A visitor only ever sends a search
phrase or a book number, never a link.
"""
import csv
import gzip
import io
import logging
import re
import threading
from datetime import timedelta
from urllib.parse import urlparse

import requests
from django.conf import settings
from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from .models import ClassicBook

log = logging.getLogger(__name__)

CATALOGUE_CSV = "https://www.gutenberg.org/cache/epub/feeds/pg_catalog.csv.gz"
HEADERS = {"User-Agent": "Folio/1.0 (a personal book reader; one book per reader request)"}
TIMEOUT = 20
PAGE = 32
REFRESH = timedelta(days=7)

# The best-known classics, shown before any search (and before the catalogue's
# first download has finished).
POPULAR = [
    (1342, "Pride and Prejudice", "Jane Austen"),
    (84, "Frankenstein; Or, The Modern Prometheus", "Mary Wollstonecraft Shelley"),
    (2701, "Moby Dick; Or, The Whale", "Herman Melville"),
    (11, "Alice's Adventures in Wonderland", "Lewis Carroll"),
    (1513, "Romeo and Juliet", "William Shakespeare"),
    (64317, "The Great Gatsby", "F. Scott Fitzgerald"),
    (345, "Dracula", "Bram Stoker"),
    (1661, "The Adventures of Sherlock Holmes", "Arthur Conan Doyle"),
    (98, "A Tale of Two Cities", "Charles Dickens"),
    (1260, "Jane Eyre: An Autobiography", "Charlotte Brontë"),
    (174, "The Picture of Dorian Gray", "Oscar Wilde"),
    (2554, "Crime and Punishment", "Fyodor Dostoyevsky"),
    (1400, "Great Expectations", "Charles Dickens"),
    (768, "Wuthering Heights", "Emily Brontë"),
    (158, "Emma", "Jane Austen"),
    (514, "Little Women", "Louisa May Alcott"),
    (2600, "War and Peace", "Leo Tolstoy"),
    (1184, "The Count of Monte Cristo", "Alexandre Dumas"),
    (76, "Adventures of Huckleberry Finn", "Mark Twain"),
    (74, "The Adventures of Tom Sawyer", "Mark Twain"),
    (120, "Treasure Island", "Robert Louis Stevenson"),
    (43, "The Strange Case of Dr. Jekyll and Mr. Hyde", "Robert Louis Stevenson"),
    (16, "Peter Pan", "J. M. Barrie"),
    (5200, "Metamorphosis", "Franz Kafka"),
    (219, "Heart of Darkness", "Joseph Conrad"),
    (1232, "The Prince", "Niccolò Machiavelli"),
    (132, "The Art of War", "Sunzi"),
    (2680, "Meditations", "Marcus Aurelius"),
    (1727, "The Odyssey", "Homer"),
    (6130, "The Iliad", "Homer"),
    (996, "Don Quixote", "Miguel de Cervantes Saavedra"),
    (4300, "Ulysses", "James Joyce"),
    (2814, "Dubliners", "James Joyce"),
    (35, "The Time Machine", "H. G. Wells"),
    (36, "The War of the Worlds", "H. G. Wells"),
    (55, "The Wonderful Wizard of Oz", "L. Frank Baum"),
    (46, "A Christmas Carol", "Charles Dickens"),
    (161, "Sense and Sensibility", "Jane Austen"),
    (105, "Persuasion", "Jane Austen"),
    (145, "Middlemarch", "George Eliot"),
    (25344, "The Scarlet Letter", "Nathaniel Hawthorne"),
    (205, "Walden, and On The Duty Of Civil Disobedience", "Henry David Thoreau"),
    (1497, "The Republic", "Plato"),
    (2591, "Grimms' Fairy Tales", "Jacob Grimm and Wilhelm Grimm"),
    (135, "Les Misérables", "Victor Hugo"),
    (1952, "The Yellow Wallpaper", "Charlotte Perkins Gilman"),
    (2542, "A Doll's House", "Henrik Ibsen"),
]


class Unavailable(Exception):
    """Gutenberg didn't answer in time."""


def cover_url(gid: int) -> str:
    return f"https://www.gutenberg.org/cache/epub/{gid}/pg{gid}.cover.medium.jpg"


def epub_urls(gid: int) -> list[str]:
    # Gutenberg's standard addresses: EPUB 3 with images, then older editions.
    return [f"https://www.gutenberg.org/ebooks/{gid}.{kind}" for kind in ("epub3.images", "epub.images", "epub.noimages")]


def _is_gutenberg(url: str) -> bool:
    p = urlparse(url)
    host = (p.hostname or "").lower()
    return p.scheme == "https" and (host == "gutenberg.org" or host.endswith(".gutenberg.org"))


_DATES = re.compile(r",?\s*(?:\d{3,4}\??|BCE?|-)?\s*-\s*(?:\d{3,4}\??)?\s*(?:BCE?)?$|,\s*\d{3,4}\??-?$")
_ROLE = re.compile(r"\s*\[[^\]]*\]\s*")


def tidy_author(raw: str) -> str:
    """'Austen, Jane, 1775-1817; Smith, John [Editor]' -> 'Jane Austen, John Smith'."""
    names = []
    for part in (raw or "").split(";"):
        part = _ROLE.sub("", part).strip()
        part = _DATES.sub("", part).strip(" ,")
        if not part:
            continue
        bits = [b.strip() for b in part.split(",") if b.strip()]
        if len(bits) >= 2 and not any(ch.isdigit() for ch in bits[1]):
            part = f"{bits[1]} {bits[0]}"
        names.append(part)
    return ", ".join(dict.fromkeys(names))[:500]


def _card(gid: int, title: str, author: str) -> dict:
    return {
        "id": gid,
        "title": " ".join((title or "Untitled").split())[:300],
        "author": author[:300],
        "cover": cover_url(gid),
    }


def catalogue_ready() -> bool:
    return ClassicBook.objects.exists()


_loading = threading.Lock()


def refresh_in_background():
    """Fetch the catalogue if it's missing or old, without holding up the request."""
    if _loading.locked():
        return
    newest = ClassicBook.objects.order_by("-loaded_at").values_list("loaded_at", flat=True).first()
    if newest and timezone.now() - newest < REFRESH:
        return

    def run():
        if not _loading.acquire(blocking=False):
            return
        try:
            load_catalogue()
        except Exception:  # noqa: BLE001
            log.exception("Gutenberg catalogue refresh failed")
        finally:
            _loading.release()

    threading.Thread(target=run, daemon=True, name="classics-catalogue").start()


def search(query: str, page: int = 1) -> dict:
    """Books whose title or author holds every word of `query`; the best-known first."""
    query = " ".join(query.split())[:120]
    page = max(1, min(page, 200))
    if settings.FOLIO_CLASSICS_AUTOLOAD:
        refresh_in_background()
    if not query:
        if catalogue_ready():
            rows = ClassicBook.objects.filter(rank__isnull=False).order_by("rank")
            items = [_card(r.id, r.title, r.author) for r in rows]
        else:
            items = [_card(*p) for p in POPULAR]
        start = (page - 1) * PAGE
        return {"results": items[start : start + PAGE], "more": len(items) > start + PAGE}
    if not catalogue_ready():
        # The catalogue is still on its way: search the best-known ones meanwhile.
        words = query.lower().split()
        hits = [p for p in POPULAR if all(w in f"{p[1]} {p[2]}".lower() for w in words)]
        return {"results": [_card(*p) for p in hits], "more": False, "partial": True}
    q = ClassicBook.objects.all()
    for word in query.split()[:8]:
        q = q.filter(Q(title__icontains=word) | Q(author__icontains=word))
    rows = list(q.order_by("rank", "id")[(page - 1) * PAGE : page * PAGE + 1])
    return {"results": [_card(r.id, r.title, r.author) for r in rows[:PAGE]], "more": len(rows) > PAGE}


def book(gid: int) -> dict:
    """A free book's title and author (from the catalogue, or the built-in list)."""
    row = ClassicBook.objects.filter(pk=gid).first()
    if row:
        return _card(row.id, row.title, row.author)
    for p in POPULAR:
        if p[0] == gid:
            return _card(*p)
    if catalogue_ready():
        raise LookupError("No such book in Project Gutenberg.")
    return _card(gid, f"Project Gutenberg book {gid}", "")


def download(card: dict) -> bytes:
    """The book's EPUB from gutenberg.org, refusing anything too big or from elsewhere."""
    limit = settings.FOLIO_MAX_UPLOAD_MB * 1024 * 1024
    last: Exception | None = None
    for url in epub_urls(card["id"]):
        try:
            with requests.get(url, headers=HEADERS, timeout=TIMEOUT * 3, stream=True) as r:
                if r.status_code == 404:
                    continue
                r.raise_for_status()
                if not _is_gutenberg(r.url):
                    raise Unavailable("Redirected away from Gutenberg.")
                chunks, size = [], 0
                for chunk in r.iter_content(64 * 1024):
                    size += len(chunk)
                    if size > limit:
                        raise LookupError("That book is too large.")
                    chunks.append(chunk)
            data = b"".join(chunks)
            if data[:4] == b"PK\x03\x04":
                return data
        except requests.RequestException as exc:
            last = exc
    if last:
        raise Unavailable from last
    raise LookupError("That book has no EPUB edition.")


def load_catalogue(force: bool = False) -> int:
    """Fetch Gutenberg's catalogue into the database (weekly). Returns books loaded."""
    newest = ClassicBook.objects.order_by("-loaded_at").values_list("loaded_at", flat=True).first()
    if newest and not force and timezone.now() - newest < REFRESH:
        return 0
    r = requests.get(CATALOGUE_CSV, headers=HEADERS, timeout=TIMEOUT * 6)
    r.raise_for_status()
    raw = r.content
    text = (gzip.decompress(raw) if raw[:2] == b"\x1f\x8b" else raw).decode("utf-8")
    ranks = {gid: i + 1 for i, (gid, _, _) in enumerate(POPULAR)}
    now = timezone.now()
    rows = []
    for rec in csv.DictReader(io.StringIO(text)):
        try:
            gid = int(rec.get("Text#", ""))
        except ValueError:
            continue
        if (rec.get("Type") or "").strip() != "Text" or not rec.get("Title"):
            continue
        rows.append(
            ClassicBook(
                id=gid,
                title=" ".join(rec["Title"].split())[:500],
                author=tidy_author(rec.get("Authors", "")),
                language=(rec.get("Language") or "")[:40],
                rank=ranks.get(gid),
                loaded_at=now,
            )
        )
    if len(rows) < 1000:
        raise ValueError(f"The catalogue looked too small ({len(rows)} books); keeping the old one.")
    with transaction.atomic():
        ClassicBook.objects.all().delete()
        ClassicBook.objects.bulk_create(rows, batch_size=2000)
    log.info("Loaded %d books from Gutenberg's catalogue", len(rows))
    return len(rows)
