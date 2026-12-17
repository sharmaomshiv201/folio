"use client";

// Natural voices made in the reader's own browser, for when the server has none
// (the live site). Nothing downloads until the reader asks for it.
import { storage, type Voice } from "./api";

const READY_KEY = "folio:natural-voice";
const KOKORO_VOICE: Record<Voice, string> = { female: "af_heart", male: "am_michael" };

type Waiter = { resolve: (b: Blob) => void; reject: (e: Error) => void };

let worker: Worker | null = null;
let loading: Promise<void> | null = null;
let onLoaded: (() => void) | null = null;
let onFailed: ((e: Error) => void) | null = null;
const progressListeners = new Set<(fraction: number) => void>();
const waiting = new Map<number, Waiter>();
let seq = 0;

export const canRunNatural = () =>
  typeof window !== "undefined" && typeof Worker !== "undefined" && typeof WebAssembly !== "undefined";

/** True once this browser has downloaded the voices before. */
export const naturalDownloaded = () => storage.get(READY_KEY, "") === "ready";

/** Devanagari and other non-Latin scripts can't be read by these voices. */
export const isEnglishReadable = (text: string) => !/[\u0900-\u097F\u0980-\u0DFF\u0600-\u06FF]/.test(text);

function reset(err: Error) {
  worker?.terminate();
  worker = null;
  loading = null;
  onFailed?.(err);
  for (const w of waiting.values()) w.reject(err);
  waiting.clear();
}

function getWorker() {
  if (worker) return worker;
  const w = new Worker("/voice/worker.js", { type: "module" });
  w.onmessage = ({ data }) => {
    if (data.type === "progress") {
      const f = Math.min(1, data.loaded / data.total);
      progressListeners.forEach((l) => l(f));
    } else if (data.type === "ready") {
      storage.set(READY_KEY, "ready");
      onLoaded?.();
    } else if (data.type === "failed") {
      reset(new Error("Couldn't download the voices. Check your connection and try again."));
    } else if (data.type === "audio" || data.type === "error") {
      const waiter = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.type === "audio") waiter?.resolve(new Blob([data.wav], { type: "audio/wav" }));
      else waiter?.reject(new Error("Couldn't read that sentence aloud."));
    }
  };
  w.onerror = () => reset(new Error("This browser couldn't start the voices."));
  worker = w;
  return w;
}

/** Downloads the voices (first time) or wakes them from the browser's cache. */
export function loadNatural(onProgress?: (fraction: number) => void): Promise<void> {
  if (onProgress) progressListeners.add(onProgress);
  if (!loading) {
    loading = new Promise<void>((resolve, reject) => {
      onLoaded = resolve;
      onFailed = reject;
      getWorker().postMessage({ type: "load" });
    });
  }
  const p = loading;
  p.finally(() => onProgress && progressListeners.delete(onProgress)).catch(() => {});
  return p;
}

/** One sentence of speech as a WAV clip. */
export async function naturalClip(text: string, voice: Voice, speed: number): Promise<Blob> {
  await loadNatural();
  const id = ++seq;
  return new Promise<Blob>((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    getWorker().postMessage({ type: "speak", id, text, voice: KOKORO_VOICE[voice], speed });
  });
}
