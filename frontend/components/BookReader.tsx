"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useState } from "react";
import { ApiError, formatOf, storage, type Book, type Highlight } from "@/lib/api";
import { storeFor } from "@/lib/store";

// Each reader brings its own engine (pdf.js or epub.js), loaded only when needed.
const PdfReader = dynamic(() => import("./Reader"), { ssr: false, loading: () => <div className="reader-boot" /> });
const EpubReader = dynamic(() => import("./EpubReader"), { ssr: false, loading: () => <div className="reader-boot" /> });

type Loaded = { book: Book; file: string; highlights: Highlight[] };

/** Opens the book, then hands it to the reader for its format. */
export default function BookReader({ bookId }: { bookId: string }) {
  const store = useMemo(() => storeFor(bookId), [bookId]);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<{ message: string; signIn?: boolean } | null>(null);

  useEffect(() => {
    let live = true;
    store
      .load()
      .then((l) => live && setLoaded(l))
      .catch((e: Error) => {
        if (!live) return;
        const denied = e instanceof ApiError && (e.status === 403 || e.status === 401);
        const missing = e instanceof ApiError && e.status === 404;
        setError({
          message: denied ? "Sign in to open the books in your library." : missing ? "This book isn't in your library." : e.message,
          signIn: denied,
        });
      });
    return () => {
      live = false;
      store.dispose();
    };
  }, [store]);

  if (error)
    return (
      <div className="reader" data-theme={storage.get("folio:theme", "paper")}>
        <div className="reader-msg">
          <p className="serif">This book couldn&rsquo;t be opened.</p>
          <p className="muted">{error.message}</p>
          {error.signIn ? (
            <a href={`/login?next=${encodeURIComponent(`/read/${bookId}`)}`} className="pill solid">
              Sign in
            </a>
          ) : (
            <a href="/" className="pill">
              Back to the library
            </a>
          )}
        </div>
      </div>
    );
  if (!loaded) return <div className="reader-boot" />;
  return formatOf(loaded.book) === "epub" ? (
    <EpubReader bookId={bookId} loaded={loaded} />
  ) : (
    <PdfReader bookId={bookId} loaded={loaded} />
  );
}
