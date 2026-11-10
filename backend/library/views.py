from django.core.files.base import ContentFile
from django.db import transaction
from django.db.models import Count
from rest_framework import parsers, viewsets

from .models import Book, Highlight
from .pdf import read_metadata, render_cover
from .serializers import BookSerializer, HighlightSerializer


class BookViewSet(viewsets.ModelViewSet):
    serializer_class = BookSerializer
    parser_classes = [parsers.JSONParser, parsers.MultiPartParser, parsers.FormParser]
    http_method_names = ["get", "post", "patch", "delete", "head", "options"]

    def get_queryset(self):
        return Book.objects.annotate(highlight_count=Count("highlights"))

    def perform_create(self, serializer):
        upload = serializer.validated_data["file"]
        original_name = upload.name
        with transaction.atomic():
            book = serializer.save(title=serializer.validated_data.get("title") or "Untitled")
            meta = read_metadata(book.file.path, original_name)
            if not serializer.validated_data.get("title"):
                book.title = meta["title"]
            book.author = book.author or meta["author"]
            book.page_count = meta["page_count"]
            cover = render_cover(book.file.path)
            if cover:
                book.cover.save("cover.jpg", ContentFile(cover), save=False)
            book.save()

    def perform_destroy(self, instance):
        files = [instance.file, instance.cover]
        instance.delete()
        for f in files:
            if f:
                f.delete(save=False)


class HighlightViewSet(viewsets.ModelViewSet):
    serializer_class = HighlightSerializer
    http_method_names = ["get", "post", "patch", "delete", "head", "options"]

    def get_queryset(self):
        qs = Highlight.objects.all()
        book = self.request.query_params.get("book")
        if book:
            qs = qs.filter(book_id=book)
        return qs
