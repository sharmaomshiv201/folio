import type { Metadata } from "next";
import LegalPage, { Contact } from "@/components/LegalPage";

export const metadata: Metadata = { title: "Privacy · Folio" };

export default function Privacy() {
  return (
    <LegalPage title="Privacy">
      <p>
        Folio is a quiet place to read PDF and EPUB books. This page explains what it keeps about you, why, and how to remove it.
        In short: your books are yours, nobody else can see them, and nothing is sold or used for advertising.
      </p>

      <h2 className="serif">Reading as a guest</h2>
      <p>
        If you don&rsquo;t sign in, the book you open, its highlights and your reading position are stored only in your
        own browser. They are never uploaded to Folio. Clearing your browser&rsquo;s data removes them.
      </p>
      <p>
        To limit guests to one book, the server records a scrambled fingerprint of your internet address (a one-way
        hash mixed with a secret key, not the address itself) and a fingerprint of the file. These are deleted
        automatically after 24 hours.
      </p>

      <h2 className="serif">With an account</h2>
      <ul>
        <li>
          <strong>Account:</strong> your email address and, if you give it, your name. Passwords are stored only as
          a secure hash. If you continue with Google, we receive your name and email address from Google, and
          nothing else.
        </li>
        <li>
          <strong>Your library:</strong> the books you upload, a small cover image (the first page, or the EPUB&rsquo;s own cover), your
          highlights and where you stopped reading. Only you can open them; files are served through links that
          expire within minutes.
        </li>
        <li>
          <strong>Cookies:</strong> one cookie keeps you signed in and one protects your requests from forgery.
          There are no tracking or advertising cookies.
        </li>
        <li>
          <strong>Visit counts:</strong> to see how many people use Folio, page views are counted with Vercel Web
          Analytics. It uses no cookies and doesn&apos;t identify you; it records the page, country, browser and
          device type.
        </li>
      </ul>

      <h2 className="serif">Who else is involved</h2>
      <p>
        Folio runs on a few services that process data on its behalf: a web host for the site and server, a
        database host, a storage provider for books, and Google if you choose to sign in with Google. They store data
        only to run Folio. Your documents are not shared with anyone else.
      </p>
      <p>
        When you look up a word, that word (only the word, not the book) goes to the Free Dictionary API
        (dictionaryapi.dev) for its meaning and to MyMemory (Translated) for its translation. Free classics are downloaded from
        Project Gutenberg (gutenberg.org) when you add one.
      </p>
      <p>
        If you choose to download the reading voices, your browser fetches them from Hugging Face and jsDelivr,
        which see an ordinary download request. The voices run on your own device, so the text being read never
        leaves it.
      </p>

      <h2 className="serif">Deleting your data</h2>
      <p>
        You can remove any book, with its highlights, from your library at any time. To delete everything, open the
        account menu and choose <em>Delete account</em>: your account, books, files and highlights are erased
        permanently.
      </p>

      <h2 className="serif">Contact</h2>
      <p>
        Questions or requests about your data: <Contact />.
      </p>
    </LegalPage>
  );
}
