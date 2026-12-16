"use client";

import { useCallback, useEffect, useState } from "react";
import { auth, type Session } from "./api";

// One shared copy so pages don't flash "signed out" while it loads again.
let cached: Session | null = null;
const listeners = new Set<(s: Session | null) => void>();

export function setSession(s: Session | null) {
  cached = s;
  listeners.forEach((l) => l(s));
}

export function useSession() {
  const [session, set] = useState<Session | null>(cached);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setSession(await auth.session());
      setError(null);
    } catch {
      setError("The library server isn't reachable.");
    }
  }, []);

  useEffect(() => {
    listeners.add(set);
    refresh();
    return () => {
      listeners.delete(set);
    };
  }, [refresh]);

  return { session, loading: session === null && !error, error, refresh };
}
