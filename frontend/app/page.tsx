"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, auth, formatOf, looksLikeBook, MIME, progressOf, type Book } from "@/lib/api";
import { addLocal, getLocalFile, listLocal, removeLocal, type LocalBook } from "@/lib/local";
import { setSession, useSession } from "@/lib/session";
import * as I from "@/components/icons";
import Classics from "@/components/Classics";
import { SiteFooter } from "@/components/LegalPage";

type Upload = { key: string; name: string; progress: number | null; error?: string };
type Notice = { kind: "limit" | "error"; text: string } | null;

const pct = (b: Book) => Math.round(progressOf(b) * 100);
const unfinished = (b: Book) => (formatOf(b) === "epub" ? (b.progress ?? 0) < 0.995 : b.last_page < b.page_count);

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

function AccountMenu({
  email,
  name,
  onSignOut,
  onDelete,
}: {
  email: string;
  name: string;
  onSignOut: () => void;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);
  const initial = (name || email).trim()[0]?.toUpperCase() ?? "·";
  return (
    <div className="account" ref={ref}>
      <button className="avatar serif" onClick={() => setOpen((o) => !o)} aria-label="Account" aria-expanded={open}>
        {initial}
      </button>
      {open && (
        <div className="account-menu" role="menu">
          <div className="account-who">
            {name && <div className="serif account-name">{name}</div>}
            <div className="muted account-email">{email}</div>
          </div>
          <button role="menuitem" onClick={onSignOut}>Sign out</button>
          <button role="menuitem" className="danger" onClick={onDelete}>Delete account…</button>
        </div>
      )}
    </div>
  );
}

