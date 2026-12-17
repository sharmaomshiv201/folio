"""Lets browsers upload to and read from the storage bucket, from your site only.

Run on every deploy (see render.yaml). Uses the same credentials as the app,
and the site addresses in FOLIO_TRUSTED_ORIGINS. Works with Backblaze B2,
Cloudflare R2 and other S3-compatible storage.
"""
from django.conf import settings
from django.core.files.storage import default_storage
from django.core.management.base import BaseCommand


class Command(BaseCommand):
    help = "Apply the bucket CORS rule that browser uploads and reading need."

    def add_arguments(self, parser):
        parser.add_argument("origins", nargs="*", help="Site addresses (default: FOLIO_TRUSTED_ORIGINS)")

    def handle(self, *args, origins, **opts):
        if not settings.FOLIO_S3_BUCKET:
            self.stdout.write("No storage bucket configured; nothing to do.")
            return
        origins = [o.rstrip("/") for o in (origins or settings.CSRF_TRUSTED_ORIGINS) if o.startswith("https://")]
        if not origins:
            self.stderr.write("No https:// site address in FOLIO_TRUSTED_ORIGINS; CORS rule not set.")
            return
        rule = {
            "AllowedOrigins": origins,
            "AllowedMethods": ["GET", "HEAD", "PUT"],
            "AllowedHeaders": ["*"],
            "ExposeHeaders": ["ETag", "Content-Length", "Content-Range"],
            "MaxAgeSeconds": 3600,
        }
        client = default_storage.connection.meta.client
        try:
            client.put_bucket_cors(Bucket=settings.FOLIO_S3_BUCKET, CORSConfiguration={"CORSRules": [rule]})
        except Exception as exc:  # noqa: BLE001 - never block a deploy over this
            self.stderr.write(f"Couldn't set the bucket's CORS rule: {exc}. A Backblaze key limited to one "
                              "bucket can't do this; run backend/scripts/set_b2_cors.py once instead.")
            return
        self.stdout.write(f"Bucket CORS rule set for: {', '.join(origins)}")
