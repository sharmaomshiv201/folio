# Folio

A personal PDF reader that feels like a book. Upload a PDF, open it as a two-page spread on paper, turn pages, highlight passages, and pick up exactly where you left off.

- **Frontend:** Next.js 16 (App Router, TypeScript), react-pdf / pdf.js
- **Backend:** Django 5 + Django REST Framework, SQLite
- **PDF processing:** pypdf (title, author, page count), pypdfium2 (cover thumbnails)

## Run it

**One step (macOS):** double-click `start.command` in Finder, or run `zsh start.command`. The first run installs Python and Node packages (and Python/Node themselves via Homebrew if missing), then it starts both servers and opens http://localhost:3000. Close the window or press Ctrl+C to stop. Logs go to `.logs/`.

**Manual:**

You need Python 3.11+ and Node 20+. Two terminals.

**1. Backend (port 8000)**

```bash
cd backend
python -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements.txt
python manage.py migrate
python manage.py runserver 127.0.0.1:8000
```

**2. Frontend (port 3000)**

```bash
cd frontend
npm install                        # also copies the pdf.js worker into public/
npm run dev
```

Open http://localhost:3000 and drop a PDF anywhere on the page.

For a faster everyday setup, use `npm run build && npm start` instead of `npm run dev`.

## Reading

| Action | How |
|---|---|
| Turn page | `←` `→`, `Space` / `Shift+Space`, click or tap the outer margins, swipe on mobile |
| Jump | Drag the slider at the bottom, `Home`, `End` |
| Highlight | Select text, pick a colour (or press `1` to `4`) |
| Edit a highlight | Click it to recolour, copy, or remove |
| Highlights list | `H` (export to Markdown from the panel) |
| Zoom | `+` / `-` (or ⌘+ / ⌘−), pinch on trackpad or touch, `0` back to fit; the −/+ control in the top bar. Pages re-render at each size, so text stays sharp |
| Theme | `T` cycles Paper, Sepia, Night |
| Full screen | `F` |
| Spread / single page | Button in the top bar (spread shows automatically on wide screens) |

The toolbar fades away after a couple of seconds of stillness; move the mouse to bring it back. Your page is saved automatically, and the library's "Continue reading" picks it up.

## How it fits together

```
browser ──► Next.js :3000 ──(rewrites /api, /media)──► Django :8000
                                                      ├── SQLite (books, highlights)
                                                      └── media/ (PDFs, covers)
```

The browser only talks to Next.js, so there's no CORS setup. Highlights are stored as rectangles normalised to the page box (0 to 1), which keeps them aligned at any screen size or zoom.

### API

| Method | Path | Purpose |
|---|---|---|
| GET / POST | `/api/books` | List books / upload a PDF (multipart `file`) |
| GET / PATCH / DELETE | `/api/books/:id` | Read, save `last_page`, rename, remove (deletes files too) |
| GET | `/api/highlights?book=:id` | Highlights for a book |
| POST | `/api/highlights` | `{book, page, rects, text, color}` |
| PATCH / DELETE | `/api/highlights/:id` | Recolour, add a note, remove |

## Notes

- This is built for local, single-user use: the API has no authentication. Don't expose port 8000 publicly as-is.
- Scanned PDFs without a text layer display fine, but text can't be selected or highlighted (OCR them first, e.g. with `ocrmypdf`).
- Uploads up to 500 MB pass through the Next.js proxy (`experimental.proxyClientMaxBodySize` in `next.config.ts`).
- Set `FOLIO_API_ORIGIN` if Django runs somewhere other than `http://127.0.0.1:8000`.
