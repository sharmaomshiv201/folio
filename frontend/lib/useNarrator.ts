"use client";

import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { speech, storage, type Rect, type Voice } from "./api";
import { locate, norm, pageSentences, sentenceRects, type PdfLike } from "./narration";
import { canRunNatural, isEnglishReadable, loadNatural, naturalClip, naturalDownloaded } from "./naturalVoice";

export type NarrStatus = "idle" | "loading" | "playing" | "paused";
export type NarrPos = { page: number; idx: number };
/** The natural voices on the live site: not downloaded, downloading, or ready. */
export type VoicePack = "none" | "downloading" | "ready";
const ENGLISH_ONLY = "Read aloud speaks English only for now.";

export const SPEED_MIN = 0.5;
export const SPEED_MAX = 2;
const q = (s: number) => Math.min(SPEED_MAX, Math.max(SPEED_MIN, Math.round(s * 20) / 20));
const PAUSE_MS = 170; // breath between sentences, scaled by speed
const CLIP_CACHE = 40;
// 10 ms of silence: played inside the click so Safari lets later clips play.
const SILENCE =
  "data:audio/wav;base64,UklGRsQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YaAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

type Options = {
  pdf: PdfLike | null;
  numPages: number;
  visible: number[];
  goTo: (page: number) => void;
  pageEls: MutableRefObject<Map<number, HTMLElement>>;
  book: { title: string; author: string; cover: string | null } | null;
  onMessage: (msg: string) => void;
  /** The server makes the voices (on your own computer). Otherwise the browser does. */
  serverVoices: boolean;
  /**
   * EPUB: the sentences of a section (sections stand in for pages). The reader
   * marks the sentence being read itself, so no page rectangles are worked out.
   */
  sentencesFor?: (unit: number) => Promise<string[]>;
  /**
   * EPUB: a chapter spans many screens, so "on this page" is finer than "in this
   * chapter". The first sentence on screen, and whether a sentence is on screen.
   */
  pageStart?: () => Promise<NarrPos | null>;
  onScreen?: (pos: NarrPos) => boolean;
};

