import type { NextConfig } from "next";

// What middleware.ts leaves out: the site's own files. /fonts/ needs a policy all the same, because Next answers a name that is not there with the
// whole 404 page. No script runs under this one, and nothing goes out. Never for a path that the middleware covers: a browser that gets two policies
// obeys both, and the page would stay blank. (Written here and not imported: a server started with `next start` reads this file without the rest.)
const FILES_POLICY =
  "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// NEXT_PUBLIC_API_URL (default http://localhost:8000, see lib/api.ts) is inlined at build time.
const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The reader must stay free of chrome that is not ours, even in dev.
  devIndicators: { buildActivity: false, appIsrStatus: false },
  // Every page is rendered per request (middleware.ts), and the router would ask the server for it again at each visit. What the server sends holds no
  // data (the screens ask the API for that), so it keeps it for 5 minutes, as long as Next keeps a page from the build.
  experimental: { staleTimes: { dynamic: 300 } },
  headers: async () =>
    ["/_next/static/:path+", "/fonts/:path+", "/favicon.ico", "/icon.svg"].map((source) => ({
      source,
      headers: [{ key: "Content-Security-Policy", value: FILES_POLICY }],
    })),
};

export default nextConfig;
