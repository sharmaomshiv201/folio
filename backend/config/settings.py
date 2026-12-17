"""Folio backend settings.

Everything production-specific comes from environment variables, so the same
code runs on your Mac (SQLite, files on disk) and online (Postgres, R2).
"""
import os
from pathlib import Path

import dj_database_url
from django.core.exceptions import ImproperlyConfigured

BASE_DIR = Path(__file__).resolve().parent.parent

DEV_SECRET = "dev-only-change-me"
SECRET_KEY = os.environ.get("FOLIO_SECRET_KEY", DEV_SECRET)
DEBUG = os.environ.get("FOLIO_DEBUG", "1") == "1"
ALLOWED_HOSTS = [h.strip() for h in os.environ.get("FOLIO_ALLOWED_HOSTS", "localhost,127.0.0.1").split(",") if h.strip()]

if not DEBUG and SECRET_KEY == DEV_SECRET:
    raise ImproperlyConfigured("Set FOLIO_SECRET_KEY to a long random value in production.")

INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "rest_framework",
    "library",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "library.csrf.FolioCsrfMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
]

ROOT_URLCONF = "config.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

WSGI_APPLICATION = "config.wsgi.application"

# DATABASE_URL (e.g. Neon Postgres) online; a local SQLite file otherwise.
DATABASES = {
    "default": dj_database_url.config(
        env="DATABASE_URL",
        default=f"sqlite:///{BASE_DIR / 'db.sqlite3'}",
        conn_max_age=600,
        conn_health_checks=True,
    )
}

LANGUAGE_CODE = "en-us"
TIME_ZONE = "Asia/Kolkata"
USE_I18N = True
USE_TZ = True

STATIC_URL = "static/"
STATIC_ROOT = BASE_DIR / "staticfiles"
MEDIA_URL = "/media/"
MEDIA_ROOT = BASE_DIR / "media"

# ---- Where PDFs and covers live ---------------------------------------------
# Online: an S3-compatible bucket (Cloudflare R2). Browsers upload to it
# directly with short-lived signed links, and read files the same way.
FOLIO_S3_BUCKET = os.environ.get("FOLIO_S3_BUCKET", "").strip()
FOLIO_MAX_UPLOAD_MB = int(os.environ.get("FOLIO_MAX_UPLOAD_MB", "200"))
STORAGES = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {"BACKEND": "whitenoise.storage.CompressedManifestStaticFilesStorage"},
}
if FOLIO_S3_BUCKET:
    STORAGES["default"] = {
        "BACKEND": "storages.backends.s3.S3Storage",
        "OPTIONS": {
            "bucket_name": FOLIO_S3_BUCKET,
            "endpoint_url": os.environ.get("FOLIO_S3_ENDPOINT") or None,
            "access_key": os.environ.get("FOLIO_S3_ACCESS_KEY"),
            "secret_key": os.environ.get("FOLIO_S3_SECRET_KEY"),
            "region_name": os.environ.get("FOLIO_S3_REGION", "auto"),
            "signature_version": "s3v4",
            "addressing_style": "path",
            "default_acl": None,
            "querystring_auth": True,  # every file link is signed and expires
            "querystring_expire": 600,
            "file_overwrite": False,
        },
    }
if DEBUG:
    # No collectstatic needed on your Mac.
    STORAGES["staticfiles"] = {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"}

# Read-aloud runs the voice model on this server. Off by default online,
# where a free server has too little memory for it.
FOLIO_TTS_ENABLED = os.environ.get("FOLIO_TTS_ENABLED", "1") == "1"

# Offline voice model for read-aloud (fetched by start.command).
FOLIO_TTS_DIR = Path(os.environ.get("FOLIO_TTS_DIR", BASE_DIR / "models"))

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

# API routes accept an optional trailing slash; no redirects needed.
APPEND_SLASH = False

# Large PDFs stream to a temp file instead of RAM.
FILE_UPLOAD_MAX_MEMORY_SIZE = 5 * 1024 * 1024
DATA_UPLOAD_MAX_MEMORY_SIZE = 10 * 1024 * 1024

def _env_list(name, default):
    return [v.strip() for v in os.environ.get(name, default).split(",") if v.strip()]


# ---- Accounts ---------------------------------------------------------------
# The browser talks to Django through the Next.js proxy, so sessions are
# same-origin cookies; CSRF tokens protect every state-changing request.
CSRF_TRUSTED_ORIGINS = _env_list("FOLIO_TRUSTED_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000")
SESSION_COOKIE_AGE = 60 * 60 * 24 * 30  # stay signed in for 30 days
SESSION_COOKIE_SAMESITE = CSRF_COOKIE_SAMESITE = "Lax"
SESSION_COOKIE_SECURE = CSRF_COOKIE_SECURE = os.environ.get("FOLIO_SECURE_COOKIES", "0" if DEBUG else "1") == "1"
# Continue with Google: an OAuth "Web application" client ID from Google Cloud.
# Leave empty to hide the button.
FOLIO_GOOGLE_CLIENT_ID = os.environ.get("FOLIO_GOOGLE_CLIENT_ID", "").strip()
AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator", "OPTIONS": {"min_length": 8}},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

# ---- Guests -----------------------------------------------------------------
# Signed-out visitors keep their book in their own browser; the server only
# counts how many PDFs each IP has opened in the window below.
FOLIO_GUEST_PDF_LIMIT = int(os.environ.get("FOLIO_GUEST_PDF_LIMIT", "1"))
FOLIO_GUEST_WINDOW_HOURS = int(os.environ.get("FOLIO_GUEST_WINDOW_HOURS", "24"))  # 0 = forever
# Telling visitors apart by IP. X-Forwarded-For is never trusted by default
# because anyone can send it. In production set the same FOLIO_PROXY_SECRET
# on Vercel and here: the Next.js proxy then passes Vercel's real client IP.
# FOLIO_PROXY_HOPS is for a trusted load balancer that appends to the header.
FOLIO_PROXY_SECRET = os.environ.get("FOLIO_PROXY_SECRET", "")
FOLIO_PROXY_HOPS = int(os.environ.get("FOLIO_PROXY_HOPS", "0"))

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": ["library.csrf.FolioSessionAuthentication"],
    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.IsAuthenticated"],
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "DEFAULT_THROTTLE_RATES": {"auth": "10/min", "guest": "30/hour", "classics": "240/hour"},
}

# ---- Production hardening ---------------------------------------------------
if not DEBUG:
    # The host (e.g. Render) ends HTTPS and tells Django the original scheme.
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
    SECURE_CONTENT_TYPE_NOSNIFF = True
    SECURE_REFERRER_POLICY = "same-origin"
    X_FRAME_OPTIONS = "DENY"

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "handlers": {"console": {"class": "logging.StreamHandler"}},
    "root": {"handlers": ["console"], "level": os.environ.get("FOLIO_LOG_LEVEL", "INFO")},
    "loggers": {"django.server": {"level": "INFO"}},
}

CSRF_FAILURE_VIEW = "library.csrf.csrf_failure"

# Free classics: fetch Gutenberg's catalogue in the background when it's missing
# or over a week old (off in tests, which load it themselves).
FOLIO_CLASSICS_AUTOLOAD = os.environ.get("FOLIO_CLASSICS_AUTOLOAD", "1") == "1"
