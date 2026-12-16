from django.contrib import admin

from .models import Book, GuestUpload, Highlight


@admin.register(Book)
class BookAdmin(admin.ModelAdmin):
    list_display = ("title", "owner", "author", "page_count", "last_page", "last_opened_at")
    search_fields = ("title", "author")


@admin.register(Highlight)
class HighlightAdmin(admin.ModelAdmin):
    list_display = ("book", "page", "color", "created_at")
    list_filter = ("color",)
    search_fields = ("text", "note")


@admin.register(GuestUpload)
class GuestUploadAdmin(admin.ModelAdmin):
    list_display = ("ip_hash", "file_hash", "created_at")
