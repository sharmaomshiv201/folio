// The page curl, shared by the PDF and EPUB readers.
//
// Before a turn, a still copy of the open pages is laid over them. The reader
// then moves to the next pages underneath, and the copy's turning page lifts at
// its outer edge, swings over the spine and lands on the other side, with light
// and shadow moving across it, so the new pages are revealed as a real page would.

export type Snapshot = () => Promise<HTMLElement>;

const DURATION = 760;
const EASE = "cubic-bezier(.42,.0,.22,1)";

export const flipsAllowed = () =>
  typeof window !== "undefined" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A still copy of a PDF spread: its DOM, with each page's pixels copied across. */
export function pdfSnapshot(book: HTMLElement): Snapshot {
  return async () => {
    const copy = book.cloneNode(true) as HTMLElement;
    const from = book.querySelectorAll("canvas");
    copy.querySelectorAll("canvas").forEach((c, i) => {
      const src = from[i];
      if (!src || !src.width) return;
      c.width = src.width;
      c.height = src.height;
      try {
        c.getContext("2d")?.drawImage(src, 0, 0);
      } catch {}
    });
    return copy;
  };
}

/** A still copy of EPUB pages: each chapter frame re-created from its current document. */
export function epubSnapshot(book: HTMLElement): Snapshot {
  return async () => {
    const copy = book.cloneNode(true) as HTMLElement;
    const frames = Array.from(book.querySelectorAll("iframe"));
    const scrollers = Array.from(book.querySelectorAll<HTMLElement>(".epub-container"));
    const copies = Array.from(copy.querySelectorAll("iframe"));
    const loads = copies.map((f, i) => {
      const doc = frames[i]?.contentDocument;
      f.removeAttribute("src");
      f.setAttribute("sandbox", "allow-same-origin");
      f.setAttribute("tabindex", "-1");
      return new Promise<void>((res) => {
        f.addEventListener("load", () => res(), { once: true });
        window.setTimeout(res, 260);
        f.srcdoc = doc ? `<!DOCTYPE html>${doc.documentElement.outerHTML}` : "";
      });
    });
    // epub.js scrolls its container to the page; the copy needs the same offset
    // once it's on screen and laid out.
    (copy as HTMLElement & { _afterMount?: () => Promise<void> })._afterMount = async () => {
      const keep = () =>
        copy.querySelectorAll<HTMLElement>(".epub-container").forEach((c, i) => {
          c.scrollLeft = scrollers[i]?.scrollLeft ?? 0;
          c.scrollTop = scrollers[i]?.scrollTop ?? 0;
        });
      keep();
      await Promise.all(loads);
      keep();
    };
    return copy;
  };
}

type Layer = { el: HTMLElement; frames: Keyframe[] };

function half(snapshot: HTMLElement, w: number, h: number, side: "left" | "right" | "all") {
  const clip = document.createElement("div");
  clip.className = "flip-clip";
  const width = side === "all" ? w : w / 2;
  Object.assign(clip.style, { width: `${width}px`, height: `${h}px` });
  snapshot.style.width = `${w}px`;
  snapshot.style.height = `${h}px`;
  snapshot.style.left = side === "right" ? `${-w / 2}px` : "0px";
  clip.appendChild(snapshot);
  return clip;
}

export type FlipControl = {
  /** Turn the page by itself, start to finish. */
  play: () => Promise<void>;
  /** Hold the page part-way (0..1), following a finger or the mouse. */
  seek: (progress: number) => void;
  /**
   * Let go: finish the turn (true) or let the page fall back (false). After a
   * fall-back the copy stays up, so the reader can go back underneath first,
   * then call `cancel()`.
   */
  settle: (complete: boolean) => Promise<void>;
  /** Take the copy away (e.g. another turn began). */
  cancel: () => void;
};

/**
 * Lays the copy over `source` straight away; call `play()` (or drag with
 * `seek`/`settle`) once the next pages are on screen underneath.
 */
