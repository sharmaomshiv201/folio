// Natural voices, made in the reader's own browser (Kokoro, English only).
// Runs off the main thread so pages keep turning smoothly while it speaks.
// The model (about 90 MB) downloads once, only when the reader asks for it,
// and the browser keeps it for next time.
import { KokoroTTS, env } from "./kokoro.web.js";

// The speech engine's runtime is served from this site, next to this file.
// On the reader page (cross-origin isolated) it uses several CPU cores.
env.wasmPaths = new URL("./", import.meta.url).href;

const MODEL = "onnx-community/Kokoro-82M-v1.0-ONNX";
const CHUNK = 320; // characters per pass; the model reads about 500 tokens at most
const TARGET_RMS = 0.085; // same loudness as the voices on the server
const PEAK = 0.97;

let loading = null;
let queue = Promise.resolve();
const files = new Map();

function load() {
  loading ??= KokoroTTS.from_pretrained(MODEL, {
    dtype: "q8",
    device: "wasm",
    progress_callback: (p) => {
      if (p.status !== "progress" || !p.total) return;
      files.set(p.file, [p.loaded, p.total]);
      let loaded = 0;
      let total = 0;
      for (const [l, t] of files.values()) {
        loaded += l;
        total += t;
      }
      postMessage({ type: "progress", loaded, total: Math.max(total, 90e6) });
    },
  }).catch((e) => {
    loading = null;
    throw e;
  });
  return loading;
}

/** Long sentences are read in parts, split at a comma or a space. */
function chunks(text) {
  const out = [];
  let rest = text.trim();
  while (rest.length > CHUNK) {
    const head = rest.slice(0, CHUNK);
    let cut = Math.max(head.lastIndexOf(", "), head.lastIndexOf("; "), head.lastIndexOf(": "));
    if (cut < CHUNK / 3) cut = head.lastIndexOf(" ");
    if (cut < 1) cut = CHUNK;
    out.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) out.push(rest);
  return out;
}

function toWav(samples, rate) {
  let sum = 0;
  let peak = 0;
  for (const s of samples) {
    sum += s * s;
    peak = Math.max(peak, Math.abs(s));
  }
  const rms = Math.sqrt(sum / Math.max(1, samples.length));
  const gain = rms > 0 ? Math.min(TARGET_RMS / rms, peak > 0 ? PEAK / peak : 1) : 1;
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + samples.length * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] * gain));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buf;
}

async function speak(text, voice, speed) {
  const tts = await load();
  const parts = [];
  let rate = 24000;
  for (const piece of chunks(text)) {
    const audio = await tts.generate(piece, { voice, speed });
    parts.push(audio.audio);
    rate = audio.sampling_rate;
  }
  const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return toWav(all, rate);
}

self.onmessage = ({ data }) => {
  if (data.type === "load") {
    load().then(
      () => postMessage({ type: "ready" }),
      (e) => {
        console.error("Folio voices failed to load:", e);
        postMessage({ type: "failed", message: String(e?.message || e) });
      },
    );
    return;
  }
  if (data.type === "speak") {
    // One sentence at a time: the model can't run two at once.
    queue = queue
      .then(() => speak(data.text, data.voice, data.speed))
      .then(
        (wav) => postMessage({ type: "audio", id: data.id, wav }, [wav]),
        (e) => postMessage({ type: "error", id: data.id, message: String(e?.message || e) }),
      );
  }
};
