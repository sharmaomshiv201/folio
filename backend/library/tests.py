import hashlib
import io
import shutil
import tempfile
from unittest import mock

from django.contrib.auth import get_user_model
from django.core import signing
from django.core.cache import cache
from django.core.files.base import ContentFile
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from .models import Book

User = get_user_model()
CLIENT_ID = "test-client.apps.googleusercontent.com"


def sha(x: bytes) -> str:
    return hashlib.sha256(x).hexdigest()


def minimal_pdf() -> bytes:
    from pypdf import PdfWriter

    w = PdfWriter()
    w.add_blank_page(width=200, height=300)
    buf = io.BytesIO()
    w.write(buf)
    return buf.getvalue()


class Base(TestCase):
    def setUp(self):
        cache.clear()  # rate-limit counters
        self.media = tempfile.mkdtemp()
        self.media_override = override_settings(MEDIA_ROOT=self.media)
        self.media_override.enable()

    def tearDown(self):
        self.media_override.disable()
        shutil.rmtree(self.media, ignore_errors=True)

    def client_(self, ip="203.0.113.1"):
        c = APIClient(enforce_csrf_checks=True, REMOTE_ADDR=ip)
        c.get("/api/auth/session")
        c.credentials(HTTP_X_CSRFTOKEN=c.cookies["csrftoken"].value)
        return c

    def signup(self, email="a@example.com", password="quiet-pages-42", **kw):
        c = self.client_(**kw)
        r = c.post("/api/auth/signup", {"email": email, "password": password}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        # Signing in rotates the CSRF token, exactly as in the browser.
        c.credentials(HTTP_X_CSRFTOKEN=c.cookies["csrftoken"].value)
        return c


class AccountTests(Base):
    def test_signup_login_logout(self):
        c = self.signup("Om@Example.com")
        self.assertEqual(c.get("/api/auth/session").json()["user"]["email"], "om@example.com")
        c.post("/api/auth/logout")
        self.assertIsNone(c.get("/api/auth/session").json()["user"])
        c.credentials(HTTP_X_CSRFTOKEN=c.cookies["csrftoken"].value)
        bad = c.post("/api/auth/login", {"email": "om@example.com", "password": "wrong-pass"}, format="json")
        self.assertEqual(bad.status_code, 400)
        ok = c.post("/api/auth/login", {"email": "OM@example.com", "password": "quiet-pages-42"}, format="json")
        self.assertEqual(ok.status_code, 200)

    def test_weak_password_and_duplicate_email(self):
        c = self.client_()
        r = c.post("/api/auth/signup", {"email": "x@example.com", "password": "12345678"}, format="json")
        self.assertIn("password", r.json())
        self.signup("x@example.com")
        r = self.client_().post("/api/auth/signup", {"email": "X@example.com", "password": "another-one-77"}, format="json")
        self.assertIn("email", r.json())

    def test_csrf_required(self):
        c = APIClient(enforce_csrf_checks=True)
        c.get("/api/auth/session")
        r = c.post("/api/auth/login", {"email": "a@example.com", "password": "x"}, format="json")
        self.assertEqual(r.status_code, 403)

    def test_first_account_claims_existing_books(self):
        Book.objects.create(title="Old", file=ContentFile(minimal_pdf(), "old.pdf"), page_count=1)
        c = self.signup("first@example.com")
        self.assertEqual([b["title"] for b in c.get("/api/books").json()], ["Old"])
        other = self.signup("second@example.com")
        self.assertEqual(other.get("/api/books").json(), [])


class PrivacyTests(Base):
    def test_books_and_files_are_private(self):
        owner = self.signup("owner@example.com")
        up = owner.post("/api/books", {"file": ContentFile(minimal_pdf(), "b.pdf")}, format="multipart")
        self.assertEqual(up.status_code, 201, up.content)
        bid = up.json()["id"]
        self.assertEqual(owner.get(f"/api/books/{bid}/file").status_code, 200)

        stranger = self.signup("stranger@example.com")
        for path in (f"/api/books/{bid}", f"/api/books/{bid}/file", f"/api/books/{bid}/cover"):
            self.assertEqual(stranger.get(path).status_code, 404, path)
        r = stranger.post(
            "/api/highlights",
            {"book": bid, "page": 1, "rects": [{"x": 0.1, "y": 0.1, "w": 0.2, "h": 0.02}], "text": "t", "color": "sage"},
            format="json",
        )
        self.assertEqual(r.status_code, 400)
        self.assertEqual(stranger.delete(f"/api/books/{bid}").status_code, 404)

        anon = self.client_()
        self.assertEqual(anon.get("/api/books").status_code, 403)
        self.assertEqual(anon.get(f"/api/books/{bid}/file").status_code, 403)


class GuestTests(Base):
    def test_one_pdf_per_ip(self):
        g = self.client_(ip="198.51.100.5")
        self.assertEqual(g.post("/api/guest/claim", {"sha256": sha(b"a")}, format="json").status_code, 200)
        self.assertEqual(g.post("/api/guest/claim", {"sha256": sha(b"a")}, format="json").status_code, 200)
        r = g.post("/api/guest/claim", {"sha256": sha(b"b")}, format="json")
        self.assertEqual(r.status_code, 429)
        self.assertEqual(r.json()["code"], "guest_limit")
        # A different visitor is counted separately.
        other = self.client_(ip="198.51.100.6")
        self.assertEqual(other.post("/api/guest/claim", {"sha256": sha(b"b")}, format="json").status_code, 200)

    def test_forwarded_for_is_not_trusted(self):
        g = self.client_(ip="198.51.100.7")
        g.post("/api/guest/claim", {"sha256": sha(b"a")}, format="json")
        r = g.post("/api/guest/claim", {"sha256": sha(b"b")}, format="json", HTTP_X_FORWARDED_FOR="1.2.3.4")
        self.assertEqual(r.status_code, 429)

    @override_settings(FOLIO_PROXY_SECRET="s3cret")
    def test_signed_proxy_ip_is_trusted(self):
        g = self.client_(ip="127.0.0.1")
        for i, ip in enumerate(["49.36.1.1", "49.36.1.2"]):
            r = g.post(
                "/api/guest/claim",
                {"sha256": sha(str(i).encode())},
                format="json",
                HTTP_X_FOLIO_CLIENT_IP=ip,
                HTTP_X_FOLIO_PROXY_SECRET="s3cret",
            )
            self.assertEqual(r.status_code, 200)
        forged = g.post(
            "/api/guest/claim",
            {"sha256": sha(b"z")},
            format="json",
            HTTP_X_FOLIO_CLIENT_IP="49.36.1.3",
            HTTP_X_FOLIO_PROXY_SECRET="guess",
        )
        # A wrong secret falls back to the real connection address (127.0.0.1),
        # so forged addresses can't mint new allowances: one PDF, then refused.
        self.assertEqual(forged.status_code, 200)
        again = g.post(
            "/api/guest/claim",
            {"sha256": sha(b"y")},
            format="json",
            HTTP_X_FOLIO_CLIENT_IP="49.36.1.4",
            HTTP_X_FOLIO_PROXY_SECRET="guess",
        )
        self.assertEqual(again.status_code, 429)


def google_token(email="g@example.com", verified=True, name="Gita"):
    return {"iss": "https://accounts.google.com", "aud": CLIENT_ID, "email": email, "email_verified": verified, "given_name": name}


@override_settings(FOLIO_GOOGLE_CLIENT_ID=CLIENT_ID)
class GoogleTests(Base):
    def google(self, c, info=None, error=None):
        target = "google.oauth2.id_token.verify_oauth2_token"
        with mock.patch(target, side_effect=error, return_value=info) as m:
            r = c.post("/api/auth/google", {"credential": "header.payload.sig"}, format="json")
            if not error:
                self.assertEqual(m.call_args.args[2], CLIENT_ID)  # audience is checked
        return r

    def test_session_exposes_client_id(self):
        self.assertEqual(self.client_().get("/api/auth/session").json()["google_client_id"], CLIENT_ID)

    def test_new_google_user(self):
        c = self.client_()
        r = self.google(c, google_token("New@Gmail.com"))
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["user"], {"email": "new@gmail.com", "name": "Gita"})
        u = User.objects.get(username="new@gmail.com")
        self.assertFalse(u.has_usable_password())
        self.assertEqual(c.get("/api/books").status_code, 200)

    def test_links_to_existing_password_account(self):
        self.signup("same@example.com")
        c = self.client_()
        r = self.google(c, google_token("same@example.com"))
        self.assertEqual(r.json()["user"]["email"], "same@example.com")
        self.assertEqual(User.objects.filter(username="same@example.com").count(), 1)

    def test_rejects_bad_or_unverified_tokens(self):
        self.assertEqual(self.google(self.client_(), error=ValueError("bad sig")).status_code, 400)
        self.assertEqual(self.google(self.client_(), google_token(verified=False)).status_code, 400)
        self.assertFalse(User.objects.exists())

    @override_settings(FOLIO_GOOGLE_CLIENT_ID="")
    def test_off_when_not_configured(self):
        r = self.client_().post("/api/auth/google", {"credential": "x"}, format="json")
        self.assertEqual(r.status_code, 404)


