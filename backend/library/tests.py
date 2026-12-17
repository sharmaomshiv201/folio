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


def minimal_epub(title="The Quiet Library", author="A. Reader", cover=True, valid=True):
    """A small but real EPUB 3: two chapters and a cover image."""
    import zipfile

    from PIL import Image

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        if valid:
            z.writestr("META-INF/container.xml", """<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>""")
        items = '<item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>'
        items += '<item id="c2" href="text/c2.xhtml" media-type="application/xhtml+xml"/>'
        if cover:
            items += '<item id="cov" href="img/cover.png" media-type="image/png" properties="cover-image"/>'
            img = io.BytesIO()
            Image.new("RGB", (300, 450), (180, 90, 40)).save(img, format="PNG")
            z.writestr("OEBPS/img/cover.png", img.getvalue())
        z.writestr("OEBPS/content.opf", f"""<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">x</dc:identifier>
<dc:title>{title}</dc:title><dc:creator>{author}</dc:creator><dc:language>en</dc:language></metadata>
<manifest>{items}</manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>""")
        for n in ("c1.xhtml", "text/c2.xhtml"):
            z.writestr(f"OEBPS/{n}", "<html xmlns='http://www.w3.org/1999/xhtml'><body><p>It was a quiet morning.</p></body></html>")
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


class EpubTests(Base):
    def upload(self, c, data, name="book.epub"):
        from django.core.files.uploadedfile import SimpleUploadedFile

        return c.post("/api/books", {"file": SimpleUploadedFile(name, data, content_type="application/epub+zip")}, format="multipart")

    def test_epub_upload_reads_title_author_cover(self):
        c = self.signup()
        r = self.upload(c, minimal_epub())
        self.assertEqual(r.status_code, 201, r.content)
        b = r.json()
        self.assertEqual((b["format"], b["title"], b["author"], b["page_count"]), ("epub", "The Quiet Library", "A. Reader", 2))
        self.assertIsNotNone(b["cover_url"])
        f = c.get(b["file_url"])
        self.assertEqual(f["Content-Type"], "application/epub+zip")
        self.assertEqual(b"".join(f.streaming_content)[:4], b"PK\x03\x04")
        self.assertTrue(Book.objects.get(pk=b["id"]).file.name.endswith(".epub"))

    def test_epub_without_cover_or_title_uses_file_name(self):
        c = self.signup()
        b = self.upload(c, minimal_epub(title="", cover=False), name="moby_dick.epub").json()
        self.assertEqual(b["title"], "Moby dick")
        self.assertIsNone(b["cover_url"])

    def test_plain_zip_is_refused(self):
        c = self.signup()
        r = self.upload(c, minimal_epub(valid=False))
        self.assertEqual(r.status_code, 400)
        self.assertIn("PDF or EPUB", r.json()["file"][0])

    def test_position_and_highlights(self):
        c = self.signup()
        b = self.upload(c, minimal_epub()).json()
        cfi = "epubcfi(/6/4!/4/2/1:0)"
        r = c.patch(f"/api/books/{b['id']}", {"location": cfi, "progress": 0.42}, format="json")
        self.assertEqual((r.json()["location"], r.json()["progress"]), (cfi, 0.42))
        self.assertIsNotNone(r.json()["last_opened_at"])
        bad = c.patch(f"/api/books/{b['id']}", {"progress": 1.5}, format="json")
        self.assertEqual(bad.status_code, 400)
        no_anchor = c.post("/api/highlights", {"book": b["id"], "page": 1, "text": "quiet", "color": "sage"}, format="json")
        self.assertEqual(no_anchor.status_code, 400)
        h = c.post("/api/highlights", {"book": b["id"], "page": 2, "anchor": "epubcfi(/6/4!/4/2,/1:0,/1:5)",
                                       "text": "quiet", "color": "sage"}, format="json")
        self.assertEqual(h.status_code, 201, h.content)
        self.assertEqual(h.json()["rects"], [])

    def test_pdf_highlight_still_needs_rects(self):
        c = self.signup()
        from django.core.files.uploadedfile import SimpleUploadedFile

        b = c.post("/api/books", {"file": SimpleUploadedFile("a.pdf", minimal_pdf(), content_type="application/pdf")},
                   format="multipart").json()
        self.assertEqual(b["format"], "pdf")
        r = c.post("/api/highlights", {"book": b["id"], "page": 1, "text": "x", "color": "sage"}, format="json")
        self.assertEqual(r.status_code, 400)


