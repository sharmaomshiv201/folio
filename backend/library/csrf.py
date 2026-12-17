"""CSRF checks that understand the Vercel proxy.

Browsers reach Django through the Next.js proxy, so Django sees Render's
address while the browser's Origin is the site's own address. The proxy says
which site the browser was on (x-folio-site), signed with FOLIO_PROXY_SECRET.
A request is accepted when its Origin is exactly that site: a page on any
other site sends its own Origin, so it still fails. FOLIO_TRUSTED_ORIGINS keeps
working as before.
"""
import hmac
import logging

from django.conf import settings
from django.http import JsonResponse
from django.middleware.csrf import CsrfViewMiddleware
from django.utils.decorators import decorator_from_middleware
from rest_framework import exceptions
from rest_framework.authentication import SessionAuthentication

log = logging.getLogger(__name__)


def proxy_site(request) -> str:
    """The site address our own proxy vouches for, or ''."""
    secret = settings.FOLIO_PROXY_SECRET
    if secret and hmac.compare_digest(request.META.get("HTTP_X_FOLIO_PROXY_SECRET", ""), secret):
        return request.META.get("HTTP_X_FOLIO_SITE", "").rstrip("/")
    return ""


class FolioCsrfMiddleware(CsrfViewMiddleware):
    def _origin_verified(self, request):
        if super()._origin_verified(request):
            return True
        site = proxy_site(request)
        return bool(site) and request.META.get("HTTP_ORIGIN") == site


folio_csrf_protect = decorator_from_middleware(FolioCsrfMiddleware)


class FolioSessionAuthentication(SessionAuthentication):
    def enforce_csrf(self, request):
        check = FolioCsrfMiddleware(lambda req: None)
        check.process_request(request)
        reason = check.process_view(request, None, (), {})
        if reason:
            raise exceptions.PermissionDenied("Your session expired. Refresh the page and try again.")


def csrf_failure(request, reason=""):
    log.warning("CSRF rejected: %s (origin=%s)", reason, request.META.get("HTTP_ORIGIN"))
    return JsonResponse(
        {"detail": "Your session expired. Refresh the page and try again.", "code": "csrf"}, status=403
    )
