import contextlib
import shutil
import tempfile
import uuid

from django.conf import settings
from django.core import signing
from django.core.files.base import ContentFile
from django.core.files.storage import default_storage
from django.db import transaction
from django.db.models import Count
from django.http import FileResponse, Http404, HttpResponse, HttpResponseRedirect, JsonResponse
from rest_framework import parsers, renderers, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from . import classics, tts
from .accounts import ClientIpThrottle

from .models import Book, Highlight
from .epub import is_epub, looks_like_epub, read_epub
from .pdf import read_metadata, render_cover
from .serializers import BookSerializer, HighlightSerializer


class PassthroughRenderer(renderers.BaseRenderer):
    """Lets file downloads through DRF's content negotiation untouched."""

    media_type = "*/*"
    format = None

    def render(self, data, accepted_media_type=None, renderer_context=None):
        return data


UPLOAD_SALT = "folio.direct-upload"
CONTENT_TYPE = {Book.Format.PDF: "application/pdf", Book.Format.EPUB: "application/epub+zip"}


def too_big() -> str:
    return f"Books can be up to {settings.FOLIO_MAX_UPLOAD_MB} MB."


def sniff(path: str) -> str | None:
    """'pdf', 'epub', or None for anything else."""
    with open(path, "rb") as f:
        head = f.read(5)
    if head == b"%PDF-":
        return Book.Format.PDF
    if looks_like_epub(head) and is_epub(path):
        return Book.Format.EPUB
    return None


def direct_uploads() -> bool:
    """Browsers upload straight to the bucket when one is configured."""
    return bool(settings.FOLIO_S3_BUCKET)


def has_local_path(field) -> bool:
    try:
        field.path
        return True
    except (NotImplementedError, ValueError):
        return False


@contextlib.contextmanager
def local_copy(field):
    """A path on disk for a stored file (downloaded to a temp file when it lives in a bucket)."""
    if has_local_path(field):
        yield field.path
        return
    with tempfile.NamedTemporaryFile() as tmp:
        with field.storage.open(field.name, "rb") as src:
            shutil.copyfileobj(src, tmp, length=1024 * 1024)
        tmp.flush()
        yield tmp.name


def health(request):
    return JsonResponse({"ok": True})


def describe(book, original_name, keep_title):
    """Title, author, length and cover, read from the book itself."""
    with local_copy(book.file) as path:
        if book.format == Book.Format.EPUB:
            meta = read_epub(path, original_name)
            cover = meta["cover"]
        else:
            meta = read_metadata(path, original_name)
            cover = render_cover(path)
    if not keep_title:
        book.title = meta["title"]
    book.author = book.author or meta["author"]
    book.page_count = meta["page_count"]
    with transaction.atomic():
        book.save()
        if cover:
            book.cover.save("cover.jpg", ContentFile(cover), save=True)