S3_STORAGES = {
    "default": {
        "BACKEND": "storages.backends.s3.S3Storage",
        "OPTIONS": {
            "bucket_name": "folio-test",
            "region_name": "us-east-1",
            "access_key": "test",
            "secret_key": "test",
            "signature_version": "s3v4",
            "addressing_style": "path",
            "default_acl": None,
            "querystring_auth": True,
            "querystring_expire": 600,
            "file_overwrite": False,
        },
    },
    "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
}


class DirectUploadTests(Base):
    """Uploads straight to an S3-compatible bucket (emulated by moto)."""

    def setUp(self):
        super().setUp()
        from moto import mock_aws

        self.aws = mock_aws()
        self.aws.start()
        import boto3

        boto3.client("s3", region_name="us-east-1").create_bucket(Bucket="folio-test")
        self.s3 = override_settings(STORAGES=S3_STORAGES, FOLIO_S3_BUCKET="folio-test", FOLIO_MAX_UPLOAD_MB=5)
        self.s3.enable()

    def tearDown(self):
        self.s3.disable()
        self.aws.stop()
        super().tearDown()

    def put(self, url, body):
        import requests

        return requests.put(url, data=body, headers={"Content-Type": "application/pdf"})

    def test_full_direct_upload(self):
        c = self.signup("d@example.com")
        self.assertEqual(c.get("/api/auth/session").json()["uploads"], "direct")
        pdf = minimal_pdf()
        start = c.post("/api/books/upload-url", {"size": len(pdf), "name": "My Book.pdf"}, format="json").json()
        self.assertEqual(self.put(start["url"], pdf).status_code, 200)
        r = c.post("/api/books", {"upload": start["token"], "name": "My Book.pdf"}, format="json")
        self.assertEqual(r.status_code, 201, r.content)
        book = r.json()
        self.assertEqual((book["title"], book["page_count"]), ("My Book", 1))
        self.assertIsNotNone(book["cover_url"])
        # Files are handed out as short-lived signed links, only to the owner.
        f = c.get(f"/api/books/{book['id']}/file")
        self.assertEqual(f.status_code, 302)
        self.assertIn("X-Amz-Signature", f["Location"])
        self.assertEqual(self.signup("e@example.com").get(f"/api/books/{book['id']}/file").status_code, 404)

    def test_token_belongs_to_one_reader(self):
        a = self.signup("a1@example.com")
        start = a.post("/api/books/upload-url", {"size": 100}, format="json").json()
        self.put(start["url"], minimal_pdf())
        b = self.signup("b1@example.com")
        self.assertEqual(b.post("/api/books", {"upload": start["token"]}, format="json").status_code, 403)
        self.assertEqual(b.post("/api/books", {"upload": "forged"}, format="json").status_code, 400)

    def test_rejects_non_pdf_and_oversize(self):
        c = self.signup("n@example.com")
        start = c.post("/api/books/upload-url", {"size": 10}, format="json").json()
        self.put(start["url"], b"<html>not a pdf</html>")
        r = c.post("/api/books", {"upload": start["token"]}, format="json")
        self.assertEqual(r.status_code, 400)
        from django.core.files.storage import default_storage

        self.assertFalse(default_storage.exists(signing.loads(start["token"], salt="folio.direct-upload")["key"]))
        big = c.post("/api/books/upload-url", {"size": 6 * 1024 * 1024}, format="json")
        self.assertEqual(big.status_code, 400)

    def test_missing_upload_is_reported(self):
        c = self.signup("m@example.com")
        start = c.post("/api/books/upload-url", {"size": 10}, format="json").json()
        r = c.post("/api/books", {"upload": start["token"]}, format="json")
        self.assertEqual(r.status_code, 400)


