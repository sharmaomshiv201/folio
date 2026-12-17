"use client";

/**
 * Books kept only in this browser (IndexedDB). Used when nobody is signed in:
 * the book never leaves the device and disappears if browser data is cleared.
 */
import { MIME, sniffBook, type Book, type BookFormat, type Highlight } from "./api";

const DB_NAME = "folio";
const DB_VERSION = 1;

export type LocalBook = Book & { local: true; highlights: Highlight[]; sha256: string; size: number };

export const isLocalId = (id: string | number) => typeof id === "string" && id.startsWith("local-");

let dbPromise: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("This browser can't store books offline."));
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains("books")) d.createObjectStore("books", { keyPath: "id" });
      if (!d.objectStoreNames.contains("files")) d.createObjectStore("files");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error("Browser storage is unavailable (private window?)."));
    };
  });
  return dbPromise;
}

function run<T>(store: "books" | "files", mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>) {
  return db().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const tx = d.transaction(store, mode);
        const req = fn(tx.objectStore(store));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error ?? new Error("Browser storage is full."));
      }),
  );
}

const withCount = (b: LocalBook): LocalBook => ({ ...b, highlight_count: b.highlights.length });

export async function listLocal(): Promise<LocalBook[]> {
  const all = await run<LocalBook[]>("books", "readonly", (s) => s.getAll() as IDBRequest<LocalBook[]>);
  return all
    .map(withCount)
    .sort((a, b) => (b.last_opened_at ?? b.created_at).localeCompare(a.last_opened_at ?? a.created_at));
}

export async function getLocal(id: string): Promise<LocalBook> {
  const b = await run<LocalBook | undefined>("books", "readonly", (s) => s.get(id) as IDBRequest<LocalBook | undefined>);
  if (!b) throw new Error("This book isn't in this browser any more.");
  return withCount(b);
}

export const getLocalFile = (id: string) =>
  run<Blob | undefined>("files", "readonly", (s) => s.get(id) as IDBRequest<Blob | undefined>).then((f) => {
    if (!f) throw new Error("This book's file is missing from this browser.");
    return f;
  });

async function put(book: LocalBook) {
  await run("books", "readwrite", (s) => s.put(book));
  return withCount(book);
}

export async function updateLocal(id: string, patch: Partial<LocalBook>) {
  const b = await getLocal(id);
  const next = { ...b, ...patch };
  if ("last_page" in patch || "location" in patch) next.last_opened_at = new Date().toISOString();
  return put(next);
}

export async function removeLocal(id: string) {
  await run("books", "readwrite", (s) => s.delete(id));
  await run("files", "readwrite", (s) => s.delete(id));
}

/* ---------- highlights live inside the book record ---------- */
export async function addLocalHighlight(bookId: string, h: Omit<Highlight, "id" | "created_at" | "note" | "book">) {
  const b = await getLocal(bookId);
  const saved: Highlight = {
    ...h,
    id: Date.now() * 100 + Math.floor(Math.random() * 100),
    book: bookId,
    note: "",
    created_at: new Date().toISOString(),
  };
  await put({ ...b, highlights: [...b.highlights, saved] });
  return saved;
}

export async function updateLocalHighlight(bookId: string, id: number, patch: Partial<Highlight>) {
  const b = await getLocal(bookId);
  const highlights = b.highlights.map((h) => (h.id === id ? { ...h, ...patch } : h));
  await put({ ...b, highlights });
  return highlights.find((h) => h.id === id)!;
}

export async function removeLocalHighlight(bookId: string, id: number) {
  const b = await getLocal(bookId);
  await put({ ...b, highlights: b.highlights.filter((h) => h.id !== id) });
}

/* ---------- adding a book ---------- */
export async function fileHash(buf: ArrayBuffer): Promise<string> {
  if (globalThis.crypto?.subtle) {
    const d = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(d), (x) => x.toString(16).padStart(2, "0")).join("");
  }
  // Non-HTTPS pages (e.g. a phone on the LAN) have no WebCrypto: a stable
  // fingerprint is all the server needs to recognise the same file again.
  const bytes = new Uint8Array(buf);
  let out = "";
  for (let seed = 0; seed < 8; seed++) {
    let h = 0x811c9dc5 ^ (seed * 0x9e3779b9);
    for (let i = 0; i < bytes.length; i += 1 + (bytes.length >> 20)) h = Math.imul(h ^ bytes[i], 0x01000193);
    h = Math.imul(h ^ bytes.length, 0x01000193);
    out += (h >>> 0).toString(16).padStart(8, "0");
  }
  return out;
}

