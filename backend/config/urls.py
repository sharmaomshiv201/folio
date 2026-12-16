from django.contrib import admin
from django.urls import include, path

urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/", include("library.urls")),
]
# Uploaded PDFs and covers are not served from /media: they go through
# /api/books/<id>/file and /cover, which check the reader owns them.
