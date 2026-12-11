import path from "node:path";
import type { NextConfig } from "next";

const apiPort = process.env.API_PORT ?? "4000";
const maxUploadMb = Number.parseInt(process.env.MAX_UPLOAD_MB ?? "25", 10) || 25;

const nextConfig: NextConfig = {
  // The shared contracts package is TypeScript source in the monorepo.
  transpilePackages: ["@papertrail/shared"],
  turbopack: { root: path.join(__dirname, "../..") },
  poweredByHeader: false,
  experimental: {
    // The proxy truncates request bodies at 10 MB by default, which breaks
    // larger uploads. Allow a little more than the API's limit so the API
    // stays the single place that enforces (and explains) the size limit.
    proxyClientMaxBodySize: `${maxUploadMb + 2}mb`,
    proxyTimeout: 120_000,
  },
  // The browser only ever talks to this origin; /api is proxied to Express.
  // Same origin means the session cookie stays first-party and no CORS is needed.
  async rewrites() {
    return [{ source: "/api/:path*", destination: `http://127.0.0.1:${apiPort}/api/:path*` }];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
