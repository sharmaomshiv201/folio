import type { Highlight, Rect } from "./api";

export type PagePart = { page: number; rects: Rect[]; text: string };

type Box = { left: number; top: number; right: number; bottom: number };

/** Collapse per-span rects into one clean bar per line. */
function mergeLines(rects: Box[]): Box[] {
  const sorted = [...rects].sort((a, b) => a.top - b.top || a.left - b.left);
  const lines: Box[][] = [];
  for (const r of sorted) {
    const h = r.bottom - r.top;
    const line = lines.find((l) => {
      const ref = l[0];
      const overlap = Math.min(ref.bottom, r.bottom) - Math.max(ref.top, r.top);
      return overlap > 0.5 * Math.min(h, ref.bottom - ref.top);
    });
    line ? line.push(r) : lines.push([r]);
  }
  const out: Box[] = [];
  for (const line of lines) {
    line.sort((a, b) => a.left - b.left);
    let cur = { ...line[0] };
    for (const r of line.slice(1)) {
      const gap = r.left - cur.right;
      if (gap < (cur.bottom - cur.top) * 0.9) {
        cur = {
          left: Math.min(cur.left, r.left),
          right: Math.max(cur.right, r.right),
          top: Math.min(cur.top, r.top),
          bottom: Math.max(cur.bottom, r.bottom),
        };
      } else {
        out.push(cur);
        cur = { ...r };
      }
    }
    out.push(cur);
  }
  return out;
}

/** Page-relative bars (0–1) covering a DOM range inside one page element. */
export function rangeRects(range: Range, el: HTMLElement): Rect[] {
  const box = el.getBoundingClientRect();
  if (!box.width || !box.height) return [];
  const raw: Box[] = Array.from(range.getClientRects())
    .filter((r) => r.width > 1 && r.height > 1 && r.height < box.height * 0.2)
    .map((r) => ({
      left: Math.max(r.left, box.left),
      right: Math.min(r.right, box.right),
      top: Math.max(r.top, box.top),
      bottom: Math.min(r.bottom, box.bottom),
    }))
    .filter((r) => r.right > r.left && r.bottom > r.top);
  return mergeLines(raw).map((r) => ({
    x: (r.left - box.left) / box.width,
    y: (r.top - box.top) / box.height,
    w: (r.right - r.left) / box.width,
    h: (r.bottom - r.top) / box.height,
  }));
}

/**
 * Split the current selection by page and convert it to rectangles
 * normalised to each page box, so highlights survive any zoom level.
 */
export function partsFromSelection(sel: Selection, pages: Map<number, HTMLElement>): PagePart[] {
  if (sel.isCollapsed || sel.rangeCount === 0) return [];
  const range = sel.getRangeAt(0);
  const parts: PagePart[] = [];

  pages.forEach((el, page) => {
    const layer = el.querySelector(".textLayer");
    if (!layer || !range.intersectsNode(layer)) return;

    const pr = document.createRange();
    pr.selectNodeContents(layer);
    if (range.compareBoundaryPoints(Range.START_TO_START, pr) > 0)
      pr.setStart(range.startContainer, range.startOffset);
    if (range.compareBoundaryPoints(Range.END_TO_END, pr) < 0)
      pr.setEnd(range.endContainer, range.endOffset);

    const text = pr.toString().replace(/\s+/g, " ").trim();
    if (!text) return;

    const rects = rangeRects(pr, el);
    if (rects.length) parts.push({ page, rects, text });
  });

  return parts.sort((a, b) => a.page - b.page);
}

/** Which highlight (if any) sits under a client point. */
export function hitTest(
  x: number,
  y: number,
  pages: Map<number, HTMLElement>,
  highlights: Highlight[],
): { highlight: Highlight; top: number } | null {
  for (const [page, el] of pages) {
    const box = el.getBoundingClientRect();
    if (x < box.left || x > box.right || y < box.top || y > box.bottom) continue;
    const nx = (x - box.left) / box.width;
    const ny = (y - box.top) / box.height;
    const pad = 2 / box.height;
    for (const h of highlights) {
      if (h.page !== page) continue;
      const r = h.rects.find((r) => nx >= r.x && nx <= r.x + r.w && ny >= r.y - pad && ny <= r.y + r.h + pad);
      if (r) return { highlight: h, top: box.top + h.rects[0].y * box.height };
    }
  }
  return null;
}
