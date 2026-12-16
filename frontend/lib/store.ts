"use client";

import { api, type Book, type Highlight, type HighlightColor } from "./api";
import {
  addLocalHighlight,
  getLocal,
  getLocalFile,
  isLocalId,
  removeLocalHighlight,
  updateLocal,
  updateLocalHighlight,
} from "./local";

type NewHighlight = { page: number; rects: Highlight["rects"]; text: string; color: HighlightColor };

export type BookStore = {
  local: boolean;
  load(): Promise<{ book: Book; file: string; highlights: Highlight[] }>;
  saveProgress(page: number): Promise<unknown>;
  addHighlight(h: NewHighlight): Promise<Highlight>;
  updateHighlight(id: number, patch: Partial<Pick<Highlight, "color" | "note">>): Promise<unknown>;
  deleteHighlight(id: number): Promise<unknown>;
  /** Frees anything load() allocated (the in-browser file's object URL). */
  dispose(): void;
};

/** The reader talks to this, whether the book is in the account or only in this browser. */
export function storeFor(id: string): BookStore {
  if (isLocalId(id)) {
    let url = "";
    return {
      local: true,
      async load() {
        const [book, file] = await Promise.all([getLocal(id), getLocalFile(id)]);
        url = URL.createObjectURL(file);
        return { book, file: url, highlights: book.highlights };
      },
      saveProgress: (page) => updateLocal(id, { last_page: page }),
      addHighlight: (h) => addLocalHighlight(id, h),
      updateHighlight: (hid, patch) => updateLocalHighlight(id, hid, patch),
      deleteHighlight: (hid) => removeLocalHighlight(id, hid),
      dispose: () => url && URL.revokeObjectURL(url),
    };
  }
  const n = Number(id);
  return {
    local: false,
    async load() {
      const [book, highlights] = await Promise.all([api.book(n), api.highlights(n)]);
      return { book, file: book.file_url, highlights };
    },
    saveProgress: (page) => api.updateBook(n, { last_page: page }),
    addHighlight: (h) => api.addHighlight({ book: n, ...h }),
    updateHighlight: (hid, patch) => api.updateHighlight(hid, patch),
    deleteHighlight: (hid) => api.deleteHighlight(hid),
    dispose: () => {},
  };
}
