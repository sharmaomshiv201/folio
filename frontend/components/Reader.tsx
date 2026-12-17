"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Document, Page, pdfjs } from "react-pdf";
import "react-pdf/dist/Page/TextLayer.css";
import { ApiError, COLORS, storage, type Book, type Highlight, type HighlightColor } from "@/lib/api";
import type { PdfLike } from "@/lib/narration";
import { hitTest, partsFromSelection, type PagePart } from "@/lib/selection";
import { useSession } from "@/lib/session";
import { storeFor } from "@/lib/store";
import { canRunNatural } from "@/lib/naturalVoice";
import { flipsAllowed, pdfSnapshot, prepareFlip, type FlipControl } from "@/lib/pageFlip";
import { canLookUp } from "@/lib/lookup";
import { useDragTurn } from "@/lib/useDragTurn";
import WordLookup from "./WordLookup";
import { useNarrator } from "@/lib/useNarrator";
import HighlightsPanel from "./HighlightsPanel";
import NarratorBar from "./NarratorBar";
import * as I from "./icons";

// Copied into /public by scripts/copy-pdf-worker.mjs; must be set in this module.
pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

type Theme = "paper" | "sepia" | "night";
type Layout = "auto" | "single";
const THEMES: Theme[] = ["paper", "sepia", "night"];
const THEME_LABEL: Record<Theme, string> = { paper: "Paper", sepia: "Sepia", night: "Night" };

