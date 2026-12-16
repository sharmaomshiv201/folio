import type { Metadata } from "next";
import LegalPage, { Contact } from "@/components/LegalPage";

export const metadata: Metadata = { title: "Terms · Folio" };

export default function Terms() {
  return (
    <LegalPage title="Terms">
      <p>By using Folio you agree to these terms. They&rsquo;re short and meant to be read.</p>

      <h2 className="serif">Your documents</h2>
      <ul>
        <li>Upload only documents you have the right to read and store, such as your own files or books you own.</li>
        <li>Your library is private to you. Folio is for reading, not for sharing or distributing documents.</li>
        <li>You keep all rights to what you upload. Folio only stores and displays it so you can read it.</li>
      </ul>

      <h2 className="serif">Fair use</h2>
      <p>
        Don&rsquo;t use Folio to upload unlawful material, to overload or attack the service, or to get around its
        limits (such as the guest limit). Accounts that do may be suspended, and unlawful content removed.
      </p>

      <h2 className="serif">The service</h2>
      <p>
        Folio is provided as it is, without guarantees. We work to keep it running and your data safe, but please
        keep your own copies of important documents. Features may change, and the service may be paused or ended;
        if it is, we will try to give notice so you can download your books.
      </p>

      <h2 className="serif">Ending</h2>
      <p>
        You can stop using Folio and delete your account at any time from the account menu. These terms may be
        updated; the date above shows the latest version.
      </p>

      <h2 className="serif">Contact</h2>
      <p>
        <Contact />
      </p>
    </LegalPage>
  );
}
