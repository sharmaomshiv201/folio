"use client";

import { useRef } from "react";
import type { FlipControl } from "./pageFlip";

type Options = {
  /** Can the book turn that way (not at the first or last page)? */
  canTurn: (dir: 1 | -1) => boolean;
  /** Lay the curl over the pages and move to the next ones underneath. */
  begin: (dir: 1 | -1) => Promise<FlipControl | null>;
  /** The page fell back: return to the pages it came from (still under the curl). */
  revert: (dir: 1 | -1) => Promise<void>;
  /** A turn has ended, either way. */
  done?: () => void;
  /** A tap on the edge, not a drag: turn the page by itself. */
  tap: (dir: 1 | -1) => void;
  /** How far the hand travels for a whole turn, in pixels. */
  span: () => number;
};

type Drag = {
  dir: 1 | -1;
  x0: number;
  p: number;
  v: number;
  lastX: number;
  lastT: number;
  ctl: Promise<FlipControl | null> | null;
  live: FlipControl | null;
};

/**
 * Press on a page's outer edge and drag: the page curls under the hand, as slowly
 * as you like. Let go past a third of the way (or with a flick) and it turns;
 * otherwise it falls back.
 */
export function useDragTurn(o: Options) {
  const opts = useRef(o);
  opts.current = o;
  const drag = useRef<Drag | null>(null);
  const busy = useRef(false);

  const down = (dir: 1 | -1) => (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || busy.current || drag.current) return;
    e.preventDefault();
    e.stopPropagation();
    if (!opts.current.canTurn(dir)) return;
    // Capture keeps the moves coming even over an EPUB's frame; listening on the
    // window keeps them coming even if the strip is replaced mid-drag (a PDF
    // spread is redrawn underneath as the turn begins).
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    const id = e.pointerId;
    drag.current = { dir, x0: e.clientX, p: 0, v: 0, lastX: e.clientX, lastT: performance.now(), ctl: null, live: null };
    const onMove = (ev: PointerEvent) => ev.pointerId === id && move(ev);
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      up(ev, ev.type === "pointercancel");
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const now = performance.now();
    const step = (d.lastX - e.clientX) * d.dir;
    d.v = 0.7 * d.v + 0.3 * (step / Math.max(1, now - d.lastT));
    d.lastX = e.clientX;
    d.lastT = now;
    const dx = (d.x0 - e.clientX) * d.dir;
    if (!d.ctl && dx > 6) {
      busy.current = true;
      d.ctl = opts.current.begin(d.dir).then((c) => {
        if (c && drag.current === d) {
          d.live = c;
          c.seek(d.p);
        }
        return c;
      });
    }
    d.p = Math.min(1, Math.max(0, dx / Math.max(1, opts.current.span())));
    d.live?.seek(d.p);
  };

  const up = (e: PointerEvent, cancelled = false) => {
    const d = drag.current;
    if (!d) return;
    e.stopPropagation();
    drag.current = null;
    if (!d.ctl) {
      if (!cancelled) opts.current.tap(d.dir);
      return;
    }
    const complete = !cancelled && (d.p > 0.33 || (d.v > 0.45 && d.p > 0.06));
    d.ctl.then(async (c) => {
      try {
        if (!c) return;
        c.seek(d.p);
        await c.settle(complete);
        if (!complete) {
          await opts.current.revert(d.dir);
          c.cancel();
        }
      } finally {
        busy.current = false;
        opts.current.done?.();
      }
    });
  };

  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  /** Props for a grab strip on the left (back) or right (forward) edge. */
  return (dir: 1 | -1) => ({
    onPointerDown: down(dir),
    onMouseDown: stop,
    onMouseUp: stop,
    onTouchStart: stop,
    onTouchEnd: stop,
    onClick: stop,
  });
}
