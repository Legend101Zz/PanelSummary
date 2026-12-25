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
  // The title and the preview tags stand in the first bytes of a page for everybody. Next sends them later, somewhere in the body, to whoever is not on
  // its list of robots, and a chat app that is not on it would show no preview. Only the shared pages wait for theirs (lib/serverApi.ts: 2 seconds at most).
  htmlLimitedBots: /.*/,
  // An address with a slash at its end goes to the one without it, as by Next's own rule. But that one also answers for /s/{link}/, before the middleware runs:
  // it repeats the secret link in the answer, which a browser keeps. Such a page is answered as it is asked for. (Not in the middleware: that can only name a
  // full address, and behind the https proxy it takes the server's own for it.)
  skipTrailingSlashRedirect: true,
  redirects: async () => [{ source: "/:path((?!(?:s|%73)/).+)/", destination: "/:path", permanent: true }],
  // Next's own service that makes pictures smaller (/_next/image) is closed: it answers "not found". Nothing of ours uses it, and it writes the address of
  // a picture that it can't read into the log: for the preview of a private manga that address is a secret (backend/app/api/cards.py).
  images: { unoptimized: true },
  headers: async () =>
    ["/_next/static/:path+", "/fonts/:path+", "/favicon.ico", "/icon.svg"].map((source) => ({
      source,
      headers: [{ key: "Content-Security-Policy", value: FILES_POLICY }],
    })),
};

export default nextConfig;
