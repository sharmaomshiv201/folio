// Read-aloud for EPUB sections: the sentences of a chapter, and where each one
// sits in the chapter as it's shown, so the voice can mark what it's reading.
import { norm, toSentences } from "./narration";

const ALNUM = /[\p{L}\p{N}]/u;
const BLOCK = "p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,figcaption,dt,dd,td,th,div,section,article,aside,header,footer,body";
const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "SVG", "TITLE", "HEAD", "RT", "RP"]);

function textNodes(root: Node): Text[] {
  const doc = root.ownerDocument ?? (root as Document);
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      for (let p = n.parentElement; p; p = p.parentElement) if (SKIP.has(p.tagName.toUpperCase())) return NodeFilter.FILTER_REJECT;
      return n.nodeValue && ALNUM.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    },
  });
  const out: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) out.push(n as Text);
  return out;
}

/** The sentences of a chapter, paragraph by paragraph, in reading order. */
export function sectionSentences(root: Element): string[] {
  const paragraphs: string[] = [];
  let block: Element | null = null;
  let cur = "";
  for (const node of textNodes(root)) {
    const b = node.parentElement?.closest(BLOCK) ?? null;
    if (b !== block && cur.trim()) {
      paragraphs.push(cur);
      cur = "";
    }
    block = b;
    cur += node.data;
  }
  if (cur.trim()) paragraphs.push(cur);
  return paragraphs.flatMap((p) => toSentences(p.replace(/\s+/g, " ").trim()));
}

type Index = { norm: string; map: Array<[Text, number]> };
const indexes = new WeakMap<Document, Index>();

function indexOf(doc: Document): Index {
  const cached = indexes.get(doc);
  if (cached) return cached;
  let text = "";
  const map: Array<[Text, number]> = [];
  for (const node of textNodes(doc.body)) {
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
  const idx = { norm: text, map };
  indexes.set(doc, idx);
  return idx;
}

/** Each sentence's span in the shown chapter, found in order (so repeats land right). */
export function locateSentences(doc: Document, sentences: string[]): Array<[number, number] | null> {
  const idx = indexOf(doc);
  let cursor = 0;
  return sentences.map((s) => {
    const n = norm(s);
    if (!n) return null;
    let at = idx.norm.indexOf(n, cursor);
    let end = at + n.length;
    if (at < 0) {
      at = idx.norm.indexOf(n.slice(0, Math.min(16, n.length)), cursor);
      if (at < 0) return null;
      end = Math.min(idx.norm.length, at + n.length);
    }
    cursor = end;
    return [at, end];
  });
}

/** A DOM range covering one located sentence. */
export function sentenceRange(doc: Document, span: [number, number]): Range | null {
  const idx = indexOf(doc);
  if (span[1] > idx.map.length || span[0] >= span[1]) return null;
  const [startNode, startOff] = idx.map[span[0]];
  const [endNode, endOff] = idx.map[span[1] - 1];
  const r = doc.createRange();
  r.setStart(startNode, startOff);
  r.setEnd(endNode, Math.min(endNode.data.length, endOff + 1));
  return r;
}
