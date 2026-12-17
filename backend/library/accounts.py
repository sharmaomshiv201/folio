"""Sign-up, sign-in, and the guest upload allowance."""
import hashlib
import hmac
from datetime import timedelta

from django.conf import settings
from django.contrib.auth import authenticate, get_user_model, login, logout
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from django.utils import timezone
from django.utils.decorators import method_decorator
from django.views.decorators.csrf import ensure_csrf_cookie
from rest_framework import serializers, status
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

from . import tts
from .csrf import folio_csrf_protect as csrf_protect
from .models import Book, GuestUpload

User = get_user_model()


def client_ip(request) -> str:
    """The visitor's address. Headers are only believed when they can't be faked."""
    # 1. Set by our own Next.js proxy on Vercel, proven by the shared secret.
    secret = settings.FOLIO_PROXY_SECRET
    if secret and hmac.compare_digest(request.META.get("HTTP_X_FOLIO_PROXY_SECRET", ""), secret):
        ip = request.META.get("HTTP_X_FOLIO_CLIENT_IP", "").strip()
        if ip:
            return ip
    # 2. Behind a load balancer you trust (FOLIO_PROXY_HOPS > 0): the address it appended.
    hops = settings.FOLIO_PROXY_HOPS
    forwarded = [p.strip() for p in request.META.get("HTTP_X_FORWARDED_FOR", "").split(",") if p.strip()]
    if hops and len(forwarded) >= hops:
        return forwarded[-hops]
    # 3. Otherwise the connection itself.
    return request.META.get("REMOTE_ADDR", "")


class ClientIpThrottle(ScopedRateThrottle):
    """Rate limits keyed on the same trusted address as the guest allowance."""

    def get_ident(self, request):
        return client_ip(request)


def ip_fingerprint(request) -> str:
    # Salted with the secret key: lets us count per address without storing it.
    raw = f"{settings.SECRET_KEY}|{client_ip(request)}".encode()
    return hashlib.sha256(raw).hexdigest()


def _guest_window():
    hours = settings.FOLIO_GUEST_WINDOW_HOURS
    return GuestUpload.objects.filter(created_at__gte=timezone.now() - timedelta(hours=hours)) if hours else GuestUpload.objects.all()


def guest_state(request) -> dict:
    used = _guest_window().filter(ip_hash=ip_fingerprint(request)).values("file_hash").distinct().count()
    limit = settings.FOLIO_GUEST_PDF_LIMIT
    return {
        "limit": limit,
        "used": used,
        "remaining": max(0, limit - used),
        "window_hours": settings.FOLIO_GUEST_WINDOW_HOURS,
    }


def session_payload(request) -> dict:
    user = request.user if request.user.is_authenticated else None
    return {
        "user": {"email": user.email, "name": user.first_name} if user else None,
        "guest": None if user else guest_state(request),
        # Not a secret: Google's button needs it in the browser.
        "google_client_id": settings.FOLIO_GOOGLE_CLIENT_ID or None,
        "uploads": "direct" if settings.FOLIO_S3_BUCKET else "server",
        "max_upload_mb": settings.FOLIO_MAX_UPLOAD_MB,
        "read_aloud": tts.status()["ready"],
    }


def create_account(email: str, name: str = "", password: str | None = None):
    """New reader. The very first account takes over books added before accounts existed."""
    with transaction.atomic():
        first_account = not User.objects.exists()
        user = User.objects.create_user(username=email, email=email, password=password, first_name=name[:80])
        if password is None:
            user.set_unusable_password()
            user.save(update_fields=["password"])
        if first_account:
            Book.objects.filter(owner__isnull=True).update(owner=user)
    return user


class SessionView(APIView):
    """Who is signed in; also hands the browser its CSRF cookie."""

    permission_classes = [AllowAny]

    @method_decorator(ensure_csrf_cookie)
    def get(self, request):
        return Response(session_payload(request))


class SignupInput(serializers.Serializer):
    email = serializers.EmailField(max_length=254)
    password = serializers.CharField(max_length=128, trim_whitespace=False)
    name = serializers.CharField(max_length=80, required=False, allow_blank=True)


class LoginInput(serializers.Serializer):
    email = serializers.EmailField(max_length=254)
    password = serializers.CharField(max_length=128, trim_whitespace=False)


@method_decorator(csrf_protect, name="dispatch")
class SignupView(APIView):
    permission_classes = [AllowAny]
    throttle_classes = [ClientIpThrottle]
    throttle_scope = "auth"

    def post(self, request):
        data = SignupInput(data=request.data)
        data.is_valid(raise_exception=True)
        email = data.validated_data["email"].strip().lower()
        password = data.validated_data["password"]
        name = data.validated_data.get("name", "").strip()
        if User.objects.filter(username=email).exists():
            return Response({"email": ["An account with this email already exists. Sign in instead."]}, status=400)
        try:
            validate_password(password, user=User(username=email, email=email, first_name=name))
        except DjangoValidationError as exc:
            return Response({"password": list(exc.messages)}, status=400)
        user = create_account(email, name, password)
        login(request, user)
        return Response(session_payload(request), status=status.HTTP_201_CREATED)