class BookViewSet(viewsets.ModelViewSet):
    """Signed-in readers see and change only their own books."""

    serializer_class = BookSerializer
    parser_classes = [parsers.JSONParser, parsers.MultiPartParser, parsers.FormParser]
    http_method_names = ["get", "post", "patch", "delete", "head", "options"]

    def get_queryset(self):
        return Book.objects.filter(owner=self.request.user).annotate(highlight_count=Count("highlights"))

    def _send(self, field, content_type):
        if not field:
            raise Http404
        if not has_local_path(field):
            # In a bucket: hand the browser a signed link that expires in minutes.
            resp = HttpResponseRedirect(field.url)
            resp["Cache-Control"] = "private, max-age=240"
            return resp
        resp = FileResponse(field.open("rb"), content_type=content_type)
        resp["Cache-Control"] = "private, max-age=3600"
        return resp

    @action(detail=False, methods=["post"], url_path="upload-url")
    def upload_url(self, request):
        """Step 1 of a direct upload: a one-time signed link to PUT the book to."""
        if not direct_uploads():
            return Response({"detail": "Direct uploads aren't enabled here."}, status=404)
        size = int(request.data.get("size") or 0)
        if size <= 0:
            return Response({"detail": "That file is empty."}, status=400)
        if size > settings.FOLIO_MAX_UPLOAD_MB * 1024 * 1024:
            return Response({"detail": too_big()}, status=400)
        kind = Book.Format.EPUB if request.data.get("kind") == "epub" else Book.Format.PDF
        key = f"books/{uuid.uuid4().hex}.{kind}"
        client = default_storage.connection.meta.client
        url = client.generate_presigned_url(
            "put_object",
            Params={"Bucket": settings.FOLIO_S3_BUCKET, "Key": key, "ContentType": CONTENT_TYPE[kind]},
            ExpiresIn=900,
        )
        # The token ties this key to this reader, so nobody can claim someone else's upload.
        token = signing.dumps({"key": key, "uid": request.user.id, "size": size}, salt=UPLOAD_SALT)
        return Response({"url": url, "token": token, "headers": {"Content-Type": CONTENT_TYPE[kind]}})

    def create(self, request, *args, **kwargs):
        if "upload" in request.data:
            return self._finish_direct_upload(request)
        upload = request.data.get("file")
        if upload is not None and getattr(upload, "size", 0) > settings.FOLIO_MAX_UPLOAD_MB * 1024 * 1024:
            return Response({"file": [too_big()]}, status=400)
        return super().create(request, *args, **kwargs)

    def _finish_direct_upload(self, request):
        """Step 2: the book is in the bucket; check it and add it to the library."""
        try:
            data = signing.loads(request.data.get("upload", ""), salt=UPLOAD_SALT, max_age=3600)
        except signing.BadSignature:
            return Response({"detail": "That upload link is invalid or expired. Please try again."}, status=400)
        if data.get("uid") != request.user.id:
            return Response({"detail": "That upload belongs to someone else."}, status=403)
        key = data["key"]
        if not default_storage.exists(key):
            return Response({"detail": "The file didn't finish uploading. Please try again."}, status=400)
        if default_storage.size(key) > settings.FOLIO_MAX_UPLOAD_MB * 1024 * 1024:
            default_storage.delete(key)
            return Response({"detail": too_big()}, status=400)
        if Book.objects.filter(file=key).exists():
            return Response({"detail": "That upload was already added."}, status=400)
        title = str(request.data.get("title") or "").strip()[:300]
        book = Book(owner=request.user, title=title or "Untitled")
        book.file.name = key
        with local_copy(book.file) as path:
            kind = sniff(path)
        if kind is None:
            default_storage.delete(key)
            return Response({"file": ["That file isn't a PDF or EPUB book."]}, status=400)
        book.format = kind
        self._describe(book, original_name=str(request.data.get("name") or f"book.{kind}"), keep_title=bool(title))
        out = self.get_serializer(Book.objects.annotate(highlight_count=Count("highlights")).get(pk=book.pk))
        return Response(out.data, status=status.HTTP_201_CREATED)

    def _describe(self, book, original_name, keep_title):
        describe(book, original_name, keep_title)

    @action(detail=True, methods=["get"], renderer_classes=[PassthroughRenderer])
    def file(self, request, pk=None):
        book = self.get_object()
        return self._send(book.file, CONTENT_TYPE.get(book.format, "application/octet-stream"))

    @action(detail=True, methods=["get"], renderer_classes=[PassthroughRenderer])
    def cover(self, request, pk=None):
        return self._send(self.get_object().cover, "image/jpeg")

    def perform_create(self, serializer):
        upload = serializer.validated_data["file"]
        title = serializer.validated_data.get("title")
        kind = getattr(upload, "folio_format", Book.Format.PDF)
        book = serializer.save(owner=self.request.user, title=title or "Untitled", format=kind)
        self._describe(book, original_name=upload.name, keep_title=bool(title))

    def perform_destroy(self, instance):
        files = [instance.file, instance.cover]
        instance.delete()
        for f in files:
            if f:
                f.delete(save=False)


