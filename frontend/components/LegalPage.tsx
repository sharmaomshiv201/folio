import Link from "next/link";

export const CONTACT = process.env.NEXT_PUBLIC_CONTACT_EMAIL ?? "";
export const UPDATED = "16 December 2026";

export function Contact() {
  return CONTACT ? <a href={`mailto:${CONTACT}`}>{CONTACT}</a> : <span>the contact address shown on this site</span>;
}

export default function LegalPage({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="legal">
      <header className="legal-head">
        <Link href="/" className="brand-mark serif">Folio</Link>
      </header>
      <article className="legal-body">
        <h1 className="serif">{title}</h1>
        <p className="muted legal-updated">Last updated {UPDATED}</p>
        {children}
      </article>
      <SiteFooter />
    </main>
  );
}

export function SiteFooter() {
  return (
    <footer className="site-footer muted">
      <Link href="/privacy">Privacy</Link>
      <span aria-hidden>·</span>
      <Link href="/terms">Terms</Link>
    </footer>
  );
}
