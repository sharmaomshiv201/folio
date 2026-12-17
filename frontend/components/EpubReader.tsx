"use client";

import ePub, { EpubCFI, type Book as EpubBook, type Contents, type Location, type Rendition } from "epubjs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { COLORS, storage, type Book, type Highlight, type HighlightColor } from "@/lib/api";
import { locateSentences, sectionSentences, sentenceRange } from "@/lib/epubNarration";
import { canRunNatural } from "@/lib/naturalVoice";
import { epubSnapshot, flipsAllowed, prepareFlip, type FlipControl } from "@/lib/pageFlip";
import { canLookUp } from "@/lib/lookup";
import { useDragTurn } from "@/lib/useDragTurn";
import WordLookup from "./WordLookup";
import { useSession } from "@/lib/session";
import { storeFor } from "@/lib/store";
import { useNarrator } from "@/lib/useNarrator";
import HighlightsPanel from "./HighlightsPanel";
import NarratorBar from "./NarratorBar";
import * as I from "./icons";

type Theme = "paper" | "sepia" | "night";
type Layout = "auto" | "single";
const THEMES: Theme[] = ["paper", "sepia", "night"];
const THEME_LABEL: Record<Theme, string> = { paper: "Paper", sepia: "Sepia", night: "Night" };

// The book's own text, recoloured for each theme (the page itself is drawn by Folio).
const INK: Record<Theme, { ink: string; link: string; select: string }> = {
  paper: { ink: "#2b2824", link: "#8f6a43", select: "rgba(143,106,67,.22)" },
  sepia: { ink: "#3a2e21", link: "#8a5a2b", select: "rgba(138,90,43,.22)" },
  night: { ink: "#dcd5c8", link: "#c9a477", select: "rgba(201,164,119,.28)" },
};
// Highlight colours, as on PDF pages (multiply on paper, screen at night).
const HL: Record<"day" | "night", Record<HighlightColor, string>> = {
  day: { amber: "rgba(244,196,70,.45)", rose: "rgba(234,128,150,.36)", sage: "rgba(124,186,136,.4)", sky: "rgba(108,168,230,.36)" },
  night: { amber: "rgba(214,170,60,.32)", rose: "rgba(214,110,135,.3)", sage: "rgba(110,170,120,.3)", sky: "rgba(95,150,210,.32)" },
};
const NARR = { day: "rgba(143,106,67,.16)", night: "rgba(201,164,119,.2)" };

const SIZES = [80, 90, 100, 110, 120, 135, 150, 175, 200];
const clampSize = (s: number) => Math.min(SIZES[SIZES.length - 1], Math.max(SIZES[0], s));

type Popover = { cfi: string; text: string; section: number; x: number; y: number };
type Active = { id: number; x: number; y: number };
type Loaded = { book: Book; file: string; highlights: Highlight[] };
type Place = {
  cfi: string;
  section: number;
  atStart: boolean;
  atEnd: boolean;
  percent: number;
  /** Pages within this chapter on screen (first and last), and the chapter's length in pages. */
  pageA: number;
  pageB: number;
  pagesHere: number;
};

const cfiCompare = new EpubCFI();

/** Stacked hairlines on a leaf's outer edge: the thickness of pages read / left (as for PDFs). */
function edgeShadow(count: number, side: -1 | 1) {
  const n = Math.max(0, Math.min(7, Math.round(count)));
  return Array.from({ length: n }, (_, i) => {
    const k = i + 1;
    return `${side * k * 1.6}px ${k * 0.5}px 0 -${0.3 + k * 0.1}px var(--edge-${k % 2})`;
  });
}
// epub.js returns one Contents per chapter on screen (its types say one).
const contentsOf = (r: Rendition | null) => (r ? (r.getContents() as unknown as Contents[]) : []);

/** Where a range inside a chapter's frame sits on the screen. */
function screenRect(contents: Contents, range: Range) {
  const frame = (contents.window as Window).frameElement?.getBoundingClientRect();
  const r = range.getBoundingClientRect();
  if (!frame) return null;
  return { left: frame.left + r.left, top: frame.top + r.top, width: r.width, height: r.height };
}

