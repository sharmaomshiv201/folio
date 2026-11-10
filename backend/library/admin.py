from django.contrib import admin

from .models import Book, Highlight


@admin.register(Book)
class BookAdmin(admin.ModelAdmin):
    list_display = ("title", "author", "page_count", "last_page", "last_opened_at")
    search_fields = ("title", "author")


@admin.register(Highlight)
class HighlightAdmin(admin.ModelAdmin):
    list_display = ("book", "page", "color", "created_at")
    list_filter = ("color",)
    search_fields = ("text", "note")
