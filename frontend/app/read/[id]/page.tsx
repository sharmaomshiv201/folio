"use client";

import dynamic from "next/dynamic";
import { useParams } from "next/navigation";

// The readers need the browser, so they never render on the server.
const BookReader = dynamic(() => import("@/components/BookReader"), {
  ssr: false,
  loading: () => <div className="reader-boot" />,
});

export default function ReadPage() {
  const { id } = useParams<{ id: string }>();
  return <BookReader bookId={decodeURIComponent(id)} />;
}