class HighlightViewSet(viewsets.ModelViewSet):
    serializer_class = HighlightSerializer
    http_method_names = ["get", "post", "patch", "delete", "head", "options"]

    def get_queryset(self):
        qs = Highlight.objects.filter(book__owner=self.request.user)
        book = self.request.query_params.get("book")
        if book:
            qs = qs.filter(book_id=book)
        return qs


class SpeechRequest(serializers.Serializer):
    text = serializers.CharField(max_length=tts.MAX_CHARS, trim_whitespace=True)
    voice = serializers.ChoiceField(choices=list(tts.VOICES))
    speed = serializers.FloatField(min_value=tts.MIN_SPEED, max_value=tts.MAX_SPEED, default=1.0)


class SpeechView(APIView):
    """GET: is the voice model ready. POST {text, voice, speed}: a WAV clip."""

    permission_classes = [AllowAny]  # guests can listen to their in-browser book too

    def get(self, request):
        return Response(tts.status())

    def post(self, request):
        req = SpeechRequest(data=request.data)
        req.is_valid(raise_exception=True)
        state = tts.status()
        if not state["ready"]:
            return Response({"detail": state["reason"]}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
        speed = round(req.validated_data["speed"] * 20) / 20  # 0.05 steps keep the cache useful
        try:
            audio = tts.synthesize(req.validated_data["text"], req.validated_data["voice"], speed)
        except Exception as exc:  # noqa: BLE001
            return Response({"detail": f"Couldn't read that aloud: {exc}"}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)
        resp = HttpResponse(audio, content_type="audio/wav")
        resp["Cache-Control"] = "private, max-age=86400"
        return resp


# ---- Free classics (Project Gutenberg) --------------------------------------

UNAVAILABLE = "The free library isn't reachable right now. Try again in a minute."


class ClassicsSearchView(APIView):
    """Search Gutenberg's free books (or list the most read). Open to everyone."""

    permission_classes = [AllowAny]
    throttle_classes = [ClientIpThrottle]
    throttle_scope = "classics"

    def get(self, request):
        try:
            page = int(request.query_params.get("page", 1))
        except ValueError:
            page = 1
        try:
            return Response(classics.search(request.query_params.get("search", ""), page))
        except classics.Unavailable:
            return Response({"detail": UNAVAILABLE}, status=503)


class ClassicAddView(APIView):
    """Fetch a free book from Gutenberg straight into the reader's library."""

    def post(self, request, gid: int):
        source = f"gutenberg:{gid}"
        mine = Book.objects.annotate(highlight_count=Count("highlights"))
        existing = mine.filter(owner=request.user, source=source).first()
        if existing:
            return Response(BookSerializer(existing, context={"request": request}).data)
        try:
            card = classics.book(gid)
            data = classics.download(card)
        except LookupError as exc:
            return Response({"detail": str(exc)}, status=400)
        except classics.Unavailable:
            return Response({"detail": UNAVAILABLE}, status=503)
        book = Book(owner=request.user, format=Book.Format.EPUB, title=card["title"], author=card["author"], source=source)
        book.file.save(f"{gid}.epub", ContentFile(data), save=False)
        try:
            describe(book, f"{gid}.epub", keep_title=True)
        except Exception:
            book.file.delete(save=False)
            raise
        return Response(BookSerializer(mine.get(pk=book.pk), context={"request": request}).data, status=201)


class ClassicFileView(APIView):
    """A free book's EPUB, for guests whose books live in their own browser."""

    permission_classes = [AllowAny]
    throttle_classes = [ClientIpThrottle]
    throttle_scope = "guest"

    def get(self, request, gid: int):
        try:
            card = classics.book(gid)
            data = classics.download(card)
        except LookupError as exc:
            return Response({"detail": str(exc)}, status=400)
        except classics.Unavailable:
            return Response({"detail": UNAVAILABLE}, status=503)
        resp = HttpResponse(data, content_type="application/epub+zip")
        safe = "".join(ch for ch in card["title"] if ch.isalnum() or ch in " -_")[:80].strip() or "book"
        resp["Content-Disposition"] = f'attachment; filename="{safe}.epub"'
        resp["X-Folio-Title"] = card["title"].encode("ascii", "ignore").decode()[:200]
        return resp
