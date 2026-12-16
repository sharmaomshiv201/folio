from django.utils import timezone
from rest_framework import serializers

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
        ]
        read_only_fields = ["page_count", "created_at", "last_opened_at"]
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
            raise serializers.ValidationError("The PDF of an existing book can't be replaced.")
        head = f.read(5)
        f.seek(0)
        if head != b"%PDF-":
            raise serializers.ValidationError("That file isn't a PDF.")
        return f

    def validate_last_page(self, value):
        pages = self.instance.page_count if self.instance else 0
        if value < 1 or (pages and value > pages):
            raise serializers.ValidationError("Page out of range.")
        return value

    def update(self, instance, validated_data):
        if "last_page" in validated_data:
            instance.last_opened_at = timezone.now()
        return super().update(instance, validated_data)


class RectSerializer(serializers.Serializer):
    x = serializers.FloatField(min_value=0, max_value=1)
    y = serializers.FloatField(min_value=0, max_value=1)
    w = serializers.FloatField(min_value=0, max_value=1)
    h = serializers.FloatField(min_value=0, max_value=1)


class HighlightSerializer(serializers.ModelSerializer):
    rects = RectSerializer(many=True)

    class Meta:
        model = Highlight
        fields = ["id", "book", "page", "rects", "text", "color", "note", "created_at"]
        read_only_fields = ["created_at"]

    def validate_rects(self, rects):
        if not rects:
            raise serializers.ValidationError("At least one rectangle is required.")
        if len(rects) > 400:
            raise serializers.ValidationError("Too many rectangles.")
        return [{k: round(v, 5) for k, v in r.items()} for r in rects]

    def validate(self, attrs):
        book = attrs.get("book") or (self.instance and self.instance.book)
        page = attrs.get("page")
        if page is not None and book and book.page_count and not 1 <= page <= book.page_count:
            raise serializers.ValidationError({"page": "Page out of range."})
        if self.instance and "book" in attrs and attrs["book"] != self.instance.book:
            raise serializers.ValidationError({"book": "Can't move a highlight to another book."})
        request = self.context.get("request")
        if book and request and book.owner_id != request.user.id:
            raise serializers.ValidationError({"book": "Book not found."})
        return attrs
