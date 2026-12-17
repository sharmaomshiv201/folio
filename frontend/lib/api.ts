/** Server books have numeric ids; books kept only in this browser use "local-…". */
export type BookId = number | string;

export type BookFormat = "pdf" | "epub";

export type Classic = { id: number; title: string; author: string; languages: string[]; cover: string | null; downloads: number };
export type ClassicsPage = { results: Classic[]; more: boolean };

export type Book = {
  id: BookId;
  /** Older guest books saved before EPUB support have no format: they are PDFs. */
  format?: BookFormat;
  title: string;
  author: string;
  file_url: string;
  cover_url: string | null;
  page_count: number;
  last_page: number;
  created_at: string;
  last_opened_at: string | null;
  highlight_count: number;
  /** EPUB: where the reader stopped (an EPUB CFI), and how far through (0..1). */
  location?: string;
  progress?: number;
  /** Where Folio fetched it from, e.g. "gutenberg:1342". */
  source?: string;
};

export const formatOf = (b: Pick<Book, "format">): BookFormat => b.format ?? "pdf";

/** How far through a book is, 0..1. */
export const progressOf = (b: Book) =>
  formatOf(b) === "epub" ? (b.progress ?? 0) : b.page_count ? Math.min(1, b.last_page / b.page_count) : 0;

/** What a file is, from its first bytes. */
export async function sniffBook(file: Blob): Promise<BookFormat | null> {
  const head = new Uint8Array(await file.slice(0, 5).arrayBuffer());
  if (String.fromCharCode(...head) === "%PDF-") return "pdf";
  if (head[0] === 0x50 && head[1] === 0x4b && head[2] === 3 && head[3] === 4) return "epub";
  return null;
}

export const looksLikeBook = (f: File) => /\.(pdf|epub)$/i.test(f.name) || f.type === "application/pdf" || f.type === "application/epub+zip";
export const MIME: Record<BookFormat, string> = { pdf: "application/pdf", epub: "application/epub+zip" };

export type Rect = { x: number; y: number; w: number; h: number };

export const COLORS = ["amber", "rose", "sage", "sky"] as const;
export type HighlightColor = (typeof COLORS)[number];

export type Highlight = {
  id: number;
  book: BookId;
  page: number;
  rects: Rect[];
  /** EPUB highlights: the passage as an EPUB CFI range. */
  anchor?: string;
  text: string;
  color: HighlightColor;
  note: string;
  created_at: string;
};

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
    public fields?: Record<string, string[]>,
  ) {
    super(message);
  }
}

function errorFrom(status: number, body: unknown): ApiError {
  let msg = status === 403 ? "Please sign in to do that." : `Request failed (${status})`;
  let code: string | undefined;
  let fields: Record<string, string[]> | undefined;
  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>;
    code = typeof b.code === "string" ? b.code : undefined;
    if (typeof b.detail === "string") msg = b.detail;
    else {
      fields = {};
      for (const [k, v] of Object.entries(b)) if (Array.isArray(v)) fields[k] = v.map(String);
      const first = Object.values(fields)[0];
      if (first?.length) msg = first[0];
    }
  }
  return new ApiError(msg, status, code, fields);
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {}
    throw errorFrom(res.status, body);
  }
  return res.status === 204 ? (undefined as T) : res.json();
}

/** Django's CSRF token, set as a cookie by GET /api/auth/session. */
export function csrfToken() {
  if (typeof document === "undefined") return "";
  const m = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : "";
}

const send = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json", "X-CSRFToken": csrfToken() },
  body: body === undefined ? undefined : JSON.stringify(body),
});

export type SessionUser = { email: string; name: string };
export type GuestAllowance = { limit: number; used: number; remaining: number; window_hours: number };
export type Session = {
  user: SessionUser | null;
  guest: GuestAllowance | null;
  /** Set when "Continue with Google" is configured on the server. */
  google_client_id?: string | null;
  /** "direct": PDFs upload straight to storage (online). */
  uploads?: "direct" | "server";
  max_upload_mb?: number;
  read_aloud?: boolean;
};

export const auth = {
  session: () => fetch("/api/auth/session", { cache: "no-store" }).then(json<Session>),
  signup: (email: string, password: string, name: string) =>
    fetch("/api/auth/signup", send("POST", { email, password, name })).then(json<Session>),
  login: (email: string, password: string) =>
    fetch("/api/auth/login", send("POST", { email, password })).then(json<Session>),
  logout: () => fetch("/api/auth/logout", send("POST")).then(json<void>),
  /** Exchanges the ID token from Google's button for a Folio session. */
  google: (credential: string) => fetch("/api/auth/google", send("POST", { credential })).then(json<Session>),
  /** A signed-out reader asks to open one more PDF in this browser. */
  claimGuest: (sha256: string) =>
    fetch("/api/guest/claim", send("POST", { sha256 })).then(json<{ ok: boolean; guest?: GuestAllowance }>),
};

