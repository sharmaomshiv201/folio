# Folio

A personal reader that feels like a book. Upload a PDF or EPUB, open it as a two-page spread on paper, turn pages, highlight passages, listen to it read aloud, and pick up exactly where you left off.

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
| Read aloud | Headphones button or `L` to play/pause; pick Female or Male, drag the speed slider (0.5× to 2×, tap the value for 1.0×) or use `[` `]`. Select text and press the speaker to start from there |
| Spread / single page | Button in the top bar (spread shows automatically on wide screens) |

The toolbar fades away after a couple of seconds of stillness; move the mouse to bring it back. Your page is saved automatically, and the library's "Continue reading" picks it up.

## Accounts and guests

- **Guests** (signed out) can open one PDF. It is stored only in their browser (IndexedDB) with its highlights and reading position, never uploaded, and is gone if browser data is cleared.
- The server enforces the guest allowance per IP: `FOLIO_GUEST_PDF_LIMIT` PDFs (default 1) per `FOLIO_GUEST_WINDOW_HOURS` (default 24; `0` means forever). Only a salted hash of the IP is stored. Re-opening the same PDF never counts twice.
- **Signed-in readers** keep a private library on the server. PDFs and covers are only served to their owner, through `/api/books/:id/file` and `/cover`.
- After signing in, a guest's book can be moved into the account with its highlights and place.
- The **first account created** takes over any books added before accounts existed.
- Sessions last 30 days. Passwords use Django's validators; sign-in attempts are rate limited.

**Continue with Google.** Create an OAuth client ID (type *Web application*) at [Google Cloud → Credentials](https://console.cloud.google.com/apis/credentials), with Authorised JavaScript origins `http://localhost:3000` and `http://localhost` (add your real domain when you deploy). Copy `folio.env.example` to `folio.env`, set `FOLIO_GOOGLE_CLIENT_ID`, and restart. No client secret is needed: the browser gets a signed ID token from Google and Django verifies it. A Google sign-in with the same email as a password account opens that same account. Without a client ID the button simply doesn't show.

**Visitor IPs in production.** `X-Forwarded-For` is never trusted by default, since anyone can send it. On Vercel, set the same random `FOLIO_PROXY_SECRET` on Vercel and on the Django host: `frontend/proxy.ts` then passes Vercel's real client IP to Django, signed with that secret. Also set `FOLIO_SECRET_KEY`, `FOLIO_DEBUG=0`, `FOLIO_ALLOWED_HOSTS`, `FOLIO_TRUSTED_ORIGINS` (your site's URL) and `FOLIO_SECURE_COOKIES=1`.

## Read aloud

