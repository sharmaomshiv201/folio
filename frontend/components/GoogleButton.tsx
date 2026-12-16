"use client";

import { useEffect, useRef, useState } from "react";

type CredentialResponse = { credential: string };
type GoogleId = {
  initialize(o: {
    client_id: string;
    callback: (r: CredentialResponse) => void;
    ux_mode?: "popup" | "redirect";
    auto_select?: boolean;
    cancel_on_tap_outside?: boolean;
    itp_support?: boolean;
  }): void;
  renderButton(el: HTMLElement, o: Record<string, unknown>): void;
};
declare global {
  interface Window {
    google?: { accounts: { id: GoogleId } };
  }
}

let scriptPromise: Promise<void> | null = null;
function loadScript() {
  scriptPromise ??= new Promise<void>((resolve, reject) => {
    if (window.google?.accounts?.id) return resolve();
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client";
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      scriptPromise = null;
      reject(new Error("Couldn't reach Google. Check your connection."));
    };
    document.head.appendChild(s);
  });
  return scriptPromise;
}

// Google's library keeps one callback per page; route it to whichever button is mounted.
let handler: ((r: CredentialResponse) => void) | null = null;
let initializedFor = "";

/** Google's own "Continue with Google" button (its look is required by Google's terms). */
export default function GoogleButton({
  clientId,
  onCredential,
  onError,
}: {
  clientId: string;
  onCredential: (credential: string) => void;
  onError: (message: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    handler = (r) => onCredential(r.credential);
  });

  useEffect(() => {
    let alive = true;
    loadScript()
      .then(() => {
        const id = window.google?.accounts?.id;
        if (!alive || !id || !box.current) return;
        if (initializedFor !== clientId) {
          id.initialize({
            client_id: clientId,
            callback: (r) => handler?.(r),
            ux_mode: "popup",
            cancel_on_tap_outside: true,
            itp_support: true,
          });
          initializedFor = clientId;
        }
        id.renderButton(box.current, {
          type: "standard",
          theme: "outline",
          size: "large",
          text: "continue_with",
          shape: "pill",
          logo_alignment: "center",
          width: Math.min(336, box.current.clientWidth || 336),
        });
        setReady(true);
      })
      .catch((e: Error) => alive && onError(e.message));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientId]);

  return <div ref={box} className={`google-btn${ready ? " ready" : ""}`} aria-busy={!ready} />;
}
