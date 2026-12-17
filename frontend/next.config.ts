import type { NextConfig } from "next";

// Django runs alongside; everything under /api is proxied to it,
// so the browser only ever talks to one origin (no CORS).
const API_ORIGIN = process.env.FOLIO_API_ORIGIN ?? "http://127.0.0.1:8000";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Proxied request bodies are capped at 10 MB by default; books are bigger.
  experimental: {
    proxyClientMaxBodySize: "500mb",
  },
  // The reader page is "cross-origin isolated" so the in-browser voices can use
  // every CPU core instead of one, which keeps them ahead of the speech.
  // Links into and out of the reader are full page loads so this applies.
  async headers() {
    const isolated = [
      { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
      { key: "Cross-Origin-Embedder-Policy", value: "credentialless" },
    ];
    return [
      { source: "/read/:path*", headers: isolated },
      { source: "/voice/:path*", headers: isolated },
      { source: "/pdf.worker.min.mjs", headers: isolated },
    ];
  },
  async rewrites() {
    return [
      { source: "/api/:path*", destination: `${API_ORIGIN}/api/:path*` },
    ];
  },
};

export default nextConfig;
