import uuid

from django.conf import settings
from django.db import models
from django.db.models import F


def book_upload_to(instance, filename):
    ext = "epub" if instance.format == Book.Format.EPUB else "pdf"
    return f"books/{uuid.uuid4().hex}.{ext}"


def cover_upload_to(instance, filename):
    return f"covers/{uuid.uuid4().hex}.jpg"


class Book(models.Model):
    class Format(models.TextChoices):
        PDF = "pdf"
        EPUB = "epub"

    owner = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="books",
        null=True,
        blank=True,
    )
    title = models.CharField(max_length=300)
    author = models.CharField(max_length=300, blank=True)
    file = models.FileField(upload_to=book_upload_to)
    cover = models.FileField(upload_to=cover_upload_to, blank=True)
    format = models.CharField(max_length=8, choices=Format.choices, default=Format.PDF)
    # PDF: pages. EPUB: sections (chapters), since its pages depend on the screen.
    page_count = models.PositiveIntegerField(default=0)
    last_page = models.PositiveIntegerField(default=1)
    # EPUB only: where the reader stopped (an EPUB CFI) and how far through, 0..1.
    location = models.CharField(max_length=2000, blank=True)
    progress = models.FloatField(default=0)
    # Where a book came from when Folio fetched it, e.g. "gutenberg:1342".
    source = models.CharField(max_length=40, blank=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    last_opened_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = [F("last_opened_at").desc(nulls_last=True), "-created_at"]

    def __str__(self):
        return self.title


class Highlight(models.Model):
    class Color(models.TextChoices):
        AMBER = "amber"
        ROSE = "rose"
        SAGE = "sage"
        SKY = "sky"

    book = models.ForeignKey(Book, on_delete=models.CASCADE, related_name="highlights")
    # PDF: the page. EPUB: the section (chapter) number, for ordering.
    page = models.PositiveIntegerField()
    # PDF: rectangles normalised to the page box: [{"x":0..1,"y":0..1,"w":0..1,"h":0..1}]
    rects = models.JSONField(default=list, blank=True)
    # EPUB: the highlighted range, as an EPUB CFI.
    anchor = models.CharField(max_length=2000, blank=True)
    text = models.TextField(blank=True)
    color = models.CharField(max_length=16, choices=Color.choices, default=Color.AMBER)
    note = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["page", "created_at"]
        indexes = [models.Index(fields=["book", "page"])]

    def __str__(self):
        return f"{self.book_id} p{self.page}: {self.text[:40]}"


class GuestUpload(models.Model):
    """One row per book a signed-out visitor opened. Only a salted hash of the IP is kept."""

    ip_hash = models.CharField(max_length=64, db_index=True)
    file_hash = models.CharField(max_length=64)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    def __str__(self):
        return f"{self.ip_hash[:10]}… {self.created_at:%Y-%m-%d %H:%M}"


class ClassicBook(models.Model):
    """One entry of Project Gutenberg's catalogue, kept here so search never waits on anyone."""

    id = models.PositiveIntegerField(primary_key=True)  # Gutenberg's book number
    title = models.CharField(max_length=500)
    author = models.CharField(max_length=500, blank=True)
    language = models.CharField(max_length=40, blank=True)
    # Place among the best-known classics (shown before any search); null for the rest.
    rank = models.PositiveIntegerField(null=True, blank=True, db_index=True)
    loaded_at = models.DateTimeField()

    class Meta:
        ordering = ["rank", "title"]
