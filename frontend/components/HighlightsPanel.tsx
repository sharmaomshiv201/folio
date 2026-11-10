"use client";

import type { Highlight } from "@/lib/api";
import * as I from "./icons";

type Props = {
  open: boolean;
  title: string;
  highlights: Highlight[];
  onClose: () => void;
  onJump: (page: number) => void;
  onRemove: (id: number) => void;
};

function exportMarkdown(title: string, highlights: Highlight[]) {
  const body = [...highlights]
    .sort((a, b) => a.page - b.page || a.created_at.localeCompare(b.created_at))
    .map((h) => `> ${h.text}\n\n_p. ${h.page}_${h.note ? `\n\n${h.note}` : ""}`)
    .join("\n\n---\n\n");
  const blob = new Blob([`# ${title}\n\n${body}\n`], { type: "text/markdown" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${title.replace(/[^\w\- ]+/g, "").trim() || "highlights"} - highlights.md`;
  a.click();
  URL.revokeObjectURL(a.href);
}

export default function HighlightsPanel({ open, title, highlights, onClose, onJump, onRemove }: Props) {
  const sorted = [...highlights].sort((a, b) => a.page - b.page || a.id - b.id);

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
              <button className="icon-btn" onClick={() => exportMarkdown(title, highlights)} title="Export as Markdown" aria-label="Export">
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
                <button className="hl-jump" onClick={() => onJump(h.page)}>
                  <span className="hl-text serif">{h.text}</span>
                  <span className="hl-page">p. {h.page}</span>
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