const ZMIN = 1;
const ZMAX = 3;
const ZOOM_STEPS = [1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const clampZ = (z: number) => Math.min(ZMAX, Math.max(ZMIN, Math.round(z * 100) / 100));
// Keep each page canvas under ~14 MP (Safari drops canvases past 16.7 MP).
const MAX_CANVAS_PX = 14e6;

const leftOf = (p: number) => (p <= 1 ? 1 : p % 2 === 0 ? p : p - 1);

/** Stacked hairlines on a leaf's outer edge: the thickness of pages read / left. */
function edgeShadow(count: number, side: -1 | 1) {
  const n = Math.max(0, Math.min(7, Math.round(count)));
  return Array.from({ length: n }, (_, i) => {
    const k = i + 1;
    return `${side * k * 1.6}px ${k * 0.5}px 0 -${0.3 + k * 0.1}px var(--edge-${k % 2})`;
  });
}

type Popover = { parts: PagePart[]; x: number; y: number };
type Active = { id: number; x: number; y: number };

type Loaded = { book: Book; file: string; highlights: Highlight[] };

export default function Reader({ bookId, loaded }: { bookId: string; loaded?: Loaded }) {
  const store = useMemo(() => storeFor(bookId), [bookId]);
  const { session } = useSession();
  // Read-aloud can be switched off on the server (e.g. online on a small server).
  const serverVoices = session?.read_aloud === true;
  // Online, voices are made in the browser, so any modern browser can listen.
  const [browserCanListen, setBrowserCanListen] = useState(false);
  useEffect(() => setBrowserCanListen(canRunNatural()), []);
  const canListen = session != null && (serverVoices || browserCanListen);
  const [book, setBook] = useState<Book | null>(null);
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  const [error, setError] = useState<{ message: string; signIn?: boolean } | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [aspect, setAspect] = useState(0.68);
  const [page, setPage] = useState(1);
  const [dir, setDir] = useState<1 | -1>(1);
  // A page curl in progress: the spread underneath doesn't slide in as well.
  const [flipping, setFlipping] = useState(false);
  const [lookup, setLookup] = useState<{ text: string; x: number; y: number } | null>(null);
  const flipRef = useRef<FlipControl | null>(null);
  const bookElRef = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const [theme, setTheme] = useState<Theme>("paper");
  const [layout, setLayout] = useState<Layout>("auto");
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [chrome, setChrome] = useState(true);
  const [panelOpen, setPanelOpen] = useState(false);
  const [pending, setPending] = useState<Popover | null>(null);
  const [active, setActive] = useState<Active | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pdfDoc, setPdfDoc] = useState<PdfLike | null>(null);

  const stageRef = useRef<HTMLDivElement>(null);
  const pageEls = useRef(new Map<number, HTMLElement>());
  const idle = useRef<number | undefined>(undefined);
  const overChrome = useRef(false);
  const hadSelection = useRef(false);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const tempId = useRef(-1);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const zoomerRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef(1);
  zoomRef.current = zoom;
  const anchor = useRef<{ px: number; py: number; ax: number; ay: number; w: number } | null>(null);
  const gesture = useRef<{ active: boolean; scale: number; timer?: number }>({ active: false, scale: 1 });

  /* ---------- load ---------- */
  useEffect(() => {
    setTheme(storage.get("folio:theme", "paper") as Theme);
    setLayout(storage.get("folio:layout", "auto") as Layout);
    setZoom(clampZ(Number(storage.get("folio:zoom", "1")) || 1));
    (loaded ? Promise.resolve(loaded) : store.load())
      .then(({ book: b, file, highlights: hl }) => {
        setBook(b);
        setFileUrl(file);
        setPage(Math.max(1, b.last_page));
        setHighlights(hl);
        document.title = `${b.title} · Folio`;
      })
      .catch((e: Error) => {
        const denied = e instanceof ApiError && (e.status === 403 || e.status === 401);
        const missing = e instanceof ApiError && e.status === 404;
        setError({
          message: denied
            ? "Sign in to open the books in your library."
            : missing
              ? "This book isn't in your library."
              : e.message,
          signIn: denied,
        });
      });
    // A book loaded by the page wrapper is freed by it.
    return () => {
      if (!loaded) store.dispose();
    };
  }, [store, loaded]);

  useEffect(() => storage.set("folio:theme", theme), [theme]);
  useEffect(() => storage.set("folio:layout", layout), [layout]);
  useEffect(() => storage.set("folio:zoom", String(zoom)), [zoom]);

  /* ---------- geometry ---------- */
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) =>
      setStage({ w: e.contentRect.width, h: e.contentRect.height }),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, [book]);

  const two = layout === "auto" && stage.w >= 940 && numPages > 1 && aspect < 1;
  const padY = stage.h < 640 ? 34 : 64;
  const availH = Math.max(200, stage.h - padY * 2 - 26);
  const availW = Math.max(200, stage.w - (stage.w < 600 ? 28 : two ? 140 : 96));
  const fitW = Math.floor(Math.min(availH * aspect, two ? availW / 2 : availW));
  const pageW = Math.floor(fitW * zoom);
  const pageH = Math.floor(pageW / aspect);
  const dpr = Math.min(
    typeof window === "undefined" ? 1 : window.devicePixelRatio || 1,
    Math.sqrt(MAX_CANVAS_PX / Math.max(1, pageW * pageH)),
  );

  const slots: (number | null)[] = useMemo(() => {
    if (!numPages) return [];
    if (!two) return [page];
    if (page <= 1) return [null, 1];
    const l = leftOf(page);
    return [l, l + 1 <= numPages ? l + 1 : null];
  }, [numPages, two, page]);

  const visible = slots.filter((p): p is number => p !== null);
  const lastVisible = visible.length ? Math.max(...visible) : page;
  const progress = numPages ? lastVisible / numPages : 0;
  const spreadId = useCallback((p: number) => (two ? leftOf(p) : p), [two]);

  /* ---------- zoom ---------- */
  // Pages are re-rendered at the new size (never stretched), and the point
  // under the cursor or fingers stays put while zooming.
  const setAnchor = useCallback((clientX?: number, clientY?: number) => {
    const sc = scrollerRef.current;
    const zm = zoomerRef.current;
    if (!sc || !zm) return null;
    const r = sc.getBoundingClientRect();
    const ax = (clientX ?? r.left + r.width / 2) - r.left;
    const ay = (clientY ?? r.top + r.height / 2) - r.top;
    const a = {
      px: sc.scrollLeft + ax - zm.offsetLeft,
      py: sc.scrollTop + ay - zm.offsetTop,
      ax,
      ay,
      w: zm.offsetWidth,
    };
    anchor.current = a;
    return a;
  }, []);

  /** Keep the current pixels on screen while the sharper render comes in. */
  const snapshotPages = useCallback(() => {
    zoomerRef.current?.querySelectorAll<HTMLCanvasElement>(".react-pdf__Page__canvas").forEach((c) => {
      const host = c.parentElement;
      if (!host || !c.width || c.style.visibility === "hidden") return;
      host.querySelectorAll(".ghost").forEach((g) => g.remove());
      const g = document.createElement("canvas");
      g.className = "ghost";
      g.width = c.width;
      g.height = c.height;
      g.getContext("2d")?.drawImage(c, 0, 0);
      host.prepend(g);
      window.setTimeout(() => g.remove(), 4000);
    });
  }, []);

  const endPreview = () => {
    const zm = zoomerRef.current;
    if (zm) {
      zm.style.transform = "";
      zm.classList.remove("previewing");
    }
  };

  const commitZoom = useCallback(
    (target: number, clientX?: number, clientY?: number) => {
      const z = clampZ(target);
      if (z === zoomRef.current) {
        endPreview();
        anchor.current = null;
        return;
      }
      if (!anchor.current) setAnchor(clientX, clientY);
      snapshotPages();
      endPreview();
      setPending(null);
      setActive(null);
      setZoom(z);
      wakeRef.current?.();
    },
    [setAnchor, snapshotPages],
  );

  const zoomStep = (dir: 1 | -1) => {
    const z = zoomRef.current;
    const nextZ =
      dir > 0
        ? ZOOM_STEPS.find((s) => s > z + 0.01) ?? ZMAX
        : [...ZOOM_STEPS].reverse().find((s) => s < z - 0.01) ?? ZMIN;
    commitZoom(nextZ);
  };

  // After the re-render, scroll so the anchored point lands where it was.
  useLayoutEffect(() => {
    const a = anchor.current;
    const sc = scrollerRef.current;
    const zm = zoomerRef.current;
    if (!a || !sc || !zm) return;
    anchor.current = null;
    const ratio = zm.offsetWidth / a.w;
    sc.scrollLeft = zm.offsetLeft + a.px * ratio - a.ax;
    sc.scrollTop = zm.offsetTop + a.py * ratio - a.ay;
  }, [pageW]);

  // Trackpad pinch (ctrl+wheel), ⌘/ctrl + scroll, and two-finger touch pinch.
  useEffect(() => {
    const sc = scrollerRef.current;
    if (!sc) return;
    const g = gesture.current;

    const start = (x: number, y: number) => {
      const a = setAnchor(x, y);
      const zm = zoomerRef.current;
      if (!a || !zm) return false;
      g.active = true;
      g.scale = 1;
      zm.style.transformOrigin = `${a.px}px ${a.py}px`;
      zm.classList.add("previewing");
      return true;
    };
    const preview = (scale: number) => {
      const z = clampZ(zoomRef.current * scale);
      g.scale = z / zoomRef.current;
      if (zoomerRef.current) zoomerRef.current.style.transform = `scale(${g.scale})`;
    };
    const finish = () => {
      g.active = false;
      commitZoom(zoomRef.current * g.scale);
    };

    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      if (!g.active && !start(e.clientX, e.clientY)) return;
      const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      preview(g.scale * Math.exp(-delta * 0.01));
      window.clearTimeout(g.timer);
      g.timer = window.setTimeout(finish, 180);
    };

    let pinch: { d: number } | null = null;
    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 2) return;
      const [a, b] = [e.touches[0], e.touches[1]];
      if (start((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2)) pinch = { d: dist(e.touches) };
    };
    const onTouchMove = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      preview(dist(e.touches) / pinch.d);
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (!pinch || e.touches.length >= 2) return;
      pinch = null;
      finish();
    };

    sc.addEventListener("wheel", onWheel, { passive: false });
    sc.addEventListener("touchstart", onTouchStart, { passive: true });
    sc.addEventListener("touchmove", onTouchMove, { passive: false });
    sc.addEventListener("touchend", onTouchEnd);
    sc.addEventListener("touchcancel", onTouchEnd);
    return () => {
      window.clearTimeout(g.timer);
      sc.removeEventListener("wheel", onWheel);
      sc.removeEventListener("touchstart", onTouchStart);
      sc.removeEventListener("touchmove", onTouchMove);
      sc.removeEventListener("touchend", onTouchEnd);
      sc.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [book, setAnchor, commitZoom]);

  /* ---------- navigation ---------- */
  const clearTransient = () => {
    setPending(null);
    setActive(null);
    window.getSelection()?.removeAllRanges();
  };

  const goTo = useCallback(
    (target: number) => {
      if (!numPages) return;
      const t = Math.min(numPages, Math.max(1, Math.round(target)));
      if (spreadId(t) === spreadId(page)) return;
      setDir(t > page ? 1 : -1);
      setPage(t);
      clearTransient();
    },
    [numPages, page, spreadId],
  );

  /** Lays the curl over the open pages and moves to `t` underneath it. */
  const beginTurn = useCallback(
    async (t: number): Promise<FlipControl | null> => {
      const host = stageRef.current;
      const src = bookElRef.current;
      if (!host || !src) return null;
      flipRef.current?.cancel();
      const flip = await prepareFlip({ host, source: src, snapshot: pdfSnapshot(src), dir: t > page ? 1 : -1, two });
      flipRef.current = flip;
      setFlipping(true);
      goTo(t);
      return flip;
    },
    [page, two, goTo],
  );

  /** A turn by the reader: the page curls over, then the spread underneath shows. */
  const turnTo = useCallback(
    async (target: number) => {
      const t = Math.min(numPages, Math.max(1, Math.round(target)));
      if (!numPages || spreadId(t) === spreadId(page)) return;
      if (!flipsAllowed() || !stageRef.current || !bookElRef.current || zoomRef.current > 1) return goTo(t);
      const flip = await beginTurn(t);
      if (!flip) return goTo(t);
      requestAnimationFrame(() =>
        requestAnimationFrame(() =>
          flip.play().then(() => {
            if (flipRef.current !== flip) return;
            flipRef.current = null;
            setFlipping(false);
          }),
        ),
      );
    },
    [numPages, page, goTo, spreadId, beginTurn],
  );
  useEffect(() => () => flipRef.current?.cancel(), []);

  /** The page a turn would open, or null at either end of the book. */
  const targetFor = (dir: 1 | -1): number | null => {
    if (!numPages) return null;
    if (!two) {
      const t = page + dir;
      return t >= 1 && t <= numPages ? t : null;
    }
    if (dir > 0) {
      const t = page <= 1 ? 2 : leftOf(page) + 2;
      return t <= numPages ? t : null;
    }
    if (page <= 1) return null;
    const l = leftOf(page) - 2;
    return l < 2 ? 1 : l;
  };
  // Dragging a page by its edge: it curls under the hand.
  const dragFrom = useRef(1);
  const grab = useDragTurn({
    canTurn: (d) => zoomRef.current <= 1 && flipsAllowed() && targetFor(d) !== null,
    begin: async (d) => {
      const t = targetFor(d);
      if (t === null) return null;
      dragFrom.current = page;
      return beginTurn(t);
    },
    revert: async (d) => {
      setDir(d > 0 ? -1 : 1);
      setPage(dragFrom.current);
      // Keep the curl up until the old pages are drawn again underneath.
      const start = performance.now();
      await new Promise<void>((res) => {
        const check = () => {
          const canvases = bookElRef.current?.querySelectorAll<HTMLCanvasElement>(".react-pdf__Page__canvas") ?? [];
          const drawn = canvases.length > 0 && [...canvases].every((c) => c.width > 0);
          if ((drawn && performance.now() - start > 80) || performance.now() - start > 900) res();
          else requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      });
    },
    done: () => {
      flipRef.current = null;
      setFlipping(false);
    },
    tap: (d) => (d > 0 ? next() : prev()),
    span: () => (bookElRef.current?.getBoundingClientRect().width ?? 600) * (two ? 1 : 0.9),
  });

  const next = useCallback(() => {
    if (!two) return turnTo(page + 1);
    if (page <= 1) return turnTo(2);
    if (leftOf(page) + 2 <= numPages) turnTo(leftOf(page) + 2);
  }, [two, page, numPages, turnTo]);

  const prev = useCallback(() => {
    if (!two) return turnTo(page - 1);
    if (page <= 1) return;
    const l = leftOf(page) - 2;
    turnTo(l < 2 ? 1 : l);
  }, [two, page, turnTo]);

  const spreadKey = numPages ? spreadId(page) : 0;
  useLayoutEffect(() => {
    if (zoomRef.current > 1) scrollerRef.current?.scrollTo({ top: 0 });
  }, [spreadKey]);

  /* ---------- read aloud ---------- */
  const flashRef = useRef<(m: string) => void>(() => {});
  const narr = useNarrator({
    pdf: pdfDoc,
    numPages,
    visible,
    goTo,
    pageEls,
    book: book ? { title: book.title, author: book.author, cover: book.cover_url } : null,
    onMessage: (m) => flashRef.current(m),
    serverVoices,
  });

  // When zoomed in, keep the sentence being read on screen.
  useEffect(() => {
    const c = narr.current;
    const sc = scrollerRef.current;
    const el = c ? pageEls.current.get(c.page) : undefined;
    if (!c || !sc || !el || zoomRef.current <= 1) return;
    const scRect = sc.getBoundingClientRect();
    const pageRect = el.getBoundingClientRect();
    const top = pageRect.top + c.rects[0].y * pageRect.height - scRect.top;
    const last = c.rects[c.rects.length - 1];
    const bottom = pageRect.top + (last.y + last.h) * pageRect.height - scRect.top;
    if (top < 90 || bottom > sc.clientHeight - 150)
      sc.scrollBy({ top: top - sc.clientHeight * 0.3, behavior: "smooth" });
  }, [narr.current]);

  // Save the place, quietly.
  useEffect(() => {
    if (!book || !numPages) return;
    const t = window.setTimeout(() => {
      store.saveProgress({ last_page: Math.min(page, numPages) }).catch(() => {});
    }, 600);
    return () => window.clearTimeout(t);
  }, [book, page, numPages, store]);

  /* ---------- chrome visibility ---------- */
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

  const showChrome = chrome || panelOpen || !numPages;

  /* ---------- keyboard ---------- */
  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else document.documentElement.requestFullscreen?.().catch(() => {});
  };
  const cycleTheme = () => setTheme((t) => THEMES[(THEMES.indexOf(t) + 1) % THEMES.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      // Zoom keys, with or without ⌘/ctrl (so the browser doesn't blow up the UI).
      if (!e.altKey && ["=", "+", "-", "_", "0"].includes(e.key) && !(e.key === "0" && pending)) {
        e.preventDefault();
        if (e.key === "0") commitZoom(1);
        else zoomStep(e.key === "-" || e.key === "_" ? -1 : 1);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const sc = scrollerRef.current;
      const zoomed = zoomRef.current > 1 && !!sc;
      const atBottom = !sc || sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2;
      const atTop = !sc || sc.scrollTop <= 1;
      switch (e.key) {
        case "ArrowRight":
          e.preventDefault();
          next();
          break;
        case "ArrowDown":
        case "ArrowUp":
          if (zoomed) {
            e.preventDefault();
            sc!.scrollBy({ top: e.key === "ArrowDown" ? 90 : -90, behavior: "smooth" });
          }
          break;
        case "PageDown":
        case " ": {
          e.preventDefault();
          const back = e.key === " " && e.shiftKey;
          // Zoomed in: read down the page first, then turn it.
          if (zoomed && !back && !atBottom) sc!.scrollBy({ top: sc!.clientHeight * 0.85, behavior: "smooth" });
          else if (zoomed && back && !atTop) sc!.scrollBy({ top: -sc!.clientHeight * 0.85, behavior: "smooth" });
          else back ? prev() : next();
          break;
        }
        case "ArrowLeft":
        case "PageUp":
          e.preventDefault();
          prev();
          break;
        case "Home":
          goTo(1);
          break;
        case "End":
          goTo(numPages);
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
        case "d": {
          const t = pending?.parts.map((p) => p.text).join(" ") ?? "";
          if (pending && canLookUp(t)) {
            setLookup({ text: t, x: pending.x, y: pending.y });
            clearTransient();
          }
          break;
        }
        case "1":
        case "2":
        case "3":
        case "4":
          if (pending) createHighlight(COLORS[Number(e.key) - 1]);
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /* ---------- selection & highlights ---------- */
  const readSelection = useCallback((): Popover | null => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return null;
    const parts = partsFromSelection(sel, pageEls.current);
    if (!parts.length) return null;
    const r = sel.getRangeAt(0).getBoundingClientRect();
    return { parts, x: r.left + r.width / 2, y: r.top };
  }, []);

  // Touch devices finish selections without a mouseup.
  useEffect(() => {
    if (!window.matchMedia("(pointer: coarse)").matches) return;
    let t: number | undefined;
    const onChange = () => {
      window.clearTimeout(t);
      t = window.setTimeout(() => {
        const p = readSelection();
        if (p) {
          setActive(null);
          setPending(p);
        }
      }, 400);
    };
    document.addEventListener("selectionchange", onChange);
    return () => document.removeEventListener("selectionchange", onChange);
  }, [readSelection]);

  const onPointerDown = () => {
    const sel = window.getSelection();
    hadSelection.current = !!sel && !sel.isCollapsed;
  };

  const onPointerUp = (e: React.MouseEvent) => {
    const { clientX: x, clientY: y } = e;
    requestAnimationFrame(() => {
      const p = readSelection();
      if (p) {
        setActive(null);
        setPending(p);
        return;
      }
      setPending(null);
      const hit = hitTest(x, y, pageEls.current, highlights);
      if (hit) {
        setActive({ id: hit.highlight.id, x, y: hit.top });
        return;
      }
      if (active) return setActive(null);
      if (hadSelection.current || zoomRef.current > 1) return;
      // Tap the outer margins to turn the page.
      const box = stageRef.current?.getBoundingClientRect();
      if (!box) return;
      const zone = Math.max(64, box.width * 0.16);
      if (x < box.left + zone) prev();
      else if (x > box.right - zone) next();
    });
  };

  const onTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    touch.current = e.touches.length === 1 && zoomRef.current <= 1 ? { x: t.clientX, y: t.clientY } : null;
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    const start = touch.current;
    touch.current = null;
    if (!start) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    if (Math.abs(dx) > 60 && Math.abs(dy) < 60) (dx < 0 ? next : prev)();
  };

  const flash = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((t) => (t === msg ? null : t)), msg.length > 40 ? 4200 : 1800);
  };
  flashRef.current = flash;

  function createHighlight(color: HighlightColor) {
    if (!pending || !book) return;
    const parts = pending.parts;
    setPending(null);
    window.getSelection()?.removeAllRanges();
    storage.set("folio:color", color);
    for (const part of parts) {
      const id = tempId.current--;
      const draft: Highlight = {
        id,
        book: book.id,
        page: part.page,
        rects: part.rects,
        text: part.text,
        color,
        note: "",
        created_at: new Date().toISOString(),
      };
      setHighlights((h) => [...h, draft]);
      store
        .addHighlight({ page: part.page, rects: part.rects, text: part.text, color })
        .then((saved) => setHighlights((h) => h.map((x) => (x.id === id ? saved : x))))
        .catch(() => {
          setHighlights((h) => h.filter((x) => x.id !== id));
          flash("Couldn't save that highlight");
        });
    }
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

  const byPage = useMemo(() => {
    const m = new Map<number, Highlight[]>();
    for (const h of highlights) m.set(h.page, [...(m.get(h.page) ?? []), h]);
    return m;
  }, [highlights]);

  const activeHl = active ? highlights.find((h) => h.id === active.id) : undefined;
  const pendingText = pending?.parts.map((p) => p.text).join(" ") ?? "";

  /* ---------- render ---------- */
  if (error)
    return (
      <div className="reader" data-theme={theme}>
        <div className="reader-msg">
          <p className="serif">This book couldn&rsquo;t be opened.</p>
          <p className="muted">{error.message}</p>
          {error.signIn ? (
            <a href={`/login?next=${encodeURIComponent(`/read/${bookId}`)}`} className="pill solid">
              Sign in
            </a>
          ) : (
            <a href="/" className="pill">Back to the library</a>
          )}
        </div>
      </div>
    );

  const grabW = Math.max(28, Math.round(pageW * 0.075));
  const leftSlot = slots[0];
  const rightSlot = slots.length > 1 ? slots[1] : slots[0];
  const readEdges = progress * 7;
  const leftEdges = edgeShadow(readEdges, -1);
  const rightEdges = edgeShadow((1 - progress) * 7, 1);

  return (
    <div
      className={`reader${showChrome ? " chrome-on" : ""}${zoom > 1 ? " is-zoomed" : ""}`}
      data-theme={theme}
      onMouseMove={wake}
      onTouchStart={wake}
    >
      <header
        className="topbar"
        onMouseEnter={() => (overChrome.current = true)}
        onMouseLeave={() => (overChrome.current = false)}
      >
        <a href="/" className="icon-btn" aria-label="Back to library" title="Library">
          <I.ArrowLeft />
        </a>
        <div className="topbar-title">
          <span className="serif">{book?.title ?? ""}</span>
          {book?.author ? <span className="muted"> &middot; {book.author}</span> : null}
        </div>
        <div className="topbar-actions">
          <div className="zoom hide-sm" role="group" aria-label="Zoom">
            <button className="icon-btn" onClick={() => zoomStep(-1)} disabled={zoom <= ZMIN} title="Zoom out (−)" aria-label="Zoom out">
              <I.Minus />
            </button>
            <button className="zoom-val" onClick={() => commitZoom(1)} title="Fit to screen (0)" aria-label="Fit to screen">
              {zoom > 1 ? `${Math.round(zoom * 100)}%` : "Fit"}
            </button>
            <button className="icon-btn" onClick={() => zoomStep(1)} disabled={zoom >= ZMAX} title="Zoom in (+)" aria-label="Zoom in">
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
          <button
            className={`icon-btn${panelOpen ? " on" : ""}`}
            onClick={() => setPanelOpen((o) => !o)}
            title="Highlights (H)"
            aria-label="Highlights"
          >
            <I.Marker />
            {highlights.length > 0 && <span className="badge">{highlights.length}</span>}
          </button>
          {stage.w >= 940 && numPages > 1 && (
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

      <div
        className="stage"
        ref={stageRef}
        onMouseDown={onPointerDown}
        onMouseUp={onPointerUp}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        <div
          className={`scroller${zoom > 1 ? " zoomed" : ""}`}
          ref={scrollerRef}
          style={{ padding: `${padY}px 20px` }}
          onScroll={() => {
            if (pending) setPending(null);
            if (active) setActive(null);
          }}
        >
        <div className="zoomer" ref={zoomerRef}>
        {book && fileUrl && (
          <Document
            file={fileUrl}
            suspense={false}
            loading={<div className="book-skeleton" style={{ width: pageW || 420, height: pageH || 600 }} />}
            error={<div className="reader-msg"><p className="serif">The PDF couldn&rsquo;t be read.</p></div>}
            onLoadSuccess={(pdf) => {
              setPdfDoc(pdf as unknown as PdfLike);
              setNumPages(pdf.numPages);
              setPage((p) => Math.min(p, pdf.numPages));
              pdf.getPage(1).then((p) => {
                const v = p.getViewport({ scale: 1 });
                setAspect(v.width / v.height);
              });
            }}
            className="doc"
          >
            {numPages > 0 && pageW > 0 && (
              <div
                key={`${spreadId(page)}-${two}`}
                ref={bookElRef}
                className={`book ${two ? "two" : "one"} turn-${flipping ? "none" : dir > 0 ? "fwd" : "back"}`}
              >
                {zoom <= 1 && (
                  <>
                    <div className="turn-grab left" style={{ width: grabW }} {...grab(-1)} />
                    <div className="turn-grab right" style={{ width: grabW }} {...grab(1)} />
                  </>
                )}
                {slots.map((pn, i) => {
                  const side = two ? (i === 0 ? "left" : "right") : "single";
                  const shadows =
                    side === "left" ? leftEdges
                    : side === "right" ? rightEdges
                    : [...leftEdges, ...rightEdges];
                  if (pn === null)
                    return <div key={`blank-${i}`} className="leaf blank" style={{ width: pageW, height: pageH }} />;
                  const isOuterLeft = pn === leftSlot && side !== "right";
                  const isOuterRight = pn === rightSlot && side !== "left";
                  return (
                    <div
                      key={pn}
                      className={`leaf ${side}`}
                      style={{
                        width: pageW,
                        minHeight: pageH,
                        boxShadow: [...shadows, "var(--leaf-shadow)"].join(", "),
                      }}
                      data-outer-left={isOuterLeft || undefined}
                      data-outer-right={isOuterRight || undefined}
                    >
                      <Page
                        pageNumber={pn}
                        width={pageW}
                        devicePixelRatio={dpr}
                        onRenderSuccess={() =>
                          pageEls.current.get(pn)?.querySelectorAll(".ghost").forEach((g) => g.remove())
                        }
                        renderAnnotationLayer={false}
                        renderTextLayer
                        loading={null}
                        inputRef={(el: HTMLDivElement | null) => {
                          if (el) pageEls.current.set(pn, el);
                          else pageEls.current.delete(pn);
                        }}
                      >
                        <div className="hl-layer" aria-hidden>
                          {(byPage.get(pn) ?? []).map((h) =>
                            h.rects.map((r, k) => (
                              <span
                                key={`${h.id}-${k}`}
                                className={`hl c-${h.color}${active?.id === h.id ? " is-active" : ""}`}
                                style={{
                                  left: `${r.x * 100}%`,
                                  top: `${r.y * 100}%`,
                                  width: `${r.w * 100}%`,
                                  height: `${r.h * 100}%`,
                                }}
                              />
                            )),
                          )}
                          {narr.current?.page === pn &&
                            narr.current.rects.map((r, k) => (
                              <span
                                key={`narr-${narr.pos?.idx}-${k}`}
                                className="narr"
                                style={{
                                  left: `${r.x * 100}%`,
                                  top: `${r.y * 100}%`,
                                  width: `${r.w * 100}%`,
                                  height: `${r.h * 100}%`,
                                }}
                              />
                            ))}
                        </div>
                      </Page>
                      <div className="folio-num">{pn}</div>
                    </div>
                  );
                })}
              </div>
            )}
          </Document>
        )}
        </div>
        </div>

        {numPages > 0 && (
          <>
            <button className="turn-hint left" onClick={prev} disabled={page <= 1} aria-label="Previous page" onMouseUp={(e) => e.stopPropagation()}>
              <I.ChevronLeft width={22} height={22} />
            </button>
            <button className="turn-hint right" onClick={next} disabled={lastVisible >= numPages} aria-label="Next page" onMouseUp={(e) => e.stopPropagation()}>
              <I.ChevronRight width={22} height={22} />
            </button>
          </>
        )}
      </div>

      <footer
        className="bottombar"
        onMouseEnter={() => (overChrome.current = true)}
        onMouseLeave={() => (overChrome.current = false)}
      >
        <div className="bottom-meta">
          <span>
            {numPages ? (visible.length > 1 ? `${visible[0]}–${visible[1]}` : lastVisible) : "–"}
            <span className="muted"> of {numPages || "–"}</span>
          </span>
          <span className="muted">
            {numPages ? (lastVisible >= numPages ? "The end" : `${numPages - lastVisible} pages left`) : ""}
          </span>
        </div>
        <input
          className="scrub"
          type="range"
          min={1}
          max={Math.max(1, numPages)}
          value={lastVisible}
          onChange={(e) => goTo(Number(e.target.value))}
          style={{ "--p": `${progress * 100}%` } as React.CSSProperties}
          aria-label="Page"
        />
      </footer>
      <div className="progress-line" style={{ transform: `scaleX(${progress})` }} />

      {pending && (
        <div
          className="pop"
          style={{ left: pending.x, top: pending.y }}
          onMouseDown={(e) => e.preventDefault()}
          onMouseUp={(e) => e.stopPropagation()}
        >
          {COLORS.map((c, i) => (
            <button key={c} className={`swatch c-${c}`} onClick={() => createHighlight(c)} title={`Highlight (${i + 1})`} aria-label={`Highlight ${c}`} />
          ))}
          <span className="pop-sep" />
          {canListen && (
            <button
              className="pop-btn"
              onClick={() => {
                const first = pending.parts[0];
                clearTransient();
                narr.startFromText(first.page, first.text);
              }}
              title="Read aloud from here"
              aria-label="Read aloud from here"
            >
              <I.Speaker width={16} height={16} />
            </button>
          )}
          {canLookUp(pendingText) && (
            <button
              className="pop-btn"
              onClick={() => {
                const at = { text: pendingText, x: pending.x, y: pending.y };
                clearTransient();
                setLookup(at);
              }}
              title="Look up (D)"
              aria-label="Look up meaning"
            >
              <I.Define width={16} height={16} />
            </button>
          )}
          <button className="pop-btn" onClick={() => copy(pendingText)} title="Copy" aria-label="Copy">
            <I.Copy width={16} height={16} />
          </button>
        </div>
      )}

      {activeHl && active && (
        <div className="pop" style={{ left: active.x, top: active.y }} onMouseUp={(e) => e.stopPropagation()}>
          {COLORS.map((c) => (
            <button
              key={c}
              className={`swatch c-${c}${activeHl.color === c ? " on" : ""}`}
              onClick={() => recolor(activeHl.id, c)}
              aria-label={`Make ${c}`}
            />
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
        title={book?.title ?? ""}
        highlights={highlights}
        onClose={() => setPanelOpen(false)}
        onJump={(h) => {
          goTo(h.page);
          if (stage.w < 900) setPanelOpen(false);
        }}
        onRemove={remove}
      />

      {narr.open && <NarratorBar n={narr} lifted={showChrome} />}

      {lookup && <WordLookup text={lookup.text} x={lookup.x} y={lookup.y} onClose={() => setLookup(null)} />}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