export default function EpubReader({ bookId, loaded }: { bookId: string; loaded: Loaded }) {
  const store = useMemo(() => storeFor(bookId), [bookId]);
  const book = loaded.book;
  const { session } = useSession();
  const serverVoices = session?.read_aloud === true;
  const [browserCanListen, setBrowserCanListen] = useState(false);
  useEffect(() => setBrowserCanListen(canRunNatural()), []);
  const canListen = session != null && (serverVoices || browserCanListen);

  const [theme, setTheme] = useState<Theme>("paper");
  const [layout, setLayout] = useState<Layout>("auto");
  const [size, setSize] = useState(100);
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [place, setPlace] = useState<Place | null>(null);
  const [sections, setSections] = useState(0);
  const [locationsReady, setLocationsReady] = useState(false);
  const [highlights, setHighlights] = useState<Highlight[]>(loaded.highlights);
  const [chrome, setChrome] = useState(true);
  const [panelOpen, setPanelOpen] = useState(false);
  const [pending, setPending] = useState<Popover | null>(null);
  const [active, setActive] = useState<Active | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [lookup, setLookup] = useState<{ text: string; x: number; y: number } | null>(null);
  const [toc, setToc] = useState<Array<{ href: string; label: string }>>([]);
  // For page numbers: each chapter's length in characters, and how many fit on a page.
  const [chapterChars, setChapterChars] = useState<number[] | null>(null);
  const [perPage, setPerPage] = useState<{ key: string; chars: number; from: number } | null>(null);
  const [measured, setMeasured] = useState<{ key: string; pages: Record<number, number> }>({ key: "", pages: {} });

  const stageRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const bookRef = useRef<EpubBook | null>(null);
  const rendRef = useRef<Rendition | null>(null);
  const idle = useRef<number | undefined>(undefined);
  const overChrome = useRef(false);
  const tempId = useRef(-1);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const shown = useRef(new Map<number, { anchor: string; color: HighlightColor; theme: Theme }>());
  const hlClickAt = useRef(0);
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  const bookElRef = useRef<HTMLDivElement>(null);
  const turnDir = useRef(0);
  // Set when the reader moves through the book (turns, drags, jumps), so
  // read-aloud follows them; its own page moves don't set it.
  const readerMoved = useRef(false);
  const lastCfi = useRef("");
  const followRef = useRef<() => void>(() => {});
  // The reader just turned the page while listening: don't pull the book back to
  // the sentence being read; read-aloud moves to the new page instead.
  const following = useRef(false);
  const marginRef = useRef(48);
  const activeRef = useRef<Active | null>(null);
  activeRef.current = active;
  const placeRef = useRef<Place | null>(null);
  placeRef.current = place;

  useEffect(() => {
    setTheme(storage.get("folio:theme", "paper") as Theme);
    setLayout(storage.get("folio:layout", "auto") as Layout);
    setSize(clampSize(Number(storage.get("folio:epub-size", "100")) || 100));
    document.title = `${book.title} · Folio`;
  }, [book.title]);
  useEffect(() => storage.set("folio:theme", theme), [theme]);
  useEffect(() => storage.set("folio:layout", layout), [layout]);
  useEffect(() => storage.set("folio:epub-size", String(size)), [size]);

  /* ---------- geometry ---------- */
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setStage({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const two = layout === "auto" && stage.w >= 900;
  const padY = stage.h < 640 ? 34 : 64;
  const leafH = Math.max(320, Math.floor(stage.h - padY * 2 - 26));
  const availW = Math.max(280, stage.w - (stage.w < 600 ? 28 : two ? 140 : 96));
  const leafW = Math.floor(two ? Math.min(availW, leafH * 1.45, 1240) : Math.min(availW, 700));
  // The margin around the text on each page, the spine side included.
  const padX = stage.w < 600 ? 24 : two ? Math.round(Math.min(64, leafW * 0.045)) : 52;
  marginRef.current = padX;

  /* ---------- open the book ---------- */
  const flashRef = useRef<(m: string) => void>(() => {});
  useEffect(() => {
    let live = true;
    let rendition: Rendition | null = null;
    let ebook: EpubBook | null = null;
    (async () => {
      try {
        const buf = await fetch(loaded.file).then((r) => {
          if (!r.ok) throw new Error("The book's file couldn't be downloaded.");
          return r.arrayBuffer();
        });
        if (!live) return;
        ebook = ePub(buf);
        bookRef.current = ebook;
        await ebook.ready;
        if (!live || !viewRef.current) return;
        setSections((ebook.spine as unknown as { spineItems: unknown[] }).spineItems.length);
        ebook.loaded.navigation
          .then((nav) => {
            const flat: Array<{ href: string; label: string }> = [];
            const walk = (items: typeof nav.toc) =>
              items.forEach((i) => {
                flat.push({ href: i.href.split("#")[0], label: i.label.trim() });
                if (i.subitems?.length) walk(i.subitems);
              });
            walk(nav.toc);
            if (live) setToc(flat);
          })
          .catch(() => {});

        rendition = ebook.renderTo(viewRef.current, {
          width: "100%",
          height: "100%",
          flow: "paginated",
          spread: "auto",
          minSpreadWidth: 760,
          allowScriptedContent: false,
          // epub.js gives each page half the gap on both sides: one margin per edge.
          gap: marginRef.current * 2,
        } as Parameters<EpubBook["renderTo"]>[1]);
        rendRef.current = rendition;
        for (const t of THEMES) {
          const c = INK[t];
          rendition.themes.register(t, {
            "html, body": { background: "transparent !important", color: `${c.ink} !important` },
            body: { "-webkit-font-smoothing": "antialiased", "text-rendering": "optimizeLegibility" },
            "p, li, span, div, blockquote, h1, h2, h3, h4, h5, h6, td, th, dd, dt, em, strong, i, b, small, cite, figcaption, section":
              { color: "inherit !important", "background-color": "transparent !important" },
            "a, a:link, a:visited": { color: `${c.link} !important` },
            "::selection": { background: c.select },
          });
        }

        rendition.on("relocated", (loc: Location) => {
          if (turnDir.current) {
            playTurn(turnDir.current);
            turnDir.current = 0;
          }
          const pct = ebook!.locations.length() ? ebook!.locations.percentageFromCfi(loc.start.cfi) : null;
          const same = loc.end.index === loc.start.index;
          setPlace({
            cfi: loc.start.cfi,
            section: loc.start.index + 1,
            atStart: !!loc.atStart,
            atEnd: !!loc.atEnd,
            percent: pct ?? loc.start.index / Math.max(1, (ebook!.spine as unknown as { spineItems: unknown[] }).spineItems.length),
            pageA: loc.start.displayed.page,
            pageB: same ? loc.end.displayed.page : loc.start.displayed.page,
            pagesHere: loc.start.displayed.total,
          });
          // The reader moved (not read-aloud): read-aloud follows to this page.
          const moved = lastCfi.current !== loc.start.cfi;
          lastCfi.current = loc.start.cfi;
          if (readerMoved.current && moved) {
            readerMoved.current = false;
            following.current = true;
            window.setTimeout(() => followRef.current(), 0);
          }
        });
        rendition.on("selected", (cfi: string, contents: Contents) => {
          const range = contents.range(cfi);
          const text = range?.toString().replace(/\s+/g, " ").trim();
          const r = range && screenRect(contents, range);
          if (!text || !r) return;
          setActive(null);
          setPending({ cfi, text, section: ((contents as unknown as { sectionIndex: number }).sectionIndex ?? 0) + 1, x: r.left + r.width / 2, y: r.top });
        });
        rendition.on("keydown", (e: KeyboardEvent) => keyRef.current(e));
        rendition.on("mousemove", () => wakeRef.current?.());
        rendition.on("click", (e: MouseEvent) => {
          // Runs after a highlight's own click, so tapping one isn't undone here.
          window.setTimeout(() => {
            if (Date.now() - hlClickAt.current < 300) return;
            const sel = (e.view as Window | null)?.getSelection();
            if (sel && !sel.isCollapsed) return;
            setPending(null);
            if (activeRef.current) setActive(null);
            else tapToTurn(e);
          }, 0);
        });
        rendition.on("touchstart", (e: TouchEvent) => {
          const t = e.touches[0];
          touch.current = e.touches.length === 1 ? { x: t.clientX, y: t.clientY } : null;
        });
        rendition.on("touchend", (e: TouchEvent) => {
          const s = touch.current;
          touch.current = null;
          const t = e.changedTouches[0];
          if (!s || !t) return;
          const sel = (e.view as Window | null)?.getSelection();
          if (sel && !sel.isCollapsed) return;
          const dx = t.clientX - s.x;
          if (Math.abs(dx) > 60 && Math.abs(t.clientY - s.y) < 60) turnRef.current(dx < 0 ? 1 : -1);
        });

        try {
          await rendition.display(book.location || undefined);
        } catch {
          await rendition.display();
        }
        if (!live) return;
        setReady(true);

        // Each chapter's length, for page numbers. Kept for next time.
        const charsKey = `folio:chars:${bookId}:${book.page_count}`;
        let lengths: number[] | null = null;
        try {
          lengths = JSON.parse(storage.get(charsKey, "null"));
        } catch {}
        if (!lengths) {
          const items = (ebook.spine as unknown as { spineItems: Array<{ load: (r: unknown) => Promise<Element> }> }).spineItems;
          lengths = [];
          for (const item of items) {
            if (!live) return;
            try {
              const el = await item.load(ebook.load.bind(ebook));
              const body = el.querySelector("body") ?? el;
              lengths.push((body.textContent ?? "").replace(/\s+/g, " ").trim().length);
            } catch {
              lengths.push(0);
            }
          }
          storage.set(charsKey, JSON.stringify(lengths));
        }
        if (!live) return;
        setChapterChars(lengths);

        // Page-independent positions, for the progress bar. Kept for next time.
        const key = `folio:locs:${bookId}:${book.page_count}`;
        const saved = storage.get(key, "");
        if (saved) {
          try {
            ebook.locations.load(saved);
          } catch {}
        }
        if (!ebook.locations.length()) {
          await new Promise((r) => window.setTimeout(r, 400));
          if (!live) return;
          await ebook.locations.generate(1400);
          storage.set(key, ebook.locations.save());
        }
        if (!live) return;
        setLocationsReady(true);
        const cur = rendition.currentLocation() as unknown as Location | undefined;
        if (cur?.start) setPlace((p) => (p ? { ...p, percent: ebook!.locations.percentageFromCfi(cur.start.cfi) } : p));
      } catch (e) {
        if (live) setFailed((e as Error).message || "This EPUB couldn't be read.");
      }
    })();
    return () => {
      live = false;
      rendition?.destroy();
      ebook?.destroy();
      rendRef.current = null;
      bookRef.current = null;
      shown.current.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded.file]);

  // Size, theme, spread and text size follow the controls.
  useEffect(() => {
    const r = rendRef.current;
    const el = viewRef.current;
    if (!ready || !r || !el) return;
    r.spread(two ? "auto" : "none", 760);
    (r as unknown as { manager?: { settings: { gap: number } } }).manager!.settings.gap = padX * 2;
    // After layout settles, so epub.js measures the final page size.
    const t = window.setTimeout(() => r.resize(el.clientWidth, el.clientHeight), 60);
    return () => window.clearTimeout(t);
  }, [ready, two, leafW, leafH, padX]);
  useEffect(() => {
    if (ready) rendRef.current?.themes.select(theme);
  }, [ready, theme]);
  useEffect(() => {
    if (ready) rendRef.current?.themes.fontSize(`${size}%`);
  }, [ready, size]);

  // Save the place, quietly.
  useEffect(() => {
    if (!place) return;
    const t = window.setTimeout(() => {
      store
        .saveProgress({ location: place.cfi, progress: Math.round(place.percent * 1000) / 1000, last_page: place.section })
        .catch(() => {});
    }, 800);
    return () => window.clearTimeout(t);
  }, [place, store]);

  /* ---------- navigation ---------- */
  const clearTransient = () => {
    setPending(null);
    setActive(null);
    contentsOf(rendRef.current).forEach((c) => (c.window as Window).getSelection()?.removeAllRanges());
  };
  /** The same turn as a PDF spread: the new pages slide in, a single page swings from the spine. */
  function playTurn(dir: number) {
    const el = bookElRef.current;
    if (!el) return;
    el.classList.remove("turn-fwd", "turn-back");
    void el.offsetWidth; // restart the animation
    el.classList.add(dir > 0 ? "turn-fwd" : "turn-back");
  }
  const flipRef = useRef<FlipControl | null>(null);
  const flipBusy = useRef(false);
  useEffect(() => () => flipRef.current?.cancel(), []);
  /** A turn by the reader: the page curls over the spine onto the next pages. */
  const turn = async (dir: 1 | -1) => {
    const p = placeRef.current;
    const r = rendRef.current;
    if (!r || (dir > 0 && p?.atEnd) || (dir < 0 && p?.atStart) || flipBusy.current) return;
    clearTransient();
    readerMoved.current = true;
    const host = stageRef.current;
    const src = bookElRef.current;
    if (!flipsAllowed() || !host || !src) {
      turnDir.current = dir;
      if (dir > 0) r.next();
      else r.prev();
      return;
    }
    flipRef.current?.cancel();
    flipBusy.current = true;
    let flip: FlipControl | null = null;
    try {
      flip = await prepareFlip({ host, source: src, snapshot: epubSnapshot(src), dir, two });
      flipRef.current = flip;
      await (dir > 0 ? r.next() : r.prev());
    } catch {
      flip?.cancel();
    } finally {
      flipBusy.current = false;
    }
    if (flip && flipRef.current === flip)
      requestAnimationFrame(() =>
        flip!.play().then(() => {
          if (flipRef.current === flip) flipRef.current = null;
        }),
      );
  };
  // Dragging a page by its edge: it curls under the hand.
  const canTurn = (dir: 1 | -1) => {
    const p = placeRef.current;
    return !!rendRef.current && !flipBusy.current && flipsAllowed() && !(dir > 0 ? p?.atEnd : p?.atStart);
  };
  const grab = useDragTurn({
    canTurn,
    begin: async (dir) => {
      const r = rendRef.current;
      const host = stageRef.current;
      const src = bookElRef.current;
      if (!r || !host || !src) return null;
      clearTransient();
      readerMoved.current = true;
      flipRef.current?.cancel();
      flipBusy.current = true;
      const flip = await prepareFlip({ host, source: src, snapshot: epubSnapshot(src), dir, two });
      flipRef.current = flip;
      try {
        await (dir > 0 ? r.next() : r.prev());
      } catch {}
      return flip;
    },
    revert: async (dir) => {
      try {
        await (dir > 0 ? rendRef.current?.prev() : rendRef.current?.next());
      } catch {}
    },
    done: () => {
      flipRef.current = null;
      flipBusy.current = false;
    },
    tap: (dir) => turnRef.current(dir),
    span: () => (bookElRef.current?.getBoundingClientRect().width ?? 600) * (two ? 1 : 0.9),
  });
  const turnRef = useRef(turn);
  turnRef.current = turn;
  const next = () => turn(1);
  const prev = () => turn(-1);
  const goToSection = useCallback((n: number) => {
    const b = bookRef.current;
    const item = b?.spine.get(n - 1);
    if (item) rendRef.current?.display(item.href);
  }, []);
  const goToPercent = (p: number) => {
    const b = bookRef.current;
    if (!b) return;
    readerMoved.current = true;
    if (b.locations.length()) rendRef.current?.display(b.locations.cfiFromPercentage(Math.min(1, Math.max(0, p))));
    else goToSection(Math.min(sections, Math.max(1, Math.round(p * sections) + 1)));
  };

  function tapToTurn(e: MouseEvent) {
    const frame = (e.view as Window | null)?.frameElement?.getBoundingClientRect();
    const box = viewRef.current?.getBoundingClientRect();
    if (!frame || !box) return;
    const x = frame.left + e.clientX;
    const zone = Math.max(56, box.width * 0.14);
    if (x < box.left + zone) turnRef.current(-1);
    else if (x > box.right - zone) turnRef.current(1);
  }

  /* ---------- chrome ---------- */
  const wakeRef = useRef<() => void>(undefined);
  const wake = useCallback(() => {
    setChrome(true);
    window.clearTimeout(idle.current);
    idle.current = window.setTimeout(() => {
      if (!overChrome.current) setChrome(false);
    }, 2600);
  }, []);
  wakeRef.current = wake;
  useEffect(() => {
    wake();
    return () => window.clearTimeout(idle.current);
  }, [wake]);
  const showChrome = chrome || panelOpen || !ready;

  const flash = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((t) => (t === msg ? null : t)), msg.length > 40 ? 4200 : 1800);
  };
  flashRef.current = flash;

  /* ---------- read aloud ---------- */
  const sentenceCache = useRef(new Map<number, Promise<string[]>>());
  const sentencesFor = useCallback((unit: number) => {
    let p = sentenceCache.current.get(unit);
    if (!p) {
      const b = bookRef.current;
      const section = b?.spine.get(unit - 1);
      if (!b || !section) return Promise.resolve([] as string[]);
      p = (section.load(b.load.bind(b)) as unknown as Promise<Element>).then((el) => {
        const body = el.querySelector("body") ?? el;
        return sectionSentences(body);
      });
      sentenceCache.current.set(unit, p);
      p.catch(() => sentenceCache.current.delete(unit));
    }
    return p;
  }, []);
  const visible = useMemo(() => (place ? [place.section] : []), [place]);
  const pageEls = useRef(new Map<number, HTMLElement>());
  const narrGoTo = useCallback(
    (n: number) => {
      goToSection(n);
    },
    [goToSection],
  );
  /** The sentences of the chapter on screen, with where each one sits. */
  const located = async (contents: Contents, unit: number) => {
    const list = await sentencesFor(unit);
    const doc = contents.document as Document;
    let cached = spansCache.current.get(doc);
    if (!cached || cached.list !== list) {
      cached = { list, spans: locateSentences(doc, list) };
      spansCache.current.set(doc, cached);
    }
    return { doc, spans: cached.spans };
  };
  const onScreenNow = (contents: Contents, doc: Document, span: [number, number] | null) => {
    const range = span ? sentenceRange(doc, span) : null;
    const box = viewRef.current?.getBoundingClientRect();
    const frame = (contents.window as Window).frameElement?.getBoundingClientRect();
    if (!range || !box || !frame) return false;
    return [...range.getClientRects()].some((r) => {
      const x = frame.left + r.left + r.width / 2;
      return r.width > 0 && x > box.left && x < box.right;
    });
  };
  const chapterOnScreen = () => {
    // Straight from epub.js: right after a turn, our own state may lag a moment.
    const loc = rendRef.current?.currentLocation() as unknown as Location | undefined;
    const sec = loc?.start ? loc.start.index + 1 : placeRef.current?.section;
    const c = contentsOf(rendRef.current).find((x) => (x as unknown as { sectionIndex: number }).sectionIndex === (sec ?? 0) - 1);
    return c && sec ? { contents: c, unit: sec } : null;
  };
  // Read-aloud starts at the top of the page you're on, not the chapter.
  const pageStart = useCallback(async () => {
    const here = chapterOnScreen();
    if (!here) return null;
    const { doc, spans } = await located(here.contents, here.unit);
    const idx = spans.findIndex((sp) => onScreenNow(here.contents, doc, sp));
    return { page: here.unit, idx: Math.max(0, idx) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const onScreen = useCallback((pos: { page: number; idx: number }) => {
    const here = chapterOnScreen();
    if (!here || here.unit !== pos.page) return false;
    const doc = here.contents.document as Document;
    const cached = spansCache.current.get(doc);
    return cached ? onScreenNow(here.contents, doc, cached.spans[pos.idx] ?? null) : false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const narr = useNarrator({
    pdf: null,
    numPages: sections,
    visible,
    goTo: narrGoTo,
    pageStart,
    onScreen,
    pageEls,
    book: { title: book.title, author: book.author, cover: book.cover_url },
    onMessage: (m) => flashRef.current(m),
    serverVoices,
    sentencesFor,
  });

  followRef.current = () => {
    narr.followPage().finally(() => {
      following.current = false;
    });
  };

  /* ---------- page numbers ---------- */
  // A chapter's pages are counted exactly once it's on screen; the others are
  // estimated from their length and how much text fits on a page right now.
  const layoutKey = `${size}|${two}|${leafW}|${leafH}`;
  useEffect(() => {
    if (!place || !chapterChars) return;
    const chars = chapterChars[place.section - 1] ?? 0;
    const pages = place.pagesHere;
    if (!pages) return;
    setMeasured((m) =>
      m.key === layoutKey
        ? m.pages[place.section] === pages
          ? m
          : { key: m.key, pages: { ...m.pages, [place.section]: pages } }
        : { key: layoutKey, pages: { [place.section]: pages } },
    );
    if (chars > 200)
      setPerPage((pp) =>
        !pp || pp.key !== layoutKey || pages > pp.from ? { key: layoutKey, chars: chars / pages, from: pages } : pp,
      );
  }, [place, chapterChars, layoutKey]);

  const pageNumbers = useMemo(() => {
    if (!place || !chapterChars || !perPage || perPage.key !== layoutKey || measured.key !== layoutKey) return null;
    const count = (i: number) => measured.pages[i + 1] ?? Math.max(1, Math.round(chapterChars[i] / perPage.chars));
    let before = 0;
    for (let i = 0; i < place.section - 1; i++) before += count(i);
    let total = before;
    for (let i = place.section - 1; i < chapterChars.length; i++) total += count(i);
    return { a: before + place.pageA, b: before + place.pageB, total };
  }, [place, chapterChars, perPage, measured, layoutKey]);

  // Mark the sentence being read, and keep it on screen.
  const narrMark = useRef<string | null>(null);
  const spansCache = useRef(new WeakMap<Document, { list: string[]; spans: Array<[number, number] | null> }>());
  useEffect(() => {
    const r = rendRef.current;
    if (!r) return;
    if (narrMark.current) {
      try {
        r.annotations.remove(narrMark.current, "highlight");
      } catch {}
      narrMark.current = null;
    }
    const pos = narr.pos;
    if (!narr.open || !pos) return;
    let cancelled = false;
    (async () => {
      const contents = contentsOf(r).find((c) => (c as unknown as { sectionIndex: number }).sectionIndex === pos.page - 1);
      if (!contents) return;
      const list = await sentencesFor(pos.page);
      if (cancelled) return;
      const doc = contents.document as Document;
      let cached = spansCache.current.get(doc);
      if (!cached || cached.list !== list) {
        cached = { list, spans: locateSentences(doc, list) };
        spansCache.current.set(doc, cached);
      }
      const span = cached.spans[pos.idx];
      const range = span ? sentenceRange(doc, span) : null;
      if (!range) return;
      const cfi = contents.cfiFromRange(range);
      r.annotations.highlight(cfi, {}, () => {}, "epub-narr", {
        fill: theme === "night" ? NARR.night : NARR.day,
        "fill-opacity": "1",
      });
      narrMark.current = cfi;
      // Bring it into view only if no part of it is showing (a sentence can
      // begin at the foot of one page and finish on the next).
      if (!following.current && !onScreenNow(contents, doc, span)) r.display(cfi);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [narr.pos, narr.open, place?.cfi, theme]);

  /* ---------- highlights ---------- */
  const showActive = useCallback((id: number, anchor: string) => {
    hlClickAt.current = Date.now();
    const r = rendRef.current;
    for (const c of contentsOf(r)) {
      try {
        const range = c.range(anchor);
        const at = range && screenRect(c, range);
        if (at) {
          setPending(null);
          setActive({ id, x: at.left + at.width / 2, y: at.top });
          return;
        }
      } catch {}
    }
  }, []);

  useEffect(() => {
    const r = rendRef.current;
    if (!ready || !r) return;
    const want = new Map(highlights.filter((h) => h.anchor && h.id > 0).map((h) => [h.id, h]));
    for (const h of highlights) if (h.anchor && h.id < 0) want.set(h.id, h);
    for (const [id, s] of shown.current) {
      const h = want.get(id);
      if (!h || h.color !== s.color || s.theme !== theme || h.anchor !== s.anchor) {
        try {
          r.annotations.remove(s.anchor, "highlight");
        } catch {}
        shown.current.delete(id);
      }
    }
    const palette = theme === "night" ? HL.night : HL.day;
    for (const [id, h] of want) {
      if (shown.current.has(id) || !h.anchor) continue;
      const anchor = h.anchor;
      try {
        r.annotations.highlight(anchor, { id }, () => showActive(id, anchor), `epub-hl-${h.color}`, {
          fill: palette[h.color],
          "fill-opacity": "1",
          style: `mix-blend-mode: ${theme === "night" ? "screen" : "multiply"}`,
        });
        shown.current.set(id, { anchor, color: h.color, theme });
      } catch {}
    }
  }, [ready, highlights, theme, showActive]);

  function createHighlight(color: HighlightColor) {
    if (!pending) return;
    const p = pending;
    clearTransient();
    storage.set("folio:color", color);
    const id = tempId.current--;
    const draft: Highlight = {
      id,
      book: book.id,
      page: p.section,
      rects: [],
      anchor: p.cfi,
      text: p.text,
      color,
      note: "",
      created_at: new Date().toISOString(),
    };
    setHighlights((h) => [...h, draft]);
    store
      .addHighlight({ page: p.section, rects: [], anchor: p.cfi, text: p.text, color })
      .then((saved) => setHighlights((h) => h.map((x) => (x.id === id ? saved : x))))
      .catch(() => {
        setHighlights((h) => h.filter((x) => x.id !== id));
        flash("Couldn't save that highlight");
      });
  }

  const recolor = (id: number, color: HighlightColor) => {
    setHighlights((h) => h.map((x) => (x.id === id ? { ...x, color } : x)));
    if (id > 0) store.updateHighlight(id, { color }).catch(() => flash("Couldn't update"));
  };

  const remove = (id: number) => {
    const before = highlights;
    setHighlights((h) => h.filter((x) => x.id !== id));
    setActive(null);
    if (id > 0)
      store.deleteHighlight(id).catch(() => {
        setHighlights(before);
        flash("Couldn't remove");
      });
  };

  const copy = (text: string) => {
    navigator.clipboard?.writeText(text).then(
      () => flash("Copied"),
      () => flash("Copy failed"),
    );
    clearTransient();
  };

  /* ---------- keyboard ---------- */
  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else document.documentElement.requestFullscreen?.().catch(() => {});
  };
  const cycleTheme = () => setTheme((t) => THEMES[(THEMES.indexOf(t) + 1) % THEMES.length]);
  const sizeStep = (d: 1 | -1) =>
    setSize((s) => (d > 0 ? SIZES.find((x) => x > s) ?? s : [...SIZES].reverse().find((x) => x < s) ?? s));

  keyRef.current = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    if (!e.altKey && ["=", "+", "-", "_", "0"].includes(e.key)) {
      e.preventDefault();
      if (e.key === "0") setSize(100);
      else sizeStep(e.key === "-" || e.key === "_" ? -1 : 1);
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    wake();
    switch (e.key) {
      case "ArrowRight":
      case "ArrowDown":
      case "PageDown":
        e.preventDefault();
        next();
        break;
      case " ":
        e.preventDefault();
        if (e.shiftKey) prev();
        else next();
        break;
      case "ArrowLeft":
      case "ArrowUp":
      case "PageUp":
        e.preventDefault();
        prev();
        break;
      case "Home":
        readerMoved.current = true;
        goToSection(1);
        break;
      case "End":
        readerMoved.current = true;
        goToSection(sections);
        break;
      case "h":
        setPanelOpen((o) => !o);
        break;
      case "f":
        toggleFullscreen();
        break;
      case "t":
        cycleTheme();
        break;
      case "l":
        if (canListen) narr.toggle();
        break;
      case "[":
      case "]":
        if (narr.open) narr.setSpeed(narr.speed + (e.key === "]" ? 0.05 : -0.05));
        break;
      case "Escape":
        if (pending || active) clearTransient();
        else setPanelOpen(false);
        break;
      case "d":
        if (pending && canLookUp(pending.text)) {
          setLookup({ text: pending.text, x: pending.x, y: pending.y });
          clearTransient();
        }
        break;
      case "1":
      case "2":
      case "3":
      case "4":
        if (pending) createHighlight(COLORS[Number(e.key) - 1]);
        break;
    }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /* ---------- labels ---------- */
  const sectionLabel = useCallback(
    (n: number) => {
      const href = bookRef.current?.spine.get(n - 1)?.href?.split("#")[0];
      if (!href) return "";
      const hit = toc.find((t) => t.href === href || href.endsWith(t.href) || t.href.endsWith(href));
      return hit?.label ?? "";
    },
    [toc],
  );
  const order = useCallback((a: Highlight, b: Highlight) => {
    if (a.anchor && b.anchor) {
      try {
        return cfiCompare.compare(a.anchor, b.anchor);
      } catch {}
    }
    return a.page - b.page || a.id - b.id;
  }, []);

  const activeHl = active ? highlights.find((h) => h.id === active.id) : undefined;
  const readFraction = place?.percent ?? book.progress ?? 0;
  const leftEdges = edgeShadow(readFraction * 7, -1);
  const rightEdges = edgeShadow((1 - readFraction) * 7, 1);
  const percent = place ? Math.round(place.percent * 100) : 0;
  const chapter = place ? sectionLabel(place.section) : "";

  if (failed)
    return (
      <div className="reader" data-theme={theme}>
        <div className="reader-msg">
          <p className="serif">This book couldn&rsquo;t be opened.</p>
          <p className="muted">{failed}</p>
          <a href="/" className="pill">
            Back to the library
          </a>
        </div>
      </div>
    );

  return (
    <div className={`reader epub${showChrome ? " chrome-on" : ""}`} data-theme={theme} onMouseMove={wake} onTouchStart={wake}>
      <header className="topbar" onMouseEnter={() => (overChrome.current = true)} onMouseLeave={() => (overChrome.current = false)}>
        <a href="/" className="icon-btn" aria-label="Back to library" title="Library">
          <I.ArrowLeft />
        </a>
        <div className="topbar-title">
          <span className="serif">{book.title}</span>
          {book.author ? <span className="muted"> &middot; {book.author}</span> : null}
        </div>
        <div className="topbar-actions">
          <div className="zoom hide-sm" role="group" aria-label="Text size">
            <button className="icon-btn" onClick={() => sizeStep(-1)} disabled={size <= SIZES[0]} title="Smaller text (−)" aria-label="Smaller text">
              <I.Minus />
            </button>
            <button className="zoom-val" onClick={() => setSize(100)} title="Normal size (0)" aria-label="Normal text size">
              {size === 100 ? "Aa" : `${size}%`}
            </button>
            <button className="icon-btn" onClick={() => sizeStep(1)} disabled={size >= SIZES[SIZES.length - 1]} title="Larger text (+)" aria-label="Larger text">
              <I.Plus />
            </button>
          </div>
          <span className="bar-sep hide-sm" />
          {canListen && (
            <button
              className={`icon-btn${narr.open ? " on" : ""}`}
              onClick={() => (narr.open ? narr.close() : narr.toggle())}
              title={narr.open ? "Stop reading aloud" : "Read aloud (L)"}
              aria-label="Read aloud"
            >
              <I.Headphones />
            </button>
          )}
          <button className={`icon-btn${panelOpen ? " on" : ""}`} onClick={() => setPanelOpen((o) => !o)} title="Highlights (H)" aria-label="Highlights">
            <I.Marker />
            {highlights.length > 0 && <span className="badge">{highlights.length}</span>}
          </button>
          {stage.w >= 900 && (
            <button
              className="icon-btn"
              onClick={() => setLayout((l) => (l === "auto" ? "single" : "auto"))}
              title={layout === "auto" ? "Single page" : "Two-page spread"}
              aria-label="Toggle layout"
            >
              {layout === "auto" ? <I.Single /> : <I.Spread />}
            </button>
          )}
          <button className="icon-btn" onClick={cycleTheme} title={`Theme: ${THEME_LABEL[theme]} (T)`} aria-label="Theme">
            {theme === "paper" ? <I.Sun /> : theme === "sepia" ? <I.Leaf /> : <I.Moon />}
          </button>
          <button className="icon-btn hide-sm" onClick={toggleFullscreen} title="Full screen (F)" aria-label="Full screen">
            <I.Expand />
          </button>
        </div>
      </header>

      <div className="stage" ref={stageRef}>
        <div className="epub-stage" style={{ padding: `${padY}px 20px` }}>
          <div ref={bookElRef} className={`epub-book ${two ? "two" : "one"}${ready ? "" : " loading"}`} style={{ width: leafW, height: leafH }}>
            {two ? (
              <>
                <div className="leaf left" style={{ width: leafW / 2, height: leafH, boxShadow: [...leftEdges, "var(--leaf-shadow)"].join(", ") }}>
                  {pageNumbers && <div className="folio-num">{pageNumbers.a}</div>}
                </div>
                <div className="leaf right" style={{ width: leafW / 2, height: leafH, boxShadow: [...rightEdges, "var(--leaf-shadow)"].join(", ") }}>
                  {pageNumbers && pageNumbers.b > pageNumbers.a && <div className="folio-num">{pageNumbers.b}</div>}
                </div>
              </>
            ) : (
              <div className="leaf single" style={{ width: leafW, height: leafH, boxShadow: [...leftEdges, ...rightEdges, "var(--leaf-shadow)"].join(", ") }}>
                {pageNumbers && <div className="folio-num">{pageNumbers.a}</div>}
              </div>
            )}
            {ready && (
              <>
                <div className="turn-grab left" style={{ width: Math.max(24, padX - 8) }} {...grab(-1)} />
                <div className="turn-grab right" style={{ width: Math.max(24, padX - 8) }} {...grab(1)} />
              </>
            )}
            <div ref={viewRef} className="epub-frame" style={{ top: Math.round(padY * 0.55) + 8, bottom: Math.round(padY * 0.55) + 8 }} />
            {!ready && <div className="book-skeleton epub-skeleton" />}
          </div>
        </div>
        {ready && (
          <>
            <button className="turn-hint left" onClick={prev} disabled={place?.atStart} aria-label="Previous page">
              <I.ChevronLeft width={22} height={22} />
            </button>
            <button className="turn-hint right" onClick={next} disabled={place?.atEnd} aria-label="Next page">
              <I.ChevronRight width={22} height={22} />
            </button>
          </>
        )}
      </div>

      <footer className="bottombar" onMouseEnter={() => (overChrome.current = true)} onMouseLeave={() => (overChrome.current = false)}>
        <div className="bottom-meta">
          <span>
            {pageNumbers ? (pageNumbers.b > pageNumbers.a ? `${pageNumbers.a}–${pageNumbers.b}` : pageNumbers.a) : "–"}
            <span className="muted"> of {pageNumbers?.total ?? "–"}</span>
          </span>
          <span className="muted epub-chapter">
            {place?.atEnd ? "The end" : [chapter, place ? `${percent}%` : ""].filter(Boolean).join(" · ")}
          </span>
        </div>
        <input
          className="scrub"
          type="range"
          min={0}
          max={1000}
          value={Math.round((place?.percent ?? 0) * 1000)}
          onChange={(e) => goToPercent(Number(e.target.value) / 1000)}
          style={{ "--p": `${(place?.percent ?? 0) * 100}%` } as React.CSSProperties}
          aria-label="Position in book"
        />
      </footer>
      <div className="progress-line" style={{ transform: `scaleX(${place?.percent ?? 0})` }} />

      {pending && (
        <div className="pop" style={{ left: pending.x, top: pending.y }} onMouseDown={(e) => e.preventDefault()} onMouseUp={(e) => e.stopPropagation()}>
          {COLORS.map((c, i) => (
            <button key={c} className={`swatch c-${c}`} onClick={() => createHighlight(c)} title={`Highlight (${i + 1})`} aria-label={`Highlight ${c}`} />
          ))}
          <span className="pop-sep" />
          {canListen && (
            <button
              className="pop-btn"
              onClick={() => {
                const p = pending;
                clearTransient();
                narr.startFromText(p.section, p.text);
              }}
              title="Read aloud from here"
              aria-label="Read aloud from here"
            >
              <I.Speaker width={16} height={16} />
            </button>
          )}
          {canLookUp(pending.text) && (
            <button
              className="pop-btn"
              onClick={() => {
                const at = { text: pending.text, x: pending.x, y: pending.y };
                clearTransient();
                setLookup(at);
              }}
              title="Look up (D)"
              aria-label="Look up meaning"
            >
              <I.Define width={16} height={16} />
            </button>
          )}
          <button className="pop-btn" onClick={() => copy(pending.text)} title="Copy" aria-label="Copy">
            <I.Copy width={16} height={16} />
          </button>
        </div>
      )}

      {activeHl && active && (
        <div className="pop" style={{ left: active.x, top: active.y }} onMouseUp={(e) => e.stopPropagation()}>
          {COLORS.map((c) => (
            <button key={c} className={`swatch c-${c}${activeHl.color === c ? " on" : ""}`} onClick={() => recolor(activeHl.id, c)} aria-label={`Make ${c}`} />
          ))}
          <span className="pop-sep" />
          <button className="pop-btn" onClick={() => copy(activeHl.text)} title="Copy" aria-label="Copy">
            <I.Copy width={16} height={16} />
          </button>
          <button className="pop-btn" onClick={() => remove(activeHl.id)} title="Remove highlight" aria-label="Remove highlight">
            <I.Trash width={16} height={16} />
          </button>
        </div>
      )}

      <HighlightsPanel
        open={panelOpen}
        title={book.title}
        highlights={highlights}
        onClose={() => setPanelOpen(false)}
        onJump={(h) => {
          if (h.anchor) {
            readerMoved.current = true;
            rendRef.current?.display(h.anchor);
          }
          if (stage.w < 900) setPanelOpen(false);
        }}
        onRemove={remove}
        placeOf={(h) => sectionLabel(h.page)}
        order={order}
      />

      {narr.open && <NarratorBar n={narr} lifted={showChrome} />}
      {lookup && <WordLookup text={lookup.text} x={lookup.x} y={lookup.y} onClose={() => setLookup(null)} />}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
