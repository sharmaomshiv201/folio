// Look up a word: its meaning (Free Dictionary API) and a Hindi translation
// (MyMemory), or the English for a Hindi word. Both are free, need no key, and
// are called straight from the reader's browser, so each reader's lookups count
// only against their own allowance.

export type Sense = { text: string; example?: string };
export type Meaning = { pos: string; senses: Sense[] };
export type Entry = { word: string; phonetic?: string; audio?: string; meanings: Meaning[] };

const DEVANAGARI = /[\u0900-\u097F]/;
export const isHindi = (s: string) => DEVANAGARI.test(s);

/** The selection, tidied for a lookup: quotes and edge punctuation dropped. */
export function lookupTerm(text: string) {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
    .replace(/[’']s$/u, "");
}

/** A word or short phrase (up to three words), not a passage. */
export function canLookUp(text: string) {
  const t = lookupTerm(text);
  return t.length > 0 && t.length <= 40 && t.split(" ").length <= 3;
}

const definitions = new Map<string, Promise<Entry | null>>();
const translations = new Map<string, Promise<string | null>>();

type ApiEntry = {
  word: string;
  phonetic?: string;
  phonetics?: Array<{ text?: string; audio?: string }>;
  meanings?: Array<{ partOfSpeech: string; definitions: Array<{ definition: string; example?: string }> }>;
};

/** Meanings of an English word or phrase; null if the dictionary has none. */
export function define(term: string): Promise<Entry | null> {
  const word = lookupTerm(term).toLowerCase();
  let p = definitions.get(word);
  if (!p) {
    p = fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`)
      .then(async (r) => {
        if (r.status === 404) return null;
        if (!r.ok) throw new Error("The dictionary isn't reachable right now.");
        const entries = (await r.json()) as ApiEntry[];
        if (!Array.isArray(entries) || !entries.length) return null;
        const phonetics = entries.flatMap((e) => e.phonetics ?? []);
        const audio =
          phonetics.find((ph) => ph.audio && /-(us|uk)\.mp3$/.test(ph.audio))?.audio ?? phonetics.find((ph) => ph.audio)?.audio;
        const byPos = new Map<string, Sense[]>();
        for (const e of entries)
          for (const m of e.meanings ?? []) {
            const list = byPos.get(m.partOfSpeech) ?? [];
            for (const d of m.definitions) if (list.length < 3) list.push({ text: d.definition, example: d.example });
            byPos.set(m.partOfSpeech, list);
          }
        return {
          word: entries[0].word,
          phonetic: entries.find((e) => e.phonetic)?.phonetic ?? phonetics.find((ph) => ph.text)?.text,
          audio: audio ? (audio.startsWith("//") ? `https:${audio}` : audio) : undefined,
          meanings: [...byPos].slice(0, 3).map(([pos, senses]) => ({ pos, senses })),
        };
      })
      .catch((e) => {
        definitions.delete(word);
        throw e;
      });
    definitions.set(word, p);
  }
  return p;
}

/** A short translation between English and Hindi; null if none came back. */
export function translate(term: string, from: "en" | "hi", to: "en" | "hi"): Promise<string | null> {
  const text = lookupTerm(term);
  const key = `${from}|${to}|${text.toLowerCase()}`;
  let p = translations.get(key);
  if (!p) {
    const q = new URLSearchParams({ q: text, langpair: `${from}|${to}` });
    p = fetch(`https://api.mymemory.translated.net/get?${q}`)
      .then(async (r) => {
        if (!r.ok) return null;
        const d = (await r.json()) as { responseStatus?: number | string; responseData?: { translatedText?: string } };
        const out = d.responseData?.translatedText?.trim();
        if (Number(d.responseStatus) !== 200 || !out || /MYMEMORY WARNING|QUERY LENGTH LIMIT/i.test(out)) return null;
        if (out.toLowerCase() === text.toLowerCase()) return null;
        return out;
      })
      .catch(() => {
        translations.delete(key);
        return null;
      });
    translations.set(key, p);
  }
  return p;
}