export default function Library() {
  const { session, error: serverDown } = useSession();
  const user = session?.user ?? null;
  const [remote, setRemote] = useState<Book[] | null>(null);
  const [local, setLocal] = useState<LocalBook[] | null>(null);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [notice, setNotice] = useState<Notice>(null);
  const [moving, setMoving] = useState(false);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);

  useEffect(() => {
    listLocal().then(setLocal).catch(() => setLocal([]));
  }, []);

  useEffect(() => {
    if (!session) return;
    if (!session.user) {
      setRemote(null);
      return;
    }
    api.books().then(setRemote).catch(() => setRemote([]));
  }, [session]);

  const books: Book[] | null = session ? (user ? remote : local) : null;

  /* ---------- adding books ---------- */
  const addAsGuest = useCallback(async (file: File): Promise<Book | null> => {
    const key = `${file.name}-${Math.random()}`;
    setUploads((u) => [...u, { key, name: file.name, progress: null }]);
    try {
      const book = await addLocal(file, async (sha) => {
        await auth.claimGuest(sha);
      });
      setLocal((l) => [book, ...(l ?? []).filter((b) => b.id !== book.id)]);
      setUploads((u) => u.filter((x) => x.key !== key));
      return book;
    } catch (e) {
      setUploads((u) => u.filter((x) => x.key !== key));
      if (e instanceof ApiError && e.code === "guest_limit") setNotice({ kind: "limit", text: e.message });
      else setNotice({ kind: "error", text: (e as Error).message || "Couldn't open that book." });
      return null;
    }
  }, []);

  const direct = session?.uploads === "direct";
  const maxMb = session?.max_upload_mb ?? 200;

  const addToAccount = useCallback((file: File) => {
    const key = `${file.name}-${Math.random()}`;
    if (file.size > maxMb * 1024 * 1024) {
      setNotice({ kind: "error", text: `“${file.name}” is larger than ${maxMb} MB.` });
      return;
    }
    setUploads((u) => [...u, { key, name: file.name, progress: 0 }]);
    api
      .upload(file, (p) => setUploads((u) => u.map((x) => (x.key === key ? { ...x, progress: p } : x))), direct)
      .then((book) => {
        setRemote((b) => [book, ...(b ?? [])]);
        setUploads((u) => u.filter((x) => x.key !== key));
      })
      .catch((e: Error) => {
        setUploads((u) => u.map((x) => (x.key === key ? { ...x, error: e.message } : x)));
        window.setTimeout(() => setUploads((u) => u.filter((x) => x.key !== key)), 4000);
      });
  }, [direct, maxMb]);

  const addFiles = useCallback(
    (files: FileList | File[]) => {
      const picked = Array.from(files).filter(looksLikeBook);
      if (!picked.length) {
        setNotice({ kind: "error", text: "Folio opens PDF and EPUB books." });
        return;
      }
      setNotice(null);
      if (user) return picked.forEach(addToAccount);
      if (picked.length > 1)
        setNotice({ kind: "limit", text: "Guests can read one book at a time. Sign in to keep a whole library." });
      addAsGuest(picked[0]);
    },
    [user, addToAccount, addAsGuest],
  );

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

  /* ---------- removing ---------- */
  const remove = async (book: Book) => {
    const where = user ? "your library" : "this browser";
    if (!window.confirm(`Remove “${book.title}” and its highlights from ${where}?`)) return;
    if (!user) {
      await removeLocal(String(book.id));
      setLocal((l) => l?.filter((x) => x.id !== book.id) ?? null);
      return;
    }
    setRemote((b) => b?.filter((x) => x.id !== book.id) ?? null);
    api.deleteBook(book.id).catch(() => setRemote((b) => (b ? [book, ...b] : [book])));
  };

  /* ---------- guest book → account ---------- */
  const moveToAccount = async () => {
    if (!local?.length) return;
    setMoving(true);
    setNotice(null);
    try {
      for (const lb of local) {
        const file = await getLocalFile(String(lb.id));
        const kind = formatOf(lb);
        const saved = await api.upload(new File([file], `${lb.title}.${kind}`, { type: MIME[kind] }), undefined, direct);
        for (const h of lb.highlights)
          await api.addHighlight({
            book: Number(saved.id),
            page: h.page,
            rects: h.rects,
            anchor: h.anchor,
            text: h.text,
            color: h.color,
          });
        const placed =
          kind === "epub"
            ? lb.location
              ? await api.updateBook(saved.id, { location: lb.location, progress: lb.progress ?? 0, last_page: lb.last_page })
              : saved
            : lb.last_page > 1
              ? await api.updateBook(saved.id, { last_page: lb.last_page })
              : saved;
        await removeLocal(String(lb.id));
        setRemote((b) => [{ ...placed, highlight_count: lb.highlights.length }, ...(b ?? [])]);
        setLocal((l) => l?.filter((x) => x.id !== lb.id) ?? null);
      }
    } catch (e) {
      setNotice({ kind: "error", text: `Couldn't move the book: ${(e as Error).message}` });
    } finally {
      setMoving(false);
    }
  };

  const deleteAccount = async () => {
    if (!user) return;
    const typed = window.prompt(
      `This permanently deletes your account, every book in your library and all highlights. It can't be undone.\n\nType your email (${user.email}) to confirm:`,
    );
    if (typed === null) return;
    try {
      await api.deleteAccount(typed);
      setRemote(null);
      setSession(await auth.session().catch(() => ({ user: null, guest: null })));
    } catch (e) {
      setNotice({ kind: "error", text: (e as Error).message });
    }
  };

  const signOut = async () => {
    await auth.logout().catch(() => {});
    setSession(await auth.session().catch(() => ({ user: null, guest: null })));
  };

  /* ---------- render ---------- */
  const current = books?.find((b) => b.last_opened_at && unfinished(b)) ?? null;
  const shelf = books ?? [];
  const empty = books !== null && books.length === 0 && uploads.length === 0;
  const guest = session && !user;
  const guestFull = guest && shelf.length > 0;

  return (
    <main className="lib">
      <header className="lib-head">
        <div className="brand">
          <span className="brand-mark serif">Folio</span>
          <span className="brand-sub">a quiet place to read</span>
        </div>
        <div className="lib-actions">
          {!empty && session && !guestFull && (
            <button className="pill" onClick={() => input.current?.click()}>
              <I.Plus width={16} height={16} /> Add a book
            </button>
          )}
          {user ? (
            <AccountMenu email={user.email} name={user.name} onSignOut={signOut} onDelete={deleteAccount} />
          ) : (
            session && (
              <Link href="/login" className="pill solid">
                Sign in
              </Link>
            )
          )}
        </div>
        <input
          ref={input}
          type="file"
          accept="application/pdf,.pdf,application/epub+zip,.epub"
          multiple={!!user}
          hidden
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files);
            e.target.value = "";
          }}
        />
      </header>

      {serverDown && <p className="lib-error">{serverDown} Start it with start.command.</p>}

      {guest && (
        <p className="guest-note">
          You&rsquo;re reading as a guest. Your book stays in this browser only, and is gone if you clear it.{" "}
          <Link href="/login?mode=signup">Create a free account</Link> to keep a library on any device.
        </p>
      )}

      {user && local && local.length > 0 && (
        <div className="notice">
          <div>
            <strong className="serif">
              {local.length === 1 ? `“${local[0].title}”` : `${local.length} books`} saved only in this browser
            </strong>
            <span className="muted"> Move {local.length === 1 ? "it" : "them"} into your library, with highlights and your place.</span>
          </div>
          <button className="pill solid" onClick={moveToAccount} disabled={moving}>
            {moving ? "Moving…" : "Move to my library"}
          </button>
        </div>
      )}

      {notice && (
        <div className={`notice ${notice.kind}`} role="alert">
          <div>
            <strong className="serif">{notice.kind === "limit" ? "One book at a time as a guest" : "Something went wrong"}</strong>
            <span className="muted"> {notice.text}</span>
          </div>
          {notice.kind === "limit" ? (
            <div className="notice-actions">
              <Link href="/login?mode=signup" className="pill solid">Create account</Link>
              <Link href="/login" className="pill">Sign in</Link>
            </div>
          ) : (
            <button className="icon-btn" onClick={() => setNotice(null)} aria-label="Dismiss">
              <I.Close width={16} height={16} />
            </button>
          )}
        </div>
      )}

      {empty && (
        <section className="empty">
          <h1 className="serif">{user ? "Your shelf is empty." : "Open a book to begin."}</h1>
          <p className="muted">
            {user
              ? "Drop a PDF or EPUB anywhere on this page, or choose one to begin."
              : "Drop a PDF or EPUB here, or choose one. It opens right in your browser."}
          </p>
          <button className="pill solid" onClick={() => input.current?.click()}>
            Choose a book
          </button>
        </section>
      )}

      {current && (
        <section className="hero">
          <a href={`/read/${current.id}`} className="hero-cover">
            <Cover book={current} large />
          </a>
          <div className="hero-body">
            <div className="eyebrow">Continue reading</div>
            <h1 className="serif hero-title">{current.title}</h1>
            {current.author && <p className="hero-author serif">{current.author}</p>}
            <div className="hero-progress">
              <div className="bar"><span style={{ width: `${pct(current)}%` }} /></div>
              <span className="muted">
                {formatOf(current) === "epub" ? (
                  <>{pct(current)}% read</>
                ) : (
                  <>
                    Page {current.last_page} of {current.page_count} &nbsp;&middot;&nbsp; {pct(current)}%
                  </>
                )}
              </span>
            </div>
            <a href={`/read/${current.id}`} className="pill solid">
              Resume <I.ChevronRight width={16} height={16} />
            </a>
          </div>
        </section>
      )}

      {(shelf.length > 0 || uploads.length > 0) && (
        <section className="shelf-wrap">
          <div className="shelf-label">
            <span className="eyebrow">{user ? "Library" : "In this browser"}</span>
            <span className="muted">{shelf.length} {shelf.length === 1 ? "book" : "books"}</span>
          </div>
          <ul className="shelf">
            {uploads.map((u) => (
              <li key={u.key} className="book-card uploading">
                <div className="cover-box">
                  <div className="cover placeholder">
                    <div className="upload-name serif">{u.name.replace(/\.(pdf|epub)$/i, "")}</div>
                    {u.error ? (
                      <div className="upload-error">{u.error}</div>
                    ) : (
                      <div className={`bar${u.progress === null ? " indeterminate" : ""}`}>
                        <span style={{ width: `${Math.max(4, (u.progress ?? 0.35) * 100)}%` }} />
                      </div>
                    )}
                  </div>
                </div>
                <div className="book-meta muted">
                  {u.error ? "Not added" : u.progress === null || u.progress >= 1 ? "Binding…" : "Adding…"}
                </div>
              </li>
            ))}
            {shelf.map((b) => (
              <li key={b.id} className="book-card">
                <a href={`/read/${b.id}`} className="cover-box" title={b.title}>
                  <Cover book={b} />
                </a>
                <button className="card-del" onClick={() => remove(b)} aria-label={`Remove ${b.title}`} title="Remove">
                  <I.Close width={14} height={14} />
                </button>
                <a href={`/read/${b.id}`} className="book-title serif">{b.title}</a>
                <div className="book-meta muted">
                  {b.last_opened_at ? `${pct(b)}%` : "New"}
                  {b.highlight_count > 0 && <> &middot; {b.highlight_count} highlight{b.highlight_count > 1 ? "s" : ""}</>}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {session && (
        <Classics
          signedIn={!!user}
          books={books ?? []}
          onAdded={(b) => setRemote((list) => [b, ...(list ?? []).filter((x) => x.id !== b.id)])}
          addToBrowser={addAsGuest}
          onError={(text) => setNotice({ kind: "error", text })}
        />
      )}

      <SiteFooter />

      <div className={`dropzone${dragging ? " show" : ""}`}>
        <div className="dropzone-inner serif">
          {user ? "Let go to add it to your shelf" : "Let go to open it here"}
        </div>
      </div>
    </main>
  );
}
