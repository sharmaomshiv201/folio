"use client";

import dynamic from "next/dynamic";
import { useParams } from "next/navigation";

// pdf.js needs the browser, so the reader never renders on the server.
const Reader = dynamic(() => import("@/components/Reader"), {
  ssr: false,
  loading: () => <div className="reader-boot" />,
});

export default function ReadPage() {
  const { id } = useParams<{ id: string }>();
  return <Reader bookId={decodeURIComponent(id)} />;
}
