"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { ApiError, auth } from "@/lib/api";
import { setSession, useSession } from "@/lib/session";
import GoogleButton from "@/components/GoogleButton";
import { SiteFooter } from "@/components/LegalPage";

type Mode = "signin" | "signup";

/** Only ever send people back to a page on this site. */
const safeNext = (n: string | null) => (n && n.startsWith("/") && !n.startsWith("//") ? n : "/");

function AuthForm() {
  const router = useRouter();
  // The reader needs a full page load (see next.config.ts); other pages don't.
  const go = (to: string) => (to.startsWith("/read/") ? window.location.assign(to) : router.replace(to));
  const params = useSearchParams();
  const next = safeNext(params.get("next"));
  const { session } = useSession();
  const [mode, setMode] = useState<Mode>(params.get("mode") === "signup" ? "signup" : "signin");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ form?: string; email?: string; password?: string }>({});

  useEffect(() => {
    if (session?.user) go(next);
  }, [session, next, router]);

  useEffect(() => {
    document.title = mode === "signup" ? "Create account · Folio" : "Sign in · Folio";
  }, [mode]);

  const withGoogle = async (credential: string) => {
    setBusy(true);
    setError({});
    try {
      setSession(await auth.google(credential));
      go(next);
    } catch (err) {
      setError({ form: (err as Error).message });
      setBusy(false);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError({});
    try {
      const s = mode === "signup" ? await auth.signup(email, password, name) : await auth.login(email, password);
      setSession(s);
      go(next);
    } catch (err) {
      const f = err instanceof ApiError ? err.fields : undefined;
      if (f?.email || f?.password) setError({ email: f.email?.[0], password: f.password?.join(" ") });
      else
        setError({
          form:
            err instanceof ApiError && err.status === 429
              ? "Too many attempts. Wait a minute and try again."
              : (err as Error).message,
        });
    } finally {
      setBusy(false);
    }
  };

  const signup = mode === "signup";
  return (
    <main className="auth-wrap">
      <Link href="/" className="brand-mark serif auth-brand">Folio</Link>
      <form className="auth-card" onSubmit={submit} noValidate>
        <h1 className="serif">{signup ? "Start your library" : "Welcome back"}</h1>
        <p className="muted auth-sub">
          {signup
            ? "Keep your books, highlights and place on every device. Free."
            : "Sign in to open your library."}
        </p>

        {session?.google_client_id && (
          <>
            <GoogleButton
              clientId={session.google_client_id}
              onCredential={withGoogle}
              onError={(m) => setError({ form: m })}
            />
            <div className="auth-or">
              <span>or {signup ? "sign up" : "sign in"} with email</span>
            </div>
          </>
        )}

        {signup && (
          <label className="field">
            <span>Name <em className="muted">(optional)</em></span>
            <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={80} />
          </label>
        )}
        <label className="field">
          <span>Email</span>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
            required
            aria-invalid={!!error.email}
          />
          {error.email && <small className="field-error">{error.email}</small>}
        </label>
        <label className="field">
          <span>Password</span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={signup ? "new-password" : "current-password"}
            required
            minLength={signup ? 8 : undefined}
            aria-invalid={!!error.password}
          />
          {error.password ? (
            <small className="field-error">{error.password}</small>
          ) : (
            signup && <small className="muted">At least 8 characters, not just numbers.</small>
          )}
        </label>

        {error.form && <p className="auth-error" role="alert">{error.form}</p>}

        <button className="pill solid auth-submit" disabled={busy || !email || !password}>
          {busy ? "One moment…" : signup ? "Create account" : "Sign in"}
        </button>

        <p className="auth-switch muted">
          {signup ? "Already have an account?" : "New here?"}{" "}
          <button
            type="button"
            onClick={() => {
              setMode(signup ? "signin" : "signup");
              setError({});
            }}
          >
            {signup ? "Sign in" : "Create one"}
          </button>
        </p>
      </form>
      <Link href="/" className="auth-guest muted">
        Continue as a guest &rarr;
      </Link>
      <p className="auth-fine muted">
        By continuing you agree to the <Link href="/terms">Terms</Link> and <Link href="/privacy">Privacy</Link> notes.
      </p>
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<main className="auth-wrap" />}>
      <AuthForm />
    </Suspense>
  );
}