Folio reads books aloud with [Kokoro](https://github.com/thewh1teagle/kokoro-onnx), an open-weight neural voice model that runs entirely on your computer: no account, no cost, and no text leaves the machine. `start.command` downloads the model once (about 350 MB, checksum-verified) into `backend/models/`.

- Two voices: a warm female voice (`af_heart`) and a gentle male voice (`am_michael`), set in `backend/library/tts.py`.
- The text comes from the PDF itself and is split into sentences; words hyphenated across lines are joined and headings get their own pause.
- The sentence being read is softly marked on the page, and the book turns its own pages as the narrator reaches them. Turning pages by hand moves the narrator with you.
- Speed changes are heard instantly without changing pitch, and upcoming sentences are generated natively at the new pace. Voice and speed are remembered.
- The next two sentences are prepared ahead so the reading doesn't pause. Media keys and AirPods controls work.

## Deploying (free tiers)

Frontend on **Vercel**, Django on **Render**, database on **Neon** (Postgres), PDFs on **Backblaze B2** (or Cloudflare R2). The browser talks only to your domain; Vercel forwards `/api` to Render. Read-aloud is off online (`FOLIO_TTS_ENABLED=0`) because the voice model needs more memory than a free server has.

1. **Push this repository to GitHub.**
2. **Neon** (neon.tech): create a project, copy the connection string (`postgresql://…?sslmode=require`).
3. **Storage** (Backblaze B2, no card needed; Cloudflare R2 works the same way): create a **private** bucket, e.g. `folio-books-om`, and note its S3 endpoint (e.g. `s3.us-west-004.backblazeb2.com`; the region is the middle part, `us-west-004`). Under *Application Keys*, add a key limited to that bucket with *Read and Write* access, and copy the keyID and applicationKey (shown once). Browsers also need permission to upload to the bucket (a CORS rule). With Cloudflare R2 the deploy sets it itself. A Backblaze key limited to one bucket isn't allowed to, so once your Vercel address is known, run `backend/.venv/bin/python backend/scripts/set_b2_cors.py` on your computer with your master application key.
4. **A shared secret** for the IP check: run `python3 -c "import secrets; print(secrets.token_urlsafe(32))"` and keep the output.
5. **Render** (render.com): *New → Blueprint*, pick the repository (it reads `render.yaml`). Fill in: `DATABASE_URL` (Neon), the five `FOLIO_S3_*` values (bucket, `https://` endpoint, region, keyID, applicationKey), `FOLIO_PROXY_SECRET` (step 4), `FOLIO_GOOGLE_CLIENT_ID`, and `FOLIO_TRUSTED_ORIGINS=https://yourdomain.com,https://www.yourdomain.com`. Note the service URL, e.g. `https://folio-api.onrender.com`.
6. **Vercel** (vercel.com): *Add New → Project*, import the repository, set **Root Directory** to `frontend`. Environment variables: `FOLIO_API_ORIGIN=https://folio-api.onrender.com`, `FOLIO_PROXY_SECRET` (same as step 4), `NEXT_PUBLIC_CONTACT_EMAIL` (shown on the privacy page). Deploy.
7. **Domain**: in Vercel → Project → *Domains*, add `yourdomain.com` and `www.yourdomain.com`, then set the DNS records Vercel shows at your registrar (GoDaddy → *DNS*).
8. **Google sign-in**: in Google Cloud → *Google Auth Platform → Clients*, add `https://yourdomain.com` and `https://www.yourdomain.com` to Authorised JavaScript origins. Under *Branding* add the home page and `https://yourdomain.com/privacy`, `/terms`. Under *Audience* click **Publish app**.

Free-tier notes: Render's free server sleeps after 15 minutes idle and takes about a minute to wake, so the first visit after a quiet spell is slow. Vercel's free plan is for non-commercial use.

**Environment variables (backend)**

| Variable | Purpose |
|---|---|
| `FOLIO_DEBUG` | `0` in production (the server refuses to start without a real `FOLIO_SECRET_KEY`) |
| `FOLIO_SECRET_KEY` | Long random secret (Render generates it) |
| `FOLIO_ALLOWED_HOSTS` | Host names Django answers to (`.onrender.com`) |
| `FOLIO_TRUSTED_ORIGINS` | Your site's URLs, for CSRF checks |
| `FOLIO_PROXY_SECRET` | Shared with Vercel; lets Django trust the visitor IP the proxy sends |
| `DATABASE_URL` | Postgres connection string; SQLite when unset |
| `FOLIO_S3_BUCKET`, `_ENDPOINT`, `_ACCESS_KEY`, `_SECRET_KEY`, `_REGION` | R2/S3 storage; local disk when unset |
| `FOLIO_MAX_UPLOAD_MB` | Largest PDF accepted (default 200) |
| `FOLIO_GOOGLE_CLIENT_ID` | Shows Continue with Google |
| `FOLIO_TTS_ENABLED` | `0` hides read-aloud |
| `FOLIO_GUEST_PDF_LIMIT`, `FOLIO_GUEST_WINDOW_HOURS` | Guest allowance |

## Tests

```bash
cd backend && .venv/bin/python manage.py test library
```

Covers accounts, Google sign-in, guest limits and IP spoofing, privacy between readers, direct uploads (against an emulated S3 bucket), and account deletion. They also pass on Postgres (`DATABASE_URL=... manage.py test library`).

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
| GET / POST | `/api/books` | Your books / upload a PDF (multipart `file`); signed-in only |
| GET / PATCH / DELETE | `/api/books/:id` | Read, save `last_page`, rename, remove (deletes files too) |
| GET | `/api/highlights?book=:id` | Highlights for a book |
| POST | `/api/highlights` | `{book, page, rects, text, color}` |
| PATCH / DELETE | `/api/highlights/:id` | Recolour, add a note, remove |
| GET | `/api/auth/session` | Who is signed in, guest allowance; sets the CSRF cookie |
| POST | `/api/auth/signup`, `/login`, `/logout` | `{email, password, name?}` |
| POST | `/api/auth/google` | `{credential}`: Google's ID token from its sign-in button |
| POST | `/api/guest/claim` | `{sha256}`: a guest asks to open one more PDF |
| GET / POST | `/api/tts` | Voice model status / `{text, voice, speed}` → WAV clip |

## Notes

- Scanned PDFs without a text layer display fine, but text can't be selected or highlighted (OCR them first, e.g. with `ocrmypdf`).
- Uploads up to 500 MB pass through the Next.js proxy (`experimental.proxyClientMaxBodySize` in `next.config.ts`).
- Set `FOLIO_API_ORIGIN` if Django runs somewhere other than `http://127.0.0.1:8000`.
