import type { NextConfig } from "next";

// Django runs alongside; everything under /api and /media is proxied to it,
// so the browser only ever talks to one origin (no CORS).
const API_ORIGIN = process.env.FOLIO_API_ORIGIN ?? "http://127.0.0.1:8000";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Proxied request bodies are capped at 10 MB by default; books are bigger.
  experimental: {
    proxyClientMaxBodySize: "500mb",
  },
  async rewrites() {
    return [
      { source: "/api/:path*", destination: `${API_ORIGIN}/api/:path*` },
      { source: "/media/:path*", destination: `${API_ORIGIN}/media/:path*` },
    ];
  },
};

export default nextConfig;
