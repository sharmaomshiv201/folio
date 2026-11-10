export type Book = {
  id: number;
  title: string;
  author: string;
  file_url: string;
  cover_url: string | null;
  page_count: number;
  last_page: number;
  created_at: string;
  last_opened_at: string | null;
  highlight_count: number;
};

export type Rect = { x: number; y: number; w: number; h: number };

export const COLORS = ["amber", "rose", "sage", "sky"] as const;
export type HighlightColor = (typeof COLORS)[number];

export type Highlight = {
  id: number;
  book: number;
  page: number;
  rects: Rect[];
  text: string;
  color: HighlightColor;
  note: string;
  created_at: string;
};

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const body = await res.json();
      const first = Object.values(body)[0];
      msg = Array.isArray(first) ? String(first[0]) : String(first ?? msg);
    } catch {}
    throw new Error(msg);
  }
  return res.status === 204 ? (undefined as T) : res.json();
}

const send = (method: string, body: unknown) => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export const api = {
  books: () => fetch("/api/books", { cache: "no-store" }).then(json<Book[]>),
  book: (id: number) => fetch(`/api/books/${id}`, { cache: "no-store" }).then(json<Book>),
  updateBook: (id: number, data: Partial<Pick<Book, "title" | "author" | "last_page">>) =>
    fetch(`/api/books/${id}`, send("PATCH", data)).then(json<Book>),
  deleteBook: (id: number) => fetch(`/api/books/${id}`, { method: "DELETE" }).then(json<void>),

  /** XHR so the library can show real upload progress. */
  upload: (file: File, onProgress?: (fraction: number) => void) =>
    new Promise<Book>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const form = new FormData();
      form.append("file", file);
      xhr.open("POST", "/api/books");
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
      xhr.onload = () => {
        try {
          const body = JSON.parse(xhr.responseText);
          if (xhr.status >= 200 && xhr.status < 300) return resolve(body);
          const first = Object.values(body)[0];
          reject(new Error(Array.isArray(first) ? String(first[0]) : "Upload failed"));
        } catch {
          reject(new Error("Upload failed"));
        }
      };
      xhr.onerror = () => reject(new Error("Couldn't reach the server"));
      xhr.send(form);
    }),

  highlights: (bookId: number) =>
    fetch(`/api/highlights?book=${bookId}`, { cache: "no-store" }).then(json<Highlight[]>),
  addHighlight: (data: Omit<Highlight, "id" | "created_at" | "note"> & { note?: string }) =>
    fetch("/api/highlights", send("POST", data)).then(json<Highlight>),
  updateHighlight: (id: number, data: Partial<Pick<Highlight, "color" | "note">>) =>
    fetch(`/api/highlights/${id}`, send("PATCH", data)).then(json<Highlight>),
  deleteHighlight: (id: number) =>
    fetch(`/api/highlights/${id}`, { method: "DELETE" }).then(json<void>),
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
