"use client";

import type { Narrator } from "@/lib/useNarrator";
import { SPEED_MAX, SPEED_MIN } from "@/lib/useNarrator";
import * as I from "./icons";

const fmt = (s: number) => `${Number.isInteger(s * 10) ? s.toFixed(1) : s.toFixed(2)}×`;

export default function NarratorBar({ n, lifted }: { n: Narrator; lifted: boolean }) {
  const busy = n.status === "loading";
  const playing = n.status === "playing" || busy;
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  const pct = ((n.speed - SPEED_MIN) / (SPEED_MAX - SPEED_MIN)) * 100;

  return (
    <div
      className={`narrator${lifted ? " lifted" : ""}${n.status === "playing" ? " is-playing" : ""}`}
      role="region"
      aria-label="Read aloud"
      onMouseDown={stop}
      onMouseUp={stop}
      onTouchStart={stop}
      onTouchEnd={stop}
    >
      {n.browserVoices && n.offer && (
        <div className="nb-card" role="dialog" aria-label="Get the reading voices">
          <p className="nb-card-title serif">Hear this book read aloud</p>
          <p>
            Two natural voices, made right here in your browser. They download once, about 90&nbsp;MB, and then
            start instantly next time.
          </p>
          <p className="nb-card-note">English books only for now.</p>
          <div className="nb-card-actions">
            <button className="nb-card-btn" onClick={n.close}>
              Not now
            </button>
            <button className="nb-card-btn primary" onClick={n.downloadVoices}>
              Download voices
            </button>
          </div>
        </div>
      )}
      {n.browserVoices && n.pack === "downloading" && (
        <div className="nb-card" role="status" aria-live="polite">
          <p className="nb-card-title serif">Getting the voices ready…</p>
          <div className="nb-progress" style={{ "--p": `${Math.round(n.packProgress * 100)}%` } as React.CSSProperties}>
            <span />
          </div>
          <p className="nb-card-note">
            {Math.round(n.packProgress * 90)} of about 90 MB. Reading starts on its own when it&apos;s done.
          </p>
        </div>
      )}
      <div className="nb-transport">
        <button className="nb-btn" onClick={() => n.skip(-1)} title="Previous sentence" aria-label="Previous sentence">
          <I.SkipBack width={16} height={16} />
        </button>
        <button
          className={`nb-play${busy ? " busy" : ""}`}
          onClick={n.toggle}
          title={playing ? "Pause (L)" : "Play (L)"}
          aria-label={playing ? "Pause" : "Play"}
        >
          {playing && !busy ? <I.Pause width={16} height={16} /> : <I.Play width={16} height={16} />}
        </button>
        <button className="nb-btn" onClick={() => n.skip(1)} title="Next sentence" aria-label="Next sentence">
          <I.SkipForward width={16} height={16} />
        </button>
      </div>

      <span className="nb-sep" />

      <div className="nb-seg" role="radiogroup" aria-label="Voice">
        {(["female", "male"] as const).map((v) => (
          <button
            key={v}
            role="radio"
            aria-checked={n.voice === v}
            className={n.voice === v ? "on" : ""}
            onClick={() => n.setVoice(v)}
          >
            {v === "female" ? "Female" : "Male"}
          </button>
        ))}
      </div>

      <span className="nb-sep" />

      <div className="nb-speed">
        <input
          type="range"
          min={SPEED_MIN}
          max={SPEED_MAX}
          step={0.05}
          value={n.speed}
          onChange={(e) => n.setSpeed(Number(e.target.value))}
          aria-label="Reading speed"
          style={{ "--p": `${pct}%`, "--one": `${((1 - SPEED_MIN) / (SPEED_MAX - SPEED_MIN)) * 100}%` } as React.CSSProperties}
        />
        <button className="nb-rate" onClick={() => n.setSpeed(1)} title="Back to normal speed">
          {fmt(n.speed)}
        </button>
      </div>

      <span className="nb-sep" />

      <button className="nb-btn" onClick={n.close} title="Stop reading" aria-label="Stop reading">
        <I.Close width={16} height={16} />
      </button>
    </div>
  );
}
