import uuid

from django.db import models
from django.db.models import F


def book_upload_to(instance, filename):
    return f"books/{uuid.uuid4().hex}.pdf"


def cover_upload_to(instance, filename):
    return f"covers/{uuid.uuid4().hex}.jpg"


class Book(models.Model):
    title = models.CharField(max_length=300)
    author = models.CharField(max_length=300, blank=True)
    file = models.FileField(upload_to=book_upload_to)
    cover = models.FileField(upload_to=cover_upload_to, blank=True)
    page_count = models.PositiveIntegerField(default=0)
    last_page = models.PositiveIntegerField(default=1)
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
    page = models.PositiveIntegerField()
    # Rectangles normalised to the page box: [{"x":0..1,"y":0..1,"w":0..1,"h":0..1}]
    rects = models.JSONField()
    text = models.TextField(blank=True)
    color = models.CharField(max_length=16, choices=Color.choices, default=Color.AMBER)
    note = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["page", "created_at"]
        indexes = [models.Index(fields=["book", "page"])]

    def __str__(self):
        return f"{self.book_id} p{self.page}: {self.text[:40]}"
