from django.urls import re_path
from rest_framework.routers import DefaultRouter

from .accounts import DeleteAccountView, GoogleLoginView, GuestClaimView, LoginView, LogoutView, SessionView, SignupView
from .views import BookViewSet, ClassicAddView, ClassicFileView, ClassicsSearchView, HighlightViewSet, SpeechView, health


class OptionalSlashRouter(DefaultRouter):
    """Accept `/api/books` and `/api/books/` alike (Next.js strips trailing slashes)."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.trailing_slash = "/?"


router = OptionalSlashRouter()
router.register("books", BookViewSet, basename="book")
router.register("highlights", HighlightViewSet, basename="highlight")

urlpatterns = [
    re_path(r"^health/?$", health, name="health"),
    re_path(r"^tts/?$", SpeechView.as_view(), name="tts"),
    re_path(r"^auth/session/?$", SessionView.as_view(), name="session"),
    re_path(r"^auth/signup/?$", SignupView.as_view(), name="signup"),
    re_path(r"^auth/login/?$", LoginView.as_view(), name="login"),
    re_path(r"^auth/logout/?$", LogoutView.as_view(), name="logout"),
    re_path(r"^auth/google/?$", GoogleLoginView.as_view(), name="google-login"),
    re_path(r"^auth/delete/?$", DeleteAccountView.as_view(), name="delete-account"),
    re_path(r"^guest/claim/?$", GuestClaimView.as_view(), name="guest-claim"),
    re_path(r"^classics/?$", ClassicsSearchView.as_view(), name="classics"),
    re_path(r"^classics/(?P<gid>[0-9]{1,7})/add/?$", ClassicAddView.as_view(), name="classic-add"),
    re_path(r"^classics/(?P<gid>[0-9]{1,7})/file/?$", ClassicFileView.as_view(), name="classic-file"),
] + router.urls
