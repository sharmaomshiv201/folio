"use client";

import type { Highlight } from "@/lib/api";
import * as I from "./icons";

type Props = {
  open: boolean;
  title: string;
  highlights: Highlight[];
  onClose: () => void;
  onJump: (h: Highlight) => void;
  onRemove: (id: number) => void;
  /** Where a highlight is, shown under it (PDF: "p. 12"; EPUB: the chapter). */
  placeOf?: (h: Highlight) => string;
  /** Reading order (EPUB passages within a chapter aren't ordered by page). */
  order?: (a: Highlight, b: Highlight) => number;
};

const byPage = (a: Highlight, b: Highlight) => a.page - b.page || a.created_at.localeCompare(b.created_at);
const pageOf = (h: Highlight) => `p. ${h.page}`;

function exportMarkdown(title: string, highlights: Highlight[], placeOf: Props["placeOf"], order: Props["order"]) {
  const body = [...highlights]
    .sort(order ?? byPage)
    .map((h) => {
      const place = (placeOf ?? pageOf)(h);
      return `> ${h.text}${place ? `\n\n_${place}_` : ""}${h.note ? `\n\n${h.note}` : ""}`;
    })
    .join("\n\n---\n\n");
  const blob = new Blob([`# ${title}\n\n${body}\n`], { type: "text/markdown" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${title.replace(/[^\w\- ]+/g, "").trim() || "highlights"} - highlights.md`;
  a.click();
  URL.revokeObjectURL(a.href);
}

export default function HighlightsPanel({ open, title, highlights, onClose, onJump, onRemove, placeOf, order }: Props) {
  const sorted = [...highlights].sort(order ?? ((a, b) => a.page - b.page || a.id - b.id));
  const place = placeOf ?? pageOf;

  return (
    <>
      <div className={`scrim${open ? " open" : ""}`} onClick={onClose} />
      <aside className={`panel${open ? " open" : ""}`} aria-hidden={!open}>
        <div className="panel-head">
          <div>
            <div className="eyebrow">Highlights</div>
            <div className="panel-count serif">
              {highlights.length ? `${highlights.length} passage${highlights.length > 1 ? "s" : ""}` : "None yet"}
            </div>
          </div>
          <div className="panel-actions">
            {highlights.length > 0 && (
              <button className="icon-btn" onClick={() => exportMarkdown(title, highlights, placeOf, order)} title="Export as Markdown" aria-label="Export">
                <I.Download />
              </button>
            )}
            <button className="icon-btn" onClick={onClose} aria-label="Close">
              <I.Close />
            </button>
          </div>
        </div>

        {sorted.length === 0 ? (
          <p className="panel-empty">
            Select any passage while you read, then pick a colour. It will wait for you here.
          </p>
        ) : (
          <ol className="hl-list">
            {sorted.map((h) => (
              <li key={h.id} className={`hl-item c-${h.color}`}>
                <button className="hl-jump" onClick={() => onJump(h)}>
                  <span className="hl-text serif">{h.text}</span>
                  {place(h) && <span className="hl-page">{place(h)}</span>}
                </button>
                <button className="hl-del" onClick={() => onRemove(h.id)} aria-label="Remove highlight">
                  <I.Trash width={15} height={15} />
                </button>
              </li>
            ))}
          </ol>
        )}
      </aside>
    </>
  );
}