class DirectEpubUploadTests(DirectUploadTests):
    def test_direct_epub_upload(self):
        import requests

        c = self.signup("e@example.com")
        epub = minimal_epub()
        start = c.post("/api/books/upload-url", {"size": len(epub), "name": "q.epub", "kind": "epub"}, format="json").json()
        self.assertEqual(start["headers"]["Content-Type"], "application/epub+zip")
        put = requests.put(start["url"], data=epub, headers=start["headers"])
        self.assertEqual(put.status_code, 200)
        b = c.post("/api/books", {"upload": start["token"], "name": "q.epub"}, format="json")
        self.assertEqual(b.status_code, 201, b.content)
        self.assertEqual((b.json()["format"], b.json()["title"]), ("epub", "The Quiet Library"))


class FakeResponse:
    def __init__(self, status=200, data=None, body=b"", url=""):
        self.status_code, self._data, self.body, self.url = status, data, body, url

    def json(self):
        return self._data

    def raise_for_status(self):
        import requests

        if self.status_code >= 400:
            raise requests.HTTPError(str(self.status_code))

    def iter_content(self, n):
        for i in range(0, len(self.body), n):
            yield self.body[i : i + n]

    def _with_content(self):
        self.content = self.body
        return self

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def catalogue_csv(extra_rows=1200):
    import csv
    import gzip

    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["Text#", "Type", "Issued", "Title", "Language", "Authors", "Subjects", "LoCC", "Bookshelves"])
    w.writerow([1342, "Text", "1998-06-01", "Pride and Prejudice", "en", "Austen, Jane, 1775-1817", "", "", ""])
    w.writerow([84, "Text", "1993-10-01", "Frankenstein; Or, The Modern Prometheus", "en", "Shelley, Mary Wollstonecraft, 1797-1851", "", "", ""])
    w.writerow([158, "Text", "1994-08-01", "Emma", "en", "Austen, Jane, 1775-1817", "", "", ""])
    w.writerow([9999, "Sound", "2005-01-01", "An audio book", "en", "Reader, A.", "", "", ""])
    w.writerow([4242, "Text", "2001-01-01", "Persuasion and Other Tales", "en", "Doe, Jane [Editor]; Roe, Richard, 1800-1870", "", "", ""])
    for i in range(extra_rows):
        w.writerow([100000 + i, "Text", "2010-01-01", f"Filler volume {i}", "en", "Somebody, Some", "", "", ""])
    return gzip.compress(buf.getvalue().encode())