/** XHR rather than fetch so the library can show real upload progress. */
function postFile(file: Blob, name: string, onProgress?: (f: number) => void) {
  return new Promise<Book>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const form = new FormData();
    form.append("file", file, name);
    xhr.open("POST", "/api/books");
    xhr.setRequestHeader("X-CSRFToken", csrfToken());
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status >= 200 && xhr.status < 300 && body) return resolve(body as Book);
      reject(errorFrom(xhr.status, body));
    };
    xhr.onerror = () => reject(new Error("Couldn't reach the server"));
    xhr.send(form);
  });
}

function putFile(url: string, file: Blob, headers: Record<string, string>, onProgress?: (f: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (${xhr.status})`));
    xhr.onerror = () => reject(new Error("Couldn't reach storage. Check your connection and try again."));
    xhr.send(file);
  });
}

export const api = {
  books: () => fetch("/api/books", { cache: "no-store" }).then(json<Book[]>),
  /** Free classics from Project Gutenberg (the most read, without a search). */
  classics: (search: string, page = 1) =>
    fetch(`/api/classics?${new URLSearchParams({ search, page: String(page) })}`).then(json<ClassicsPage>),
  /** Fetch a free classic straight into the signed-in reader's library. */
  addClassic: (id: number) => fetch(`/api/classics/${id}/add`, send("POST")).then(json<Book>),
  /** A free classic's EPUB, for a guest's browser library. */
  classicFile: async (id: number) => {
    const r = await fetch(`/api/classics/${id}/file`);
    if (!r.ok) await json(r);
    return r.blob();
  },
  book: (id: BookId) => fetch(`/api/books/${id}`, { cache: "no-store" }).then(json<Book>),
  deleteAccount: (confirm: string) => fetch("/api/auth/delete", send("POST", { confirm })).then(json<void>),
  updateBook: (id: BookId, data: Partial<Pick<Book, "title" | "author" | "last_page" | "location" | "progress">>) =>
    fetch(`/api/books/${id}`, send("PATCH", data)).then(json<Book>),
  deleteBook: (id: BookId) => fetch(`/api/books/${id}`, send("DELETE")).then(json<void>),

  /** XHR so the library can show real upload progress. */
  /**
   * Adds a PDF or EPUB to the signed-in reader's library. With `direct` (online), the
   * file goes straight to storage through a one-time signed link, then the
   * server checks it; otherwise it is posted to the server.
   */
  upload: async (file: File | Blob, onProgress?: (fraction: number) => void, direct = false): Promise<Book> => {
    const kind = (await sniffBook(file)) ?? "pdf";
    const name = file instanceof File ? file.name : `book.${kind}`;
    if (!direct) return postFile(file, name, onProgress);
    const start = await fetch("/api/books/upload-url", send("POST", { size: file.size, name, kind })).then(
      json<{ url: string; token: string; headers: Record<string, string> }>,
    );
    await putFile(start.url, file, start.headers, onProgress);
    return fetch("/api/books", send("POST", { upload: start.token, name })).then(json<Book>);
  },

  highlights: (bookId: BookId) =>

    fetch(`/api/highlights?book=${bookId}`, { cache: "no-store" }).then(json<Highlight[]>),
  addHighlight: (data: Omit<Highlight, "id" | "created_at" | "note"> & { note?: string }) =>
    fetch("/api/highlights", send("POST", data)).then(json<Highlight>),
  updateHighlight: (id: number, data: Partial<Pick<Highlight, "color" | "note">>) =>
    fetch(`/api/highlights/${id}`, send("PATCH", data)).then(json<Highlight>),
  deleteHighlight: (id: number) =>
    fetch(`/api/highlights/${id}`, send("DELETE")).then(json<void>),
};

export type Voice = "female" | "male";
export type TtsStatus = {
  ready: boolean;
  reason: string | null;
  voices: Voice[];
  speed: { min: number; max: number };
};

export const speech = {
  status: () => fetch("/api/tts", { cache: "no-store" }).then(json<TtsStatus>),
  /** One clip of speech (WAV) for a sentence. */
  clip: async (text: string, voice: Voice, speed: number) => {
    const res = await fetch("/api/tts", send("POST", { text, voice, speed }));
    if (!res.ok) await json(res);
    return res.blob();
  },
};

export const storage = {
  get(key: string, fallback: string) {
    try {
      return localStorage.getItem(key) ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
    } catch {}
  },
};