export async function prepareFlip(opts: {
  host: HTMLElement;
  source: HTMLElement;
  snapshot: Snapshot;
  dir: 1 | -1;
  two: boolean;
}): Promise<FlipControl> {
  const { host, source, dir, two } = opts;
  const hostBox = host.getBoundingClientRect();
  const box = source.getBoundingClientRect();
  const w = box.width;
  const h = box.height;

  const root = document.createElement("div");
  root.className = "flip";
  Object.assign(root.style, {
    left: `${box.left - hostBox.left + host.scrollLeft}px`,
    top: `${box.top - hostBox.top + host.scrollTop}px`,
    width: `${w}px`,
    height: `${h}px`,
  });

  const snaps = await Promise.all([opts.snapshot(), two ? opts.snapshot() : null]);
  const layers: Layer[] = [];
  const mounted: HTMLElement[] = [];

  // The page that stays put while the other turns over it.
  const stillSide = dir > 0 ? "left" : "right";
  const turnSide = dir > 0 ? "right" : "left";
  if (two && snaps[1]) {
    const still = half(snaps[1], w, h, stillSide);
    still.classList.add(`flip-still-${stillSide}`);
    root.appendChild(still);
    // Hidden the moment the turning page fully covers it.
    layers.push({ el: still, frames: [{ opacity: 1 }, { opacity: 1, offset: 0.9 }, { opacity: 0, offset: 0.901 }, { opacity: 0 }] });
    mounted.push(snaps[1]);
  }

  // The shadow the lifting page casts on the page coming into view.
  const cast = document.createElement("div");
  cast.className = `flip-cast ${dir > 0 ? "fwd" : "back"} ${two ? "two" : "one"}`;
  root.appendChild(cast);
  layers.push({ el: cast, frames: [{ opacity: 0 }, { opacity: 1, offset: 0.35 }, { opacity: 0.6, offset: 0.7 }, { opacity: 0 }] });

  // The turning page: the old page on the front, plain paper on the back.
  const sheet = document.createElement("div");
  sheet.className = `flip-sheet ${two ? `on-${turnSide}` : "on-all"} ${dir > 0 ? "fwd" : "back"}`;
  Object.assign(sheet.style, { width: `${two ? w / 2 : w}px`, height: `${h}px` });
  const front = document.createElement("div");
  front.className = "flip-face front";
  front.appendChild(half(snaps[0], w, h, two ? turnSide : "all"));
  mounted.push(snaps[0]);
  const frontShade = document.createElement("div");
  frontShade.className = "flip-shade";
  front.appendChild(frontShade);
  const back = document.createElement("div");
  back.className = "flip-face back";
  sheet.append(front, back);
  root.appendChild(sheet);

  const sign = dir > 0 ? -1 : 1;
  const end = two ? 180 : 112;
  layers.push({
    el: sheet,
    frames: [
      { transform: "rotateY(0deg) skewY(0deg)" },
      { transform: `rotateY(${sign * end * 0.32}deg) skewY(${sign * -1.2}deg)`, offset: 0.3 },
      { transform: `rotateY(${sign * end * 0.72}deg) skewY(${sign * 0.8}deg)`, offset: 0.65 },
      { transform: `rotateY(${sign * end}deg) skewY(0deg)` },
    ],
  });
  // Fades go on the faces: opacity on the sheet itself would flatten it, and
  // the front would show through mirrored instead of the paper underside.
  layers.push({ el: frontShade, frames: [{ opacity: 0 }, { opacity: 1, offset: 0.5 }, { opacity: 1 }] });
  const leaving = [{ opacity: 1 }, { opacity: 1, offset: 0.6 }, { opacity: 0 }];
  if (!two) layers.push({ el: front, frames: leaving });
  layers.push({
    el: back,
    frames: two
      ? [{ opacity: 1, filter: "brightness(.82)" }, { opacity: 1, filter: "brightness(.95)", offset: 0.86 }, { opacity: 0 }]
      : leaving,
  });

  host.appendChild(root);
  await Promise.all(
    mounted.map((s) => (s as HTMLElement & { _afterMount?: () => Promise<void> })._afterMount?.() ?? Promise.resolve()),
  );

  let anims: Animation[] = [];
  let gone = false;
  let at = 0;
  const cancel = () => {
    if (gone) return;
    gone = true;
    anims.forEach((a) => a.cancel());
    root.remove();
  };
  const finished = async () => {
    try {
      await Promise.all(anims.map((a) => a.finished));
    } catch {}
  };
  const play = async () => {
    if (gone) return;
    anims = layers.map(({ el, frames }) => el.animate(frames, { duration: DURATION, easing: EASE, fill: "forwards" }));
    await finished();
    cancel();
  };
  // Dragging follows the hand directly, so no easing on the way.
  const held = () => {
    if (!anims.length)
      anims = layers.map(({ el, frames }) => {
        const a = el.animate(frames, { duration: DURATION, easing: "linear", fill: "both" });
        a.pause();
        return a;
      });
    return anims;
  };
  const seek = (progress: number) => {
    if (gone) return;
    at = Math.min(1, Math.max(0, progress));
    held().forEach((a) => (a.currentTime = at * DURATION));
  };
  const settle = async (complete: boolean) => {
    if (gone) return;
    const left = complete ? 1 - at : at;
    // Quick to finish what's left, but never a snap.
    const ms = Math.max(160, 520 * left);
    held().forEach((a) => {
      a.playbackRate = ((complete ? 1 : -1) * (left * DURATION)) / ms || (complete ? 1 : -1);
      a.play();
    });
    await finished();
    if (complete) cancel();
  };
  return { play, seek, settle, cancel };
}
