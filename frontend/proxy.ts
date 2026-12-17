import { NextResponse, type NextRequest } from "next/server";

// Runs before /api requests are forwarded to Django.
// Visitors can send any X-Forwarded-For they like, so those headers are
// dropped. On Vercel, whose edge sets the real address, that address is passed
// on, signed with FOLIO_PROXY_SECRET so Django knows it came from here.
const SPOOFABLE = ["x-forwarded-for", "x-real-ip", "x-folio-client-ip", "x-folio-proxy-secret", "x-folio-site"];

export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  const platformIp =
    process.env.VERCEL === "1"
      ? (request.headers.get("x-real-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0])?.trim()
      : undefined;
  for (const h of SPOOFABLE) headers.delete(h);

  const secret = process.env.FOLIO_PROXY_SECRET;
  if (platformIp && secret) {
    headers.set("x-folio-client-ip", platformIp);
    headers.set("x-folio-proxy-secret", secret);
    // The address the visitor's browser is on, so Django can match it
    // against the browser's Origin header (see backend/library/csrf.py).
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
    if (host) headers.set("x-folio-site", `https://${host}`);
  }
  return NextResponse.next({ request: { headers } });
}

export const config = { matcher: "/api/:path*" };