@override_settings(FOLIO_CLASSICS_AUTOLOAD=False)
class ClassicsTests(Base):
    def setUp(self):
        super().setUp()
        self.calls = []
        self.epub = minimal_epub(title="Pride and Prejudice (file title)", author="Someone Else")

    def fake(self, url, params=None, headers=None, timeout=None, stream=False):
        self.calls.append(url)
        if url.endswith("pg_catalog.csv.gz"):
            return FakeResponse(body=catalogue_csv())._with_content()
        if url == "https://www.gutenberg.org/ebooks/1342.epub3.images":
            return FakeResponse(body=self.epub, url="https://www.gutenberg.org/cache/epub/1342/pg1342-images-3.epub")
        if url == "https://www.gutenberg.org/ebooks/84.epub3.images":
            return FakeResponse(body=b"<html>not a book</html>", url="https://evil.example.com/x")
        return FakeResponse(status=404)

    def load(self):
        from unittest import mock

        from library import classics

        with mock.patch("library.classics.requests.get", side_effect=self.fake):
            return classics.load_catalogue(force=True)

    def test_catalogue_loads_and_search_is_local(self):
        from unittest import mock

        self.assertGreater(self.load(), 1000)
        self.calls.clear()
        c = APIClient()
        with mock.patch("library.classics.requests.get", side_effect=self.fake):
            r = c.get("/api/classics", {"search": "austen"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual([b["title"] for b in r.json()["results"]], ["Pride and Prejudice", "Emma"])
        self.assertEqual(r.json()["results"][0]["author"], "Jane Austen")
        self.assertEqual(self.calls, [])  # nothing fetched to search
        both = c.get("/api/classics", {"search": "persuasion roe"}).json()["results"]
        self.assertEqual(both[0]["author"], "Jane Doe, Richard Roe")
        self.assertNotIn("An audio book", str(c.get("/api/classics", {"search": "audio"}).json()))

    def test_popular_shelf_before_and_after_catalogue(self):
        before = APIClient().get("/api/classics").json()
        self.assertEqual(before["results"][0]["title"], "Pride and Prejudice")
        self.assertTrue(before["results"][0]["cover"].startswith("https://www.gutenberg.org/"))
        self.load()
        after = APIClient().get("/api/classics").json()["results"]
        self.assertEqual([b["id"] for b in after[:2]], [1342, 84])

    def test_weekly_refresh_only(self):
        from unittest import mock

        from library import classics

        self.load()
        with mock.patch("library.classics.requests.get", side_effect=self.fake):
            self.assertEqual(classics.load_catalogue(), 0)

    def test_add_to_library_once(self):
        from unittest import mock

        self.load()
        c = self.signup()
        with mock.patch("library.classics.requests.get", side_effect=self.fake):
            r = c.post("/api/classics/1342/add")
            again = c.post("/api/classics/1342/add")
        self.assertEqual(r.status_code, 201, r.content)
        b = r.json()
        self.assertEqual((b["format"], b["title"], b["author"], b["source"]), ("epub", "Pride and Prejudice", "Jane Austen", "gutenberg:1342"))
        self.assertIsNotNone(b["cover_url"])
        self.assertEqual(again.json()["id"], b["id"])
        self.assertEqual(sum(1 for u in self.calls if "/ebooks/" in u), 1)

    def test_add_needs_an_account(self):
        self.assertIn(APIClient(enforce_csrf_checks=True).post("/api/classics/1342/add").status_code, (401, 403))

    def test_refuses_files_from_elsewhere(self):
        from unittest import mock

        c = self.signup()
        with mock.patch("library.classics.requests.get", side_effect=self.fake):
            r = c.post("/api/classics/84/add")
        self.assertEqual(r.status_code, 503)
        self.assertFalse(Book.objects.filter(source="gutenberg:84").exists())

    def test_unknown_book_once_catalogue_is_loaded(self):
        self.load()
        c = self.signup()
        self.assertEqual(c.post("/api/classics/7777777/add").status_code, 400)

    def test_first_search_fetches_the_catalogue_in_the_background(self):
        from unittest import mock

        from library import classics

        with override_settings(FOLIO_CLASSICS_AUTOLOAD=True), mock.patch("library.classics.requests.get", side_effect=self.fake):
            with mock.patch("library.classics.threading.Thread") as T:
                T.side_effect = lambda target, **kw: mock.Mock(start=target)
                r = APIClient().get("/api/classics")
        self.assertEqual(r.status_code, 200)
        self.assertTrue(classics.catalogue_ready())

    def test_guest_gets_the_file(self):
        from unittest import mock

        with mock.patch("library.classics.requests.get", side_effect=self.fake):
            r = APIClient().get("/api/classics/1342/file")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r["Content-Type"], "application/epub+zip")
        self.assertEqual(r.content[:4], b"PK\x03\x04")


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