const titleFromName = (name: string) => {
  const stem = name.replace(/\.(pdf|epub)$/i, "").replace(/[_\-.]+/g, " ").trim();
  return stem ? stem[0].toUpperCase() + stem.slice(1) : "Untitled";
};

/** Title, author, page count and a cover image, read from the PDF in the browser. */
async function inspect(buf: ArrayBuffer, name: string) {
  const { pdfjs } = await import("react-pdf");
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
  const task = pdfjs.getDocument({ data: new Uint8Array(buf.slice(0)) });
  const doc = await task.promise;
  let title = "";
  let author = "";
  try {
    const meta = (await doc.getMetadata()).info as { Title?: string; Author?: string };
    title = (meta.Title ?? "").trim();
    author = (meta.Author ?? "").trim();
  } catch {}
  if (!title || title.length < 2 || /\.(docx?|pdf|indd|tex)$/i.test(title)) title = titleFromName(name);

  let cover: string | null = null;
  try {
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: 520 / base.width });
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas, canvasContext: ctx, viewport }).promise;
    cover = canvas.toDataURL("image/jpeg", 0.86);
  } catch {}
  const pages = doc.numPages;
  await task.destroy();
  return { title: title.slice(0, 300), author: author.slice(0, 300), pages, cover };
}

/** Title, author, number of sections and the cover, read from an EPUB in the browser. */
async function inspectEpub(buf: ArrayBuffer, name: string) {
  const { default: ePub } = await import("epubjs");
  const book = ePub(buf.slice(0));
  try {
    await book.ready;
  } catch {
    book.destroy();
    throw new Error("That EPUB couldn't be read.");
  }
  const meta = book.packaging.metadata as { title?: string; creator?: string };
  let title = (meta.title ?? "").replace(/\s+/g, " ").trim();
  if (title.length < 2) title = titleFromName(name);
  const author = (meta.creator ?? "").replace(/\s+/g, " ").trim();
  const sections = (book.spine as unknown as { spineItems: unknown[] }).spineItems.length;
  let cover: string | null = null;
  try {
    const url = await book.coverUrl();
    if (url) {
      const img = new Image();
      img.src = url;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = 520;
      canvas.height = Math.round((img.naturalHeight / img.naturalWidth) * 520);
      canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
      cover = canvas.toDataURL("image/jpeg", 0.86);
    }
  } catch {}
  book.destroy();
  return { title: title.slice(0, 300), author: author.slice(0, 300), pages: sections, cover };
}

/** Checks the file, asks `allow` (the guest allowance), then stores it here. */
export async function addLocal(file: File, allow: (sha256: string) => Promise<void>): Promise<LocalBook> {
  const buf = await file.arrayBuffer();
  const format: BookFormat | null = await sniffBook(new Blob([buf.slice(0, 8)]));
  if (!format) throw new Error("That file isn't a PDF or EPUB book.");
  const sha256 = await fileHash(buf);

  const existing = (await listLocal()).find((b) => b.sha256 === sha256);
  if (existing) return existing;

  await allow(sha256);
  const meta = format === "epub" ? await inspectEpub(buf, file.name) : await inspect(buf, file.name);
  const id = `local-${crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
  const book: LocalBook = {
    id,
    local: true,
    format,
    title: meta.title,
    author: meta.author,
    file_url: "",
    cover_url: meta.cover,
    page_count: meta.pages,
    last_page: 1,
    created_at: new Date().toISOString(),
    last_opened_at: null,
    highlight_count: 0,
    highlights: [],
    sha256,
    size: file.size,
  };
  await run("files", "readwrite", (s) => s.put(new Blob([buf], { type: MIME[format] }), id));
  try {
    return await put(book);
  } catch (e) {
    await run("files", "readwrite", (s) => s.delete(id)).catch(() => {});
    throw e;
  }
}
