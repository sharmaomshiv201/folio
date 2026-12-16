import type { Rect } from "./api";
import { rangeRects } from "./selection";

/** The bit of pdf.js this module needs. */
export type PdfLike = {
  getPage(n: number): Promise<{
    getTextContent(): Promise<{ items: Array<{ str?: string; hasEOL?: boolean }> }>;
  }>;
};

const ALNUM = /[\p{L}\p{N}]/u;
const ENDS_SENTENCE = /[.!?:;,"'”’)\]]$/;

/** Letters and digits only, lower-cased: what we match text against the page with. */
export function norm(s: string) {
  let out = "";
  for (const ch of s) if (ALNUM.test(ch)) out += ch.toLowerCase();
  return out;
}

/** Break a very long sentence at a natural pause so the first words start sooner. */
function splitLong(s: string, max = 260): string[] {
  if (s.length <= max) return [s];
  const window = s.slice(Math.floor(max * 0.45), max);
  let cut = -1;
  for (const mark of ["; ", ": ", " — ", " – ", ", "]) {
    const i = window.lastIndexOf(mark);
    if (i >= 0) {
      cut = Math.floor(max * 0.45) + i + mark.trimEnd().length;
      break;
    }
  }
  if (cut < 0) cut = s.lastIndexOf(" ", max);
  if (cut <= 0) return [s];
  return [s.slice(0, cut).trim(), ...splitLong(s.slice(cut).trim(), max)];
}

/** Turn a page's raw text into the sentences a narrator would read. */
export function toSentences(raw: string): string[] {
  // Rejoin words hyphenated across lines ("pa-\ntient" → "patient").
  const text = raw.replace(/(\p{L})[-­]\n(\p{Ll})/gu, "$1$2");
  const lines = text.split("\n").map((l) => l.replace(/\s+/g, " ").trim());

  // Short lines with no closing punctuation that stand alone (titles, headings)
  // become their own sentence, so the voice pauses after them.
  const blocks: string[] = [];
  let cur = "";
  lines.forEach((line, i) => {
    if (!line) return;
    const nextLine = lines.slice(i + 1).find(Boolean) ?? "";
    const heading =
      line.length < 50 && !ENDS_SENTENCE.test(line) && /^[\p{Lu}\p{N}]/u.test(nextLine) && !cur;
    if (heading) {
      blocks.push(line);
      return;
    }
    cur = cur ? `${cur} ${line}` : line;
    if (/[.!?]["'”’)\]]?$/.test(line)) {
      blocks.push(cur);
      cur = "";
    }
  });
  if (cur) blocks.push(cur);

  const seg = new Intl.Segmenter("en", { granularity: "sentence" });
  const out: string[] = [];
  for (const block of blocks) {
    for (const { segment } of seg.segment(block)) {
      const s = segment.replace(/\s+/g, " ").trim();
      if (s && ALNUM.test(s)) out.push(...splitLong(s));
    }
  }
  return out;
}

export async function pageSentences(pdf: PdfLike, n: number): Promise<string[]> {
  const page = await pdf.getPage(n);
  const content = await page.getTextContent();
  let raw = "";
  for (const item of content.items) {
    if (typeof item.str !== "string") continue;
    raw += item.str;
    if (item.hasEOL) raw += "\n";
  }
  return toSentences(raw);
}

type DomIndex = { norm: string; map: Array<[Text, number]> };

/** Letters/digits of a page's text layer, each pointing back at its DOM position. */
function domIndex(pageEl: HTMLElement): DomIndex | null {
  const layer = pageEl.querySelector(".textLayer");
  if (!layer) return null;
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  let text = "";
  const map: Array<[Text, number]> = [];
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    let off = 0;
    for (const ch of node.data) {
      if (ALNUM.test(ch)) {
        const lc = ch.toLowerCase();
        text += lc;
        for (let k = 0; k < lc.length; k++) map.push([node, off]);
      }
      off += ch.length;
    }
  }
  return text ? { norm: text, map } : null;
}

/**
 * Where each sentence sits in the page's text, found in order so repeated
 * sentences map to the right occurrence. Positions don't depend on zoom.
 */
export function locate(pageEl: HTMLElement, sentences: string[]): Array<[number, number] | null> | null {
  const idx = domIndex(pageEl);
  if (!idx) return null;
  let cursor = 0;
  return sentences.map((s) => {
    const n = norm(s);
    if (!n) return null;
    let at = idx.norm.indexOf(n, cursor);
    if (at < 0) {
      // Fall back to the opening words when the PDF's text layer differs slightly.
      const head = n.slice(0, Math.min(16, n.length));
      at = idx.norm.indexOf(head, cursor);
      if (at < 0) return null;
      const end = Math.min(idx.norm.length, at + n.length);
      cursor = end;
      return [at, end];
    }
    cursor = at + n.length;
    return [at, at + n.length];
  });
}

/** Page-relative bars for one located sentence. */
export function sentenceRects(pageEl: HTMLElement, span: [number, number]): Rect[] | null {
  const idx = domIndex(pageEl);
  if (!idx || span[1] > idx.map.length || span[0] >= span[1]) return null;
  const [sNode, sOff] = idx.map[span[0]];
  const [eNode, eOff] = idx.map[span[1] - 1];
  const range = document.createRange();
  range.setStart(sNode, sOff);
  range.setEnd(eNode, Math.min(eNode.data.length, eOff + 1));
  const rects = rangeRects(range, pageEl);
  return rects.length ? rects : null;
}
