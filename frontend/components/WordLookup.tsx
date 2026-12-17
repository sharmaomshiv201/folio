"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { define, isHindi, lookupTerm, translate, type Entry } from "@/lib/lookup";
import * as I from "./icons";

type Props = { text: string; x: number; y: number; onClose: () => void };

/** The meaning of a selected word, with its Hindi (or English) translation. */
export default function WordLookup({ text, x, y, onClose }: Props) {
  const term = lookupTerm(text);
  const hindi = isHindi(term);
  const [entry, setEntry] = useState<Entry | null | undefined>(undefined);
  const [translation, setTranslation] = useState<string | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y, below: false });
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    let live = true;
    setEntry(undefined);
    setTranslation(undefined);
    setFailed(false);
    if (hindi) {
      // A Hindi word: its English, then that English word's meaning.
      translate(term, "hi", "en").then((en) => {
        if (!live) return;
        setTranslation(en);
        if (!en) return setEntry(null);
        define(en.split(/\s+/).slice(0, 3).join(" "))
          .then((e) => live && setEntry(e))
          .catch(() => live && setEntry(null));
      });
    } else {
      define(term)
        .then((e) => live && setEntry(e))
        .catch(() => live && (setEntry(null), setFailed(true)));
      translate(term, "en", "hi").then((t) => live && setTranslation(t));
    }
    return () => {
      live = false;
    };
  }, [term, hindi]);

  // Sit above the word, or below it near the top of the screen; stay on screen.
  useLayoutEffect(() => {
    const el = card.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const below = y - h - 16 < 8;
    setPos({
      left: Math.min(window.innerWidth - w / 2 - 10, Math.max(w / 2 + 10, x)),
      top: below ? Math.min(window.innerHeight - h - 10, y + 34) : y - 12,
      below,
    });
  }, [x, y, entry, translation]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    const onDown = (e: MouseEvent) => !card.current?.contains(e.target as Node) && close.current();
    window.addEventListener("keydown", onKey);
    const t = window.setTimeout(() => window.addEventListener("mousedown", onDown), 0);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
      window.clearTimeout(t);
    };
  }, []);

  const play = () => {
    if (!entry?.audio) return;
    new Audio(entry.audio).play().catch(() => {});
  };

  const loading = entry === undefined;
  const headword = hindi ? term : entry?.word ?? term;

  return (
    <div
      ref={card}
      className={`lookup${pos.below ? " below" : ""}`}
      style={{ left: pos.left, top: pos.top }}
      role="dialog"
      aria-label={`Meaning of ${term}`}
      onMouseUp={(e) => e.stopPropagation()}
    >
      <div className="lookup-head">
        <span className="lookup-word serif">{headword}</span>
        {entry?.phonetic && <span className="lookup-phon">{entry.phonetic}</span>}
        {entry?.audio && (
          <button className="lookup-say" onClick={play} title="Hear it" aria-label={`Hear how to say ${headword}`}>
            <I.Volume width={16} height={16} />
          </button>
        )}
        <button className="lookup-close" onClick={onClose} aria-label="Close">
          <I.Close width={14} height={14} />
        </button>
      </div>

      <div className="lookup-tr">
        <span className="lookup-lang">{hindi ? "English" : "हिन्दी"}</span>
        <span className={`lookup-tr-text${hindi ? "" : " deva"}`}>
          {translation === undefined ? <span className="lookup-wait" /> : translation ?? <span className="muted">No translation found</span>}
        </span>
      </div>

      <div className="lookup-body">
        {loading ? (
          <>
            <span className="lookup-wait wide" />
            <span className="lookup-wait" />
          </>
        ) : entry ? (
          entry.meanings.map((m) => (
            <div key={m.pos} className="lookup-pos">
              <div className="lookup-pos-name">{m.pos}</div>
              <ol>
                {m.senses.map((s, i) => (
                  <li key={i}>
                    {s.text}
                    {s.example && <span className="lookup-ex"> &ldquo;{s.example}&rdquo;</span>}
                  </li>
                ))}
              </ol>
            </div>
          ))
        ) : (
          <p className="muted lookup-none">
            {failed ? "The dictionary isn't reachable right now." : `No dictionary entry for “${hindi ? translation ?? term : term}”.`}
          </p>
        )}
      </div>
    </div>
  );
}
