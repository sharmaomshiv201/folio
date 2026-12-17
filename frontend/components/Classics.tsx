"use client";

import { useEffect, useRef, useState } from "react";
import { api, type Book, type Classic } from "@/lib/api";
import * as I from "./icons";

type Props = {
  /** Signed in: books go to the account. Otherwise to this browser (one free book). */
  signedIn: boolean;
  /** The reader's books, to show "Read" on classics they already have. */
  books: Book[];
  onAdded: (book: Book) => void;
  addToBrowser: (file: File) => Promise<Book | null>;
  onError: (message: string) => void;
};

const SHOWN = 12;

/** Free public-domain books from Project Gutenberg, a click away. */
export default function Classics({ signedIn, books, onAdded, addToBrowser, onError }: Props) {
  const [query, setQuery] = useState("");
  const [asked, setAsked] = useState("");
  const [items, setItems] = useState<Classic[] | null>(null);
  const [more, setMore] = useState(false);
  const [page, setPage] = useState(1);
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState<Record<number, boolean>>({});
  const [failed, setFailed] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const req = useRef(0);

  const owned = new Map<string, Book>();
  for (const b of books) {
    if (b.source) owned.set(b.source, b);
    owned.set(`title:${b.title.toLowerCase()}`, b);
  }
  const mine = (c: Classic) => owned.get(`gutenberg:${c.id}`) ?? owned.get(`title:${c.title.toLowerCase()}`);

  const load = (search: string, p: number) => {
    const id = ++req.current;
    setLoading(true);
    setFailed(null);
    api
      .classics(search, p)
      .then((r) => {
        if (id !== req.current) return;
        setItems((cur) => (p === 1 ? r.results : [...(cur ?? []), ...r.results]));
        setMore(r.more);
        setPage(p);
      })
      .catch((e: Error) => id === req.current && setFailed(e.message || "The free library isn't reachable right now."))
      .finally(() => id === req.current && setLoading(false));
  };

  useEffect(() => load("", 1), []);

  // Search as you type, after a short pause.
  useEffect(() => {
    const q = query.trim();
    if (q === asked) return;
    const t = window.setTimeout(() => {
      setAsked(q);
      setShowAll(false);
      load(q, 1);
    }, 450);
    return () => window.clearTimeout(t);
  }, [query, asked]);

  const add = async (c: Classic) => {
    setBusy((b) => ({ ...b, [c.id]: true }));
    try {
      if (signedIn) onAdded(await api.addClassic(c.id));
      else {
        const blob = await api.classicFile(c.id);
        const book = await addToBrowser(new File([blob], `${c.title}.epub`, { type: "application/epub+zip" }));
        if (book) window.location.assign(`/read/${book.id}`);
      }
    } catch (e) {
      onError((e as Error).message || "Couldn't add that book.");
    } finally {
      setBusy((b) => ({ ...b, [c.id]: false }));
    }
  };

  const shown = items ? (showAll || asked ? items : items.slice(0, SHOWN)) : [];

  return (
    <section className="classics shelf-wrap">
      <div className="shelf-label">
        <span className="eyebrow">Free classics</span>
        <span className="muted">from Project Gutenberg</span>
      </div>
      <label className="classics-search">
        <I.Search width={16} height={16} />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search 70,000 free books by title or author"
          aria-label="Search free classics"
        />
        {loading && <span className="classics-spin" aria-hidden />}
      </label>

      {failed && <p className="muted classics-note">{failed}</p>}
      {items && !items.length && !loading && !failed && (
        <p className="muted classics-note">No free books match &ldquo;{asked}&rdquo;.</p>
      )}

      <ul className="shelf">
        {shown.map((c) => {
          const have = mine(c);
          return (
            <li key={c.id} className="book-card classic">
              <button className="cover-box" onClick={() => (have ? window.location.assign(`/read/${have.id}`) : add(c))} title={c.title} disabled={busy[c.id]}>
                <div className="cover">
                  {c.cover ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={c.cover}
                      alt=""
                      loading="lazy"
                      draggable={false}
                      onError={(e) => {
                        // No cover on Gutenberg: show the title instead.
                        const box = e.currentTarget.parentElement;
                        e.currentTarget.remove();
                        if (box && !box.querySelector(".cover-blank")) {
                          const blank = document.createElement("div");
                          blank.className = "cover-blank serif";
                          blank.textContent = c.title;
                          box.appendChild(blank);
                        }
                      }}
                    />
                  ) : (
                    <div className="cover-blank serif">{c.title}</div>
                  )}
                </div>
              </button>
              <span className="book-title serif">{c.title}</span>
              <div className="book-meta muted">{c.author || "Anonymous"}</div>
              {have ? (
                <a href={`/read/${have.id}`} className="classic-btn">
                  Read <I.ChevronRight width={13} height={13} />
                </a>
              ) : (
                <button className="classic-btn" onClick={() => add(c)} disabled={busy[c.id]}>
                  {busy[c.id] ? "Adding…" : signedIn ? "Add to library" : "Read free"}
                </button>
              )}
            </li>
          );
        })}
      </ul>

      {items && (more || (!asked && !showAll && items.length > SHOWN)) && (
        <div className="classics-more">
          <button
            className="pill"
            disabled={loading}
            onClick={() => (!asked && !showAll ? setShowAll(true) : load(asked, page + 1))}
          >
            {loading ? "Loading…" : "Show more"}
          </button>
        </div>
      )}
    </section>
  );
}
