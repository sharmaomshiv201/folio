"""PDF helpers: metadata extraction and cover rendering."""
import io
import logging
import re
from pathlib import Path

import pypdfium2 as pdfium
from pypdf import PdfReader

log = logging.getLogger(__name__)


def _title_from_filename(name: str) -> str:
    stem = Path(name).stem
    stem = re.sub(r"[_\-.]+", " ", stem).strip()
    return stem[:1].upper() + stem[1:] if stem else "Untitled"


def read_metadata(path: str, original_name: str) -> dict:
    title, author, pages = "", "", 0
    try:
        reader = PdfReader(path)
        pages = len(reader.pages)
        meta = reader.metadata or {}
        title = (meta.get("/Title") or "").strip()
        author = (meta.get("/Author") or "").strip()
    except Exception:  # noqa: BLE001 - a bad header shouldn't block upload
        log.exception("Metadata read failed")
    # Many PDFs carry junk titles like "Microsoft Word - draft.docx".
    if not title or len(title) < 2 or re.search(r"\.(docx?|pdf|indd|tex)$", title, re.I):
        title = _title_from_filename(original_name)
    if not pages:
        try:
            pages = len(pdfium.PdfDocument(path))
        except Exception:  # noqa: BLE001
            pages = 0
    return {"title": title[:300], "author": author[:300], "page_count": pages}


def render_cover(path: str, width: int = 520) -> bytes | None:
    try:
        pdf = pdfium.PdfDocument(path)
        page = pdf[0]
        w, _ = page.get_size()
        image = page.render(scale=width / w).to_pil().convert("RGB")
        buf = io.BytesIO()
        image.save(buf, format="JPEG", quality=86, optimize=True)
        page.close()
        pdf.close()
        return buf.getvalue()
    except Exception:  # noqa: BLE001
        log.exception("Cover render failed")
        return None