@method_decorator(csrf_protect, name="dispatch")
class LoginView(APIView):
    permission_classes = [AllowAny]
    throttle_classes = [ClientIpThrottle]
    throttle_scope = "auth"

    def post(self, request):
        data = LoginInput(data=request.data)
        data.is_valid(raise_exception=True)
        user = authenticate(
            request,
            username=data.validated_data["email"].strip().lower(),
            password=data.validated_data["password"],
        )
        if user is None:
            return Response({"detail": "That email and password don't match."}, status=400)
        login(request, user)
        return Response(session_payload(request))


@method_decorator(csrf_protect, name="dispatch")
class LogoutView(APIView):
    permission_classes = [AllowAny]

    def post(self, request):
        logout(request)
        return Response(status=status.HTTP_204_NO_CONTENT)


class GuestClaimInput(serializers.Serializer):
    sha256 = serializers.RegexField(r"^[0-9a-f]{64}$")


@method_decorator(csrf_protect, name="dispatch")
class GuestClaimView(APIView):
    """A signed-out visitor asks to open a book in their browser."""

    permission_classes = [AllowAny]
    throttle_classes = [ClientIpThrottle]
    throttle_scope = "guest"

    def post(self, request):
        if request.user.is_authenticated:
            return Response({"ok": True})
        data = GuestClaimInput(data=request.data)
        data.is_valid(raise_exception=True)
        file_hash = data.validated_data["sha256"]
        ip_hash = ip_fingerprint(request)
        hours = settings.FOLIO_GUEST_WINDOW_HOURS
        if hours:
            # Nothing is kept longer than the window needs.
            GuestUpload.objects.filter(created_at__lt=timezone.now() - timedelta(hours=hours)).delete()
        recent = _guest_window().filter(ip_hash=ip_hash)
        # Re-opening the same book never counts twice.
        if not recent.filter(file_hash=file_hash).exists():
            if recent.values("file_hash").distinct().count() >= settings.FOLIO_GUEST_PDF_LIMIT:
                return Response(
                    {
                        "detail": "Guests can read one book at a time. Sign in to keep more books.",
                        "code": "guest_limit",
                    },
                    status=status.HTTP_429_TOO_MANY_REQUESTS,
                )
            GuestUpload.objects.create(ip_hash=ip_hash, file_hash=file_hash)
        return Response({"ok": True, "guest": guest_state(request)})



class GoogleInput(serializers.Serializer):
    credential = serializers.CharField(max_length=8192)


@method_decorator(csrf_protect, name="dispatch")
class GoogleLoginView(APIView):
    """Continue with Google: the browser hands over Google's signed ID token."""

    permission_classes = [AllowAny]
    throttle_classes = [ClientIpThrottle]
    throttle_scope = "auth"

    def post(self, request):
        client_id = settings.FOLIO_GOOGLE_CLIENT_ID
        if not client_id:
            return Response({"detail": "Google sign-in isn't set up on this server."}, status=404)
        data = GoogleInput(data=request.data)
        data.is_valid(raise_exception=True)

        from google.auth.transport import requests as google_requests
        from google.oauth2 import id_token

        try:
            # Checks Google's signature, expiry, issuer, and that it was issued for this app.
            info = id_token.verify_oauth2_token(
                data.validated_data["credential"], google_requests.Request(), client_id, clock_skew_in_seconds=10
            )
        except Exception:  # noqa: BLE001 - any failure means we can't trust it
            return Response({"detail": "Google sign-in didn't go through. Please try again."}, status=400)
        if not info.get("email") or not info.get("email_verified"):
            return Response({"detail": "Your Google account's email isn't verified."}, status=400)

        email = info["email"].strip().lower()
        # Google has proven the address, so it opens the account with that email,
        # including one first made with a password.
        user = User.objects.filter(username=email).first()
        if user is None:
            user = create_account(email, info.get("given_name") or info.get("name") or "")
        elif not user.is_active:
            return Response({"detail": "This account is disabled."}, status=403)
        login(request, user, backend="django.contrib.auth.backends.ModelBackend")
        return Response(session_payload(request))


class DeleteAccountInput(serializers.Serializer):
    confirm = serializers.CharField(max_length=254)


@method_decorator(csrf_protect, name="dispatch")
class DeleteAccountView(APIView):
    """Deletes the reader's account, books, files and highlights for good."""

    throttle_classes = [ClientIpThrottle]
    throttle_scope = "auth"

    def post(self, request):
        data = DeleteAccountInput(data=request.data)
        data.is_valid(raise_exception=True)
        user = request.user
        if data.validated_data["confirm"].strip().lower() != user.email.lower():
            return Response({"detail": "Type your email exactly to confirm."}, status=400)
        files = []
        for book in Book.objects.filter(owner=user):
            files += [f for f in (book.file, book.cover) if f]
        with transaction.atomic():
            user.delete()  # books and highlights go with it
        for f in files:
            try:
                f.storage.delete(f.name)
            except Exception:  # noqa: BLE001 - the account is gone either way
                pass
        logout(request)
        return Response(status=status.HTTP_204_NO_CONTENT)
