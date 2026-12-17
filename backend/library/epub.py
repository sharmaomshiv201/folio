"""EPUB helpers: recognising the file, reading its title and author, and its cover."""
import io
import logging
import posixpath
import re
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

from PIL import Image

log = logging.getLogger(__name__)

NS = {
    "c": "urn:oasis:names:tc:opendocument:xmlns:container",
    "opf": "http://www.idpf.org/2007/opf",
    "dc": "http://purl.org/dc/elements/1.1/",
}
MAX_XML = 4 * 1024 * 1024  # an OPF file is a few KB; refuse anything absurd
MAX_COVER = 20 * 1024 * 1024


def looks_like_epub(head: bytes) -> bool:
    """EPUBs are zip files whose first entry is the word 'mimetype'."""
    return head[:4] == b"PK\x03\x04"


def is_epub(path: str) -> bool:
    try:
        with zipfile.ZipFile(path) as z:
            names = set(z.namelist())
            if "META-INF/container.xml" not in names:
                return False
            if "mimetype" in names:
                info = z.getinfo("mimetype")
                if info.file_size < 100 and z.read("mimetype").strip() != b"application/epub+zip":
                    return False
            return _opf_path(z) is not None
    except (zipfile.BadZipFile, OSError, KeyError, ET.ParseError):
        return False


def _read(z: zipfile.ZipFile, name: str, limit: int) -> bytes:
    info = z.getinfo(name)
    if info.file_size > limit:
        raise ValueError(f"{name} is too large")
    return z.read(name)


def _opf_path(z: zipfile.ZipFile) -> str | None:
    root = ET.fromstring(_read(z, "META-INF/container.xml", MAX_XML))
    el = root.find(".//c:rootfile", NS)
    path = el.get("full-path") if el is not None else None
    return path if path and path in z.namelist() else None


def _title_from_filename(name: str) -> str:
    stem = re.sub(r"[_\-.]+", " ", Path(name).stem).strip()
    return stem[:1].upper() + stem[1:] if stem else "Untitled"


def read_epub(path: str, original_name: str) -> dict:
    """Title, author, number of sections, and the cover as JPEG bytes (or None)."""
    title, author, sections, cover = "", "", 0, None
    try:
        with zipfile.ZipFile(path) as z:
            opf_path = _opf_path(z)
            opf = ET.fromstring(_read(z, opf_path, MAX_XML))
            meta = opf.find("opf:metadata", NS)
            if meta is not None:
                t = meta.find("dc:title", NS)
                a = meta.find("dc:creator", NS)
                title = " ".join((t.text or "").split()) if t is not None else ""
                author = " ".join((a.text or "").split()) if a is not None else ""
            spine = opf.find("opf:spine", NS)
            sections = len(spine.findall("opf:itemref", NS)) if spine is not None else 0
            cover = _cover(z, opf, posixpath.dirname(opf_path))
    except Exception:  # noqa: BLE001 - odd metadata shouldn't block the upload
        log.exception("EPUB metadata read failed")
    if not title or len(title) < 2:
        title = _title_from_filename(original_name)
    return {"title": title[:300], "author": author[:300], "page_count": sections, "cover": cover}


def _cover(z: zipfile.ZipFile, opf, base: str) -> bytes | None:
    manifest = opf.find("opf:manifest", NS)
    if manifest is None:
        return None
    items = manifest.findall("opf:item", NS)
    images = [i for i in items if (i.get("media-type") or "").startswith("image/")]
    chosen = next((i for i in images if "cover-image" in (i.get("properties") or "").split()), None)
    if chosen is None:  # EPUB 2: <meta name="cover" content="item-id"/>
        meta = opf.find("opf:metadata/opf:meta[@name='cover']", NS)
        cover_id = meta.get("content") if meta is not None else None
        chosen = next((i for i in images if i.get("id") == cover_id), None)
    if chosen is None:
        chosen = next((i for i in images if "cover" in (i.get("id", "") + i.get("href", "")).lower()), None)
    if chosen is None:
        return None
    name = posixpath.normpath(posixpath.join(base, chosen.get("href", "")))
    try:
        data = _read(z, name, MAX_COVER)
        image = Image.open(io.BytesIO(data))
        image.thumbnail((520, 780 * 2))
        if image.width < 520:
            image = image.resize((520, round(image.height * 520 / image.width)))
        buf = io.BytesIO()
        image.convert("RGB").save(buf, format="JPEG", quality=86, optimize=True)
        return buf.getvalue()
    except Exception:  # noqa: BLE001
        log.exception("EPUB cover read failed")
        return None
