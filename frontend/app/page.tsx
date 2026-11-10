"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Book } from "@/lib/api";
import * as I from "@/components/icons";

type Upload = { key: string; name: string; progress: number; error?: string };

const pct = (b: Book) => (b.page_count ? Math.round((b.last_page / b.page_count) * 100) : 0);

function Cover({ book, large }: { book: Book; large?: boolean }) {
  return (
    <div className={`cover${large ? " large" : ""}`}>
      {book.cover_url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={book.cover_url} alt="" draggable={false} />
      ) : (
        <div className="cover-blank serif">{book.title}</div>
      )}
    </div>
  );
}

export default function Library() {
  const [books, setBooks] = useState<Book[] | null>(null);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);

  useEffect(() => {
    api.books().then(setBooks).catch(() => setError("The library server isn't running. Start Django on port 8000."));
  }, []);

  const addFiles = useCallback((files: FileList | File[]) => {
    const pdfs = Array.from(files).filter(
      (f) => f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf"),
    );
    for (const file of pdfs) {
      const key = `${file.name}-${file.size}-${Math.random()}`;
      setUploads((u) => [...u, { key, name: file.name, progress: 0 }]);
      api
        .upload(file, (p) => setUploads((u) => u.map((x) => (x.key === key ? { ...x, progress: p } : x))))
        .then((book) => {
          setBooks((b) => [book, ...(b ?? [])]);
          setUploads((u) => u.filter((x) => x.key !== key));
        })
        .catch((e: Error) => {
          setUploads((u) => u.map((x) => (x.key === key ? { ...x, error: e.message } : x)));
          window.setTimeout(() => setUploads((u) => u.filter((x) => x.key !== key)), 4000);
        });
    }
  }, []);

  useEffect(() => {
    const enter = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      dragDepth.current++;
      setDragging(true);
    };
    const leave = () => {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (!dragDepth.current) setDragging(false);
    };
    const over = (e: DragEvent) => e.preventDefault();
    const drop = (e: DragEvent) => {
      e.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      if (e.dataTransfer?.files.length) addFiles(e.dataTransfer.files);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, [addFiles]);

  const remove = async (book: Book) => {
    if (!window.confirm(`Remove “${book.title}” and its highlights from your library?`)) return;
    setBooks((b) => b?.filter((x) => x.id !== book.id) ?? null);
    api.deleteBook(book.id).catch(() => setBooks((b) => (b ? [book, ...b] : [book])));
  };

  const current = books?.find((b) => b.last_opened_at && b.last_page < b.page_count) ?? null;
  const shelf = books ?? [];
  const empty = books !== null && books.length === 0 && uploads.length === 0;

  return (
    <main className="lib">
      <header className="lib-head">
        <div className="brand">
          <span className="brand-mark serif">Folio</span>
          <span className="brand-sub">a quiet place to read</span>
        </div>
        {!empty && (
          <button className="pill" onClick={() => input.current?.click()}>
            <I.Plus width={16} height={16} /> Add a book
          </button>
        )}
        <input
          ref={input}
          type="file"
          accept="application/pdf,.pdf"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files);
            e.target.value = "";
          }}
        />
      </header>

      {error && <p className="lib-error">{error}</p>}

      {empty && (
        <section className="empty">
          <h1 className="serif">Your shelf is empty.</h1>
          <p className="muted">Drop a PDF anywhere on this page, or choose one to begin.</p>
          <button className="pill solid" onClick={() => input.current?.click()}>
            Choose a PDF
          </button>
        </section>
      )}

      {current && (
        <section className="hero">
          <Link href={`/read/${current.id}`} className="hero-cover">
            <Cover book={current} large />
          </Link>
          <div className="hero-body">
            <div className="eyebrow">Continue reading</div>
            <h1 className="serif hero-title">{current.title}</h1>
            {current.author && <p className="hero-author serif">{current.author}</p>}
            <div className="hero-progress">
              <div className="bar"><span style={{ width: `${pct(current)}%` }} /></div>
              <span className="muted">
                Page {current.last_page} of {current.page_count} &nbsp;&middot;&nbsp; {pct(current)}%
              </span>
            </div>
            <Link href={`/read/${current.id}`} className="pill solid">
              Resume <I.ChevronRight width={16} height={16} />
            </Link>
          </div>
        </section>
      )}

      {(shelf.length > 0 || uploads.length > 0) && (
        <section className="shelf-wrap">
          <div className="shelf-label">
            <span className="eyebrow">Library</span>
            <span className="muted">{shelf.length} {shelf.length === 1 ? "book" : "books"}</span>
          </div>
          <ul className="shelf">
            {uploads.map((u) => (
              <li key={u.key} className="book-card uploading">
                <div className="cover-box">
                  <div className="cover placeholder">
                    <div className="upload-name serif">{u.name.replace(/\.pdf$/i, "")}</div>
                    {u.error ? (
                      <div className="upload-error">{u.error}</div>
                    ) : (
                      <div className="bar"><span style={{ width: `${Math.max(4, u.progress * 100)}%` }} /></div>
                    )}
                  </div>
                </div>
                <div className="book-meta muted">{u.error ? "Not added" : u.progress >= 1 ? "Binding…" : "Adding…"}</div>
              </li>
            ))}
            {shelf.map((b) => (
              <li key={b.id} className="book-card">
                <Link href={`/read/${b.id}`} className="cover-box" title={b.title}>
                  <Cover book={b} />
                </Link>
                <button className="card-del" onClick={() => remove(b)} aria-label={`Remove ${b.title}`} title="Remove">
                  <I.Close width={14} height={14} />
                </button>
                <Link href={`/read/${b.id}`} className="book-title serif">{b.title}</Link>
                <div className="book-meta muted">
                  {b.last_opened_at ? `${pct(b)}%` : "New"}
                  {b.highlight_count > 0 && <> &middot; {b.highlight_count} highlight{b.highlight_count > 1 ? "s" : ""}</>}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className={`dropzone${dragging ? " show" : ""}`}>
        <div className="dropzone-inner serif">Let go to add it to your shelf</div>
      </div>
    </main>
  );
}
