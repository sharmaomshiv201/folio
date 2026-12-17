import zipfile

from django.utils import timezone
from rest_framework import serializers

from .epub import is_epub, looks_like_epub
from .models import Book, Highlight


class BookSerializer(serializers.ModelSerializer):
    file_url = serializers.SerializerMethodField()
    cover_url = serializers.SerializerMethodField()
    highlight_count = serializers.SerializerMethodField()

    class Meta:
        model = Book
        fields = [
            "id", "title", "author", "file", "file_url", "cover_url",
            "page_count", "last_page", "created_at", "last_opened_at", "highlight_count",
            "format", "location", "progress", "source",
        ]
        read_only_fields = ["page_count", "created_at", "last_opened_at", "format", "source"]
        extra_kwargs = {
            "file": {"write_only": True},
            "title": {"required": False},
        }

    # Files are served through the API so only their owner can fetch them.
    def get_file_url(self, obj):
        return f"/api/books/{obj.pk}/file" if obj.file else None

    def get_cover_url(self, obj):
        return f"/api/books/{obj.pk}/cover" if obj.cover else None

    def get_highlight_count(self, obj):
        count = getattr(obj, "highlight_count", None)
        return count if count is not None else obj.highlights.count()

    def validate_file(self, f):
        if self.instance is not None:
            raise serializers.ValidationError("The file of an existing book can't be replaced.")
        head = f.read(5)
        f.seek(0)
        if head == b"%PDF-":
            f.folio_format = Book.Format.PDF
            return f
        if looks_like_epub(head):
            ok = _epub_upload_ok(f)
            f.seek(0)
            if ok:
                f.folio_format = Book.Format.EPUB
                return f
        raise serializers.ValidationError("That file isn't a PDF or EPUB book.")

    def validate_progress(self, value):
        if not 0 <= value <= 1:
            raise serializers.ValidationError("Progress is between 0 and 1.")
        return value

    def validate_last_page(self, value):
        pages = self.instance.page_count if self.instance else 0
        if value < 1 or (pages and value > pages):
            raise serializers.ValidationError("Page out of range.")
        return value

    def update(self, instance, validated_data):
        if {"last_page", "location", "progress"} & validated_data.keys():
            instance.last_opened_at = timezone.now()
        return super().update(instance, validated_data)


def _epub_upload_ok(f) -> bool:
    """An uploaded file object (in memory or on disk) that is a real EPUB."""
    path = getattr(f, "temporary_file_path", None)
    if path:
        return is_epub(path())
    try:
        import tempfile

        with tempfile.NamedTemporaryFile() as tmp:
            for chunk in f.chunks():
                tmp.write(chunk)
            tmp.flush()
            return is_epub(tmp.name)
    except (OSError, zipfile.BadZipFile):
        return False


class RectSerializer(serializers.Serializer):
    x = serializers.FloatField(min_value=0, max_value=1)
    y = serializers.FloatField(min_value=0, max_value=1)
    w = serializers.FloatField(min_value=0, max_value=1)
    h = serializers.FloatField(min_value=0, max_value=1)


class HighlightSerializer(serializers.ModelSerializer):
    rects = RectSerializer(many=True, required=False)

    class Meta:
        model = Highlight
        fields = ["id", "book", "page", "rects", "anchor", "text", "color", "note", "created_at"]
        read_only_fields = ["created_at"]

    def validate_rects(self, rects):
        if len(rects) > 400:
            raise serializers.ValidationError("Too many rectangles.")
        return [{k: round(v, 5) for k, v in r.items()} for r in rects]

    def validate(self, attrs):
        book = attrs.get("book") or (self.instance and self.instance.book)
        page = attrs.get("page")
        if page is not None and book and book.page_count and not 1 <= page <= book.page_count:
            raise serializers.ValidationError({"page": "Page out of range."})
        if book and not self.instance:
            # Where the highlight is: rectangles on a PDF page, or a range in an EPUB.
            if book.format == Book.Format.EPUB and not attrs.get("anchor"):
                raise serializers.ValidationError({"anchor": "Which passage is highlighted?"})
            if book.format == Book.Format.PDF and not attrs.get("rects"):
                raise serializers.ValidationError({"rects": "At least one rectangle is required."})
        if self.instance and "book" in attrs and attrs["book"] != self.instance.book:
            raise serializers.ValidationError({"book": "Can't move a highlight to another book."})
        request = self.context.get("request")
        if book and request and book.owner_id != request.user.id:
            raise serializers.ValidationError({"book": "Book not found."})
        return attrs