class StorageCorsCommandTests(DirectUploadTests):
    @override_settings(CSRF_TRUSTED_ORIGINS=["https://folio-om.vercel.app", "http://localhost:3000"])
    def test_sets_rule_for_https_origins(self):
        import boto3
        from django.core.management import call_command

        call_command("set_storage_cors", stdout=io.StringIO())
        rules = boto3.client("s3", region_name="us-east-1").get_bucket_cors(Bucket="folio-test")["CORSRules"]
        self.assertEqual(rules[0]["AllowedOrigins"], ["https://folio-om.vercel.app"])
        self.assertEqual(sorted(rules[0]["AllowedMethods"]), ["GET", "HEAD", "PUT"])


@override_settings(FOLIO_PROXY_SECRET="s3cret", CSRF_TRUSTED_ORIGINS=[], ALLOWED_HOSTS=["folio-api.onrender.com"])
class ProxyOriginTests(Base):
    """As on the live site: browser on vercel.app, Django on onrender.com."""

    SITE = "https://folio-om.vercel.app"

    def post_signup(self, **headers):
        c = APIClient(enforce_csrf_checks=True)
        c.get("/api/auth/session", secure=True, HTTP_HOST="folio-api.onrender.com")
        return c.post("/api/auth/signup", {"email": "p@example.com", "password": "quiet-pages-42"}, format="json",
                      secure=True, HTTP_HOST="folio-api.onrender.com", HTTP_ORIGIN=self.SITE,
                      HTTP_X_CSRFTOKEN=c.cookies["csrftoken"].value, **headers)

    def test_untrusted_origin_gets_clear_json_error(self):
        r = self.post_signup()
        self.assertEqual(r.status_code, 403)
        self.assertEqual(r.json()["code"], "csrf")

    def test_site_vouched_for_by_proxy_is_accepted(self):
        r = self.post_signup(HTTP_X_FOLIO_PROXY_SECRET="s3cret", HTTP_X_FOLIO_SITE=self.SITE)
        self.assertEqual(r.status_code, 201, r.content)

    def test_other_site_or_bad_secret_rejected(self):
        self.assertEqual(self.post_signup(HTTP_X_FOLIO_PROXY_SECRET="s3cret",
                                          HTTP_X_FOLIO_SITE="https://evil.vercel.app").status_code, 403)
        self.assertEqual(self.post_signup(HTTP_X_FOLIO_PROXY_SECRET="nope",
                                          HTTP_X_FOLIO_SITE=self.SITE).status_code, 403)


class DeleteAccountTests(Base):
    def test_delete_account_removes_everything(self):
        c = self.signup("bye@example.com")
        up = c.post("/api/books", {"file": ContentFile(minimal_pdf(), "b.pdf")}, format="multipart").json()
        book = Book.objects.get(pk=up["id"])
        paths = [book.file.path, book.cover.path]
        self.assertEqual(c.post("/api/auth/delete", {"confirm": "wrong@example.com"}, format="json").status_code, 400)
        self.assertEqual(c.post("/api/auth/delete", {"confirm": "Bye@Example.com"}, format="json").status_code, 204)
        self.assertFalse(User.objects.filter(username="bye@example.com").exists())
        self.assertFalse(Book.objects.exists())
        import os

        self.assertFalse(any(os.path.exists(p) for p in paths))
        self.assertIsNone(c.get("/api/auth/session").json()["user"])


class SessionInfoTests(Base):
    @override_settings(FOLIO_TTS_ENABLED=False)
    def test_read_aloud_off(self):
        s = self.client_().get("/api/auth/session").json()
        self.assertFalse(s["read_aloud"])
        self.assertEqual(s["uploads"], "server")
