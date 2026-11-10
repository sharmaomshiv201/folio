from rest_framework.routers import DefaultRouter

from .views import BookViewSet, HighlightViewSet


class OptionalSlashRouter(DefaultRouter):
    """Accept `/api/books` and `/api/books/` alike (Next.js strips trailing slashes)."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.trailing_slash = "/?"


router = OptionalSlashRouter()
router.register("books", BookViewSet, basename="book")
router.register("highlights", HighlightViewSet, basename="highlight")

urlpatterns = router.urls