export function useNarrator(opts: Options) {
  const [open, setOpen] = useState(false);
  const [status, setStatusState] = useState<NarrStatus>("idle");
  const [voice, setVoiceState] = useState<Voice>("female");
  const [speed, setSpeedState] = useState(1);
  const [pos, setPos] = useState<NarrPos | null>(null);
  const [current, setCurrent] = useState<{ page: number; rects: Rect[] } | null>(null);
  const [pack, setPack] = useState<VoicePack>("none");
  const [packProgress, setPackProgress] = useState(0);
  const [offer, setOffer] = useState(false);

  const o = useRef(opts);
  o.current = opts;
  const statusRef = useRef<NarrStatus>("idle");
  const voiceRef = useRef<Voice>("female");
  const speedRef = useRef(1);
  const posRef = useRef<NarrPos | null>(null);
  const run = useRef(0);
  const audio = useRef<HTMLAudioElement | null>(null);
  const clipSpeed = useRef(1);
  const finishClip = useRef<((ok: boolean) => void) | null>(null);
  const pausedMidClip = useRef(false);
  const justFinished = useRef(false);
  const readyRef = useRef(false);
  const sentCache = useRef(new Map<number, Promise<string[]>>());
  const clipCache = useRef(new Map<string, Promise<Blob>>());
  const spans = useRef(new Map<number, Array<[number, number] | null>>());
  const rectCache = useRef(new Map<string, Rect[]>());
  const prefetchTimer = useRef<number | undefined>(undefined);

  const setStatus = (s: NarrStatus) => {
    statusRef.current = s;
    setStatusState(s);
  };

  useEffect(() => {
    const v = storage.get("folio:voice", "female");
    voiceRef.current = v === "male" ? "male" : "female";
    speedRef.current = q(Number(storage.get("folio:speed", "1")) || 1);
    setVoiceState(voiceRef.current);
    setSpeedState(speedRef.current);
    if (naturalDownloaded()) setPack("ready");
  }, []);

  // A new book means new text.
  useEffect(() => {
    sentCache.current.clear();
    spans.current.clear();
    rectCache.current.clear();
  }, [opts.pdf, opts.sentencesFor]);

  /* ---------- data ---------- */
  const sentences = useCallback((page: number) => {
    let p = sentCache.current.get(page);
    if (!p) {
      const pdf = o.current.pdf;
      const fromBook = o.current.sentencesFor;
      if (fromBook) p = fromBook(page);
      else if (!pdf) return Promise.reject(new Error("The book isn't loaded yet."));
      else p = pageSentences(pdf, page);
      sentCache.current.set(page, p);
      p.catch(() => sentCache.current.delete(page));
    }
    return p;
  }, []);

  const clip = useCallback((text: string, voice: Voice, spd: number) => {
    const key = `${voice}|${spd}|${text}`;
    const cache = clipCache.current;
    let p = cache.get(key);
    if (p) {
      cache.delete(key);
      cache.set(key, p);
      return p;
    }
    p = o.current.serverVoices ? speech.clip(text, voice, spd) : naturalClip(text, voice, spd);
    cache.set(key, p);
    p.catch(() => cache.delete(key));
    while (cache.size > CLIP_CACHE) cache.delete(cache.keys().next().value as string);
    return p;
  }, []);

  /** Ready the next few sentences, one at a time, so the voice never waits. */
  const prefetch = useCallback(
    async (page: number, idx: number, token: number) => {
      let p = page;
      let i = idx;
      for (let n = 0; n < (o.current.serverVoices ? 2 : 3); n++) {
        i++;
        let list = await sentences(p).catch(() => [] as string[]);
        while (i >= list.length) {
          if (p >= o.current.numPages) return;
          p++;
          i = 0;
          list = await sentences(p).catch(() => [] as string[]);
        }
        if (token !== run.current) return;
        if (!isEnglishReadable(list[i])) return;
        await clip(list[i], voiceRef.current, speedRef.current).catch(() => {});
        if (token !== run.current) return;
      }
    },
    [sentences, clip],
  );

  /* ---------- audio ---------- */
  const stopAudio = () => {
    const a = audio.current;
    if (a) {
      a.pause();
      a.removeAttribute("src");
    }
    pausedMidClip.current = false;
    finishClip.current?.(false);
  };

  const playClip = (blob: Blob, spd: number) =>
    new Promise<boolean>((resolve) => {
      const a = (audio.current ??= new Audio());
      const url = URL.createObjectURL(blob);
      const done = (ok: boolean) => {
        a.onended = null;
        a.onerror = null;
        finishClip.current = null;
        URL.revokeObjectURL(url);
        resolve(ok);
      };
      finishClip.current = done;
      a.onended = () => done(true);
      a.onerror = () => done(false);
      a.src = url;
      // Speed changes are heard instantly without changing the voice's pitch.
      a.preservesPitch = true;
      (a as HTMLAudioElement & { webkitPreservesPitch?: boolean }).webkitPreservesPitch = true;
      clipSpeed.current = spd;
      a.defaultPlaybackRate = a.playbackRate = speedRef.current / spd;
      a.play().catch(() => done(false));
    });

  /* ---------- the reading loop ---------- */
  const playFrom = useCallback(
    async (page: number, idx: number) => {
      if (!o.current.serverVoices && !readyRef.current && !naturalDownloaded()) {
        // Never start the download without asking.
        setOpen(true);
        setOffer(true);
        return;
      }
      const token = ++run.current;
      stopAudio();
      setStatus("loading");
      let p = page;
      let i = idx;
      while (token === run.current) {
        let list: string[];
        try {
          list = await sentences(p);
        } catch {
          o.current.onMessage("Couldn't read the text on this page.");
          setStatus("paused");
          return;
        }
        if (token !== run.current) return;
        if (i < 0) {
          if (p <= 1) i = 0;
          else {
            p--;
            const prevList = await sentences(p).catch(() => [] as string[]);
            i = Math.max(0, prevList.length + i);
            continue;
          }
        }
        if (i >= list.length) {
          if (p >= o.current.numPages) {
            setStatus("idle");
            o.current.onMessage("That's the end of the book");
            return;
          }
          p++;
          i = 0;
          continue;
        }

        const here = { page: p, idx: i };
        justFinished.current = false;
        posRef.current = here;
        setPos(here);
        if (!o.current.visible.includes(p)) o.current.goTo(p);

        if (!isEnglishReadable(list[i])) {
          o.current.onMessage(ENGLISH_ONLY);
          setStatus("paused");
          return;
        }
        const spd = speedRef.current;
        const pending = clip(list[i], voiceRef.current, spd);
        prefetch(p, i, token);
        let blob: Blob;
        try {
          blob = await pending;
        } catch (e) {
          if (token !== run.current) return;
          o.current.onMessage((e as Error).message || "Couldn't read that aloud.");
          setStatus("paused");
          return;
        }
        if (token !== run.current) return;
        setStatus("playing");
        const ok = await playClip(blob, spd);
        if (token !== run.current) return;
        if (!ok) {
          setStatus("paused");
          return;
        }
        justFinished.current = true;
        await new Promise((r) => window.setTimeout(r, PAUSE_MS / speedRef.current));
        if (token !== run.current) return;
        i++;
      }
    },
    [sentences, clip, prefetch],
  );

  const firstVisible = () => o.current.visible[0] ?? 1;
  const shown = (p: NarrPos) => (o.current.onScreen ? o.current.onScreen(p) : o.current.visible.includes(p.page));
  /** Where to read from: the last sentence if it's still on screen, else the top of this page. */
  const resumePoint = async (): Promise<NarrPos> => {
    const p = posRef.current;
    if (p && shown(p)) return p;
    const top = await o.current.pageStart?.().catch(() => null);
    return top ?? { page: firstVisible(), idx: 0 };
  };

  /* ---------- controls ---------- */
  const pause = () => {
    const a = audio.current;
    if (finishClip.current && a && !a.paused) {
      // Mid-sentence: hold the clip so play picks up on the same word.
      a.pause();
      pausedMidClip.current = true;
    } else {
      // Between sentences or still preparing one: stop, and resume at the next.
      run.current++;
      stopAudio();
      const p = posRef.current;
      if (p && justFinished.current) posRef.current = { page: p.page, idx: p.idx + 1 };
      justFinished.current = false;
    }
    setStatus("paused");
  };

  /** Called inside a click: lets Safari play the clips that arrive later. */
  const unlock = () => {
    const a = (audio.current ??= new Audio());
    if (a.src) return;
    a.src = SILENCE;
    a.play().catch(() => {});
  };

  const resume = async () => {
    const p = posRef.current;
    if (pausedMidClip.current && audio.current && p && shown(p)) {
      pausedMidClip.current = false;
      setStatus("playing");
      audio.current.play().catch(() => playFrom(p.page, p.idx));
      return;
    }
    pausedMidClip.current = false;
    const r = await resumePoint();
    playFrom(r.page, r.idx);
  };

  const ensureReady = async () => {
    if (readyRef.current) return true;
    if (!o.current.serverVoices) {
      if (!canRunNatural()) {
        o.current.onMessage("This browser can't read aloud.");
        return false;
      }
      if (!naturalDownloaded()) {
        // Nothing downloads until the reader says so.
        setOpen(true);
        setOffer(true);
        return false;
      }
      readyRef.current = true;
      return true;
    }
    try {
      const s = await speech.status();
      if (!s.ready) {
        o.current.onMessage(s.reason ?? "Reading aloud isn't available.");
        return false;
      }
      readyRef.current = true;
      return true;
    } catch {
      o.current.onMessage("The library server isn't reachable.");
      return false;
    }
  };

  /** Play/pause; opens the narrator on first use. */
  const toggle = async () => {
    unlock();
    if (!open) {
      if (!(await ensureReady())) return;
      setOpen(true);
      resume();
      return;
    }
    if (statusRef.current === "playing" || statusRef.current === "loading") pause();
    else resume();
  };

  /** The reader agreed: fetch the voices, then start reading. */
  const downloadVoices = async () => {
    setOffer(false);
    setPack("downloading");
    setPackProgress(0);
    try {
      await loadNatural(setPackProgress);
    } catch (e) {
      setPack("none");
      o.current.onMessage((e as Error).message);
      return;
    }
    setPack("ready");
    readyRef.current = true;
    resume();
  };

  const close = () => {
    setOffer(false);
    run.current++;
    stopAudio();
    setStatus("idle");
    setOpen(false);
    setCurrent(null);
    posRef.current = null;
    setPos(null);
  };

  const skip = async (delta: 1 | -1) => {
    unlock();
    const p = posRef.current ?? (await resumePoint());
    playFrom(p.page, p.idx + delta);
  };

  /** Start from the sentence containing a selected passage. */
  const startFromText = async (page: number, text: string) => {
    unlock();
    const list = await sentences(page).catch(() => [] as string[]);
    const want = norm(text).slice(0, 24);
    let idx = 0;
    if (want) {
      let acc = "";
      const ends = list.map((s) => (acc += norm(s)).length);
      const at = acc.indexOf(want);
      if (at >= 0) idx = Math.max(0, ends.findIndex((e) => e > at));
    }
    if (!open || !readyRef.current) {
      if (!(await ensureReady())) {
        posRef.current = { page, idx }; // start here once the voices arrive
        return;
      }
      setOpen(true);
    }
    playFrom(page, idx);
  };

  const setVoice = (v: Voice) => {
    if (v === voiceRef.current) return;
    voiceRef.current = v;
    setVoiceState(v);
    storage.set("folio:voice", v);
    const p = posRef.current;
    const s = statusRef.current;
    if (p && (s === "playing" || s === "loading")) playFrom(p.page, p.idx);
    else if (s === "paused") {
      run.current++;
      stopAudio();
    }
  };

  const setSpeed = (value: number) => {
    const s = q(value);
    speedRef.current = s;
    setSpeedState(s);
    storage.set("folio:speed", String(s));
    const a = audio.current;
    if (a) a.defaultPlaybackRate = a.playbackRate = s / clipSpeed.current;
    // Upcoming sentences get generated at the new pace once the slider settles.
    window.clearTimeout(prefetchTimer.current);
    prefetchTimer.current = window.setTimeout(() => {
      const p = posRef.current;
      if (p && statusRef.current !== "idle") prefetch(p.page, p.idx, run.current);
    }, 450);
  };

  /* ---------- follow the reader ---------- */
  // Turning pages by hand while listening moves the narrator to that page.
  const visibleKey = opts.visible.join(",");
  useEffect(() => {
    const p = posRef.current;
    const s = statusRef.current;
    if (o.current.pageStart) return; // EPUB: the reader calls followPage() itself
    if (!p || o.current.visible.length === 0) return;
    if (o.current.visible.includes(p.page)) return;
    if (s === "playing" || s === "loading") playFrom(firstVisible(), 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleKey, playFrom]);

  // Mark the sentence being read once its page's text layer is on screen.
  useEffect(() => {
    if (!pos || !open || o.current.sentencesFor) {
      setCurrent(null);
      return;
    }
    let tries = 0;
    let timer: number | undefined;
    let cancelled = false;
    const key = `${pos.page}:${pos.idx}`;
    const attempt = async () => {
      const cached = rectCache.current.get(key);
      if (cached) return setCurrent({ page: pos.page, rects: cached });
      const el = o.current.pageEls.current.get(pos.page);
      const list = await sentences(pos.page).catch(() => null);
      if (cancelled || !list) return;
      let located = spans.current.get(pos.page);
      if (!located && el) {
        located = locate(el, list) ?? undefined;
        if (located) spans.current.set(pos.page, located);
      }
      const span = located?.[pos.idx];
      const rects = el && span ? sentenceRects(el, span) : null;
      if (rects) {
        rectCache.current.set(key, rects);
        setCurrent({ page: pos.page, rects });
      } else if (located && !span) {
        setCurrent(null);
      } else if (tries++ < 30) {
        timer = window.setTimeout(attempt, 120);
      } else setCurrent(null);
    };
    attempt();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [pos, open, sentences]);

  /* ---------- media keys / AirPods ---------- */
  useEffect(() => {
    const ms = typeof navigator !== "undefined" ? navigator.mediaSession : undefined;
    if (!ms || !open) return;
    const b = o.current.book;
    if (b && typeof MediaMetadata !== "undefined") {
      ms.metadata = new MediaMetadata({
        title: b.title,
        artist: b.author || "Folio",
        artwork: b.cover ? [{ src: b.cover, sizes: "520x780", type: "image/jpeg" }] : [],
      });
    }
    ms.playbackState = status === "playing" ? "playing" : status === "idle" ? "none" : "paused";
    const handlers: Array<[MediaSessionAction, () => void]> = [
      ["play", () => resumeRef.current()],
      ["pause", () => pauseRef.current()],
      ["nexttrack", () => skipRef.current(1)],
      ["previoustrack", () => skipRef.current(-1)],
    ];
    for (const [a, h] of handlers) {
      try {
        ms.setActionHandler(a, h);
      } catch {}
    }
    return () => {
      for (const [a] of handlers) {
        try {
          ms.setActionHandler(a, null);
        } catch {}
      }
    };
  }, [open, status]);

  /** EPUB: the reader turned the page while listening; read from the top of it. */
  const followPage = async () => {
    const s = statusRef.current;
    if (!open || (s !== "playing" && s !== "loading")) return;
    if (posRef.current && shown(posRef.current)) return; // still on screen: keep reading
    // Stop first, so the old page's next sentence can't pull the book back
    // while the new page's sentences are found.
    run.current++;
    stopAudio();
    pausedMidClip.current = false;
    setStatus("loading");
    const top = await o.current.pageStart?.().catch(() => null);
    playFrom(top?.page ?? firstVisible(), top?.idx ?? 0);
  };

  const resumeRef = useRef(resume);
  const pauseRef = useRef(pause);
  const skipRef = useRef(skip);
  resumeRef.current = resume;
  pauseRef.current = pause;
  skipRef.current = skip;

  useEffect(
    () => () => {
      run.current++;
      stopAudio();
    },
    [],
  );

  return {
    open,
    status,
    voice,
    speed,
    pos,
    current,
    toggle,
    close,
    followPage,
    offer,
    pack,
    packProgress,
    downloadVoices,
    browserVoices: !opts.serverVoices,
    skip,
    setVoice,
    setSpeed,
    startFromText,
  };
}

export type Narrator = ReturnType<typeof useNarrator>;
