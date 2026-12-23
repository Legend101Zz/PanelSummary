import type { NextConfig } from "next";

// NEXT_PUBLIC_API_URL (default http://localhost:8000, see lib/api.ts) is inlined at build time.
/** The session cookie: its name on https, and on this machine (backend/app/sessions.py). */
const SESSION_COOKIES = ["__Host-ps_session", "ps_session"];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The reader must stay free of chrome that is not ours, even in dev.
  devIndicators: { buildActivity: false, appIsrStatus: false },
  // `/` is no page of its own: a visitor starts in the feed, a signed-in person on their shelf. It goes by the cookie alone (no question to the
  // API, so no wait): a person whose session has ended lands on the shelf as a guest.
  async redirects() {
    return [
      { source: "/", missing: SESSION_COOKIES.map((key) => ({ type: "cookie" as const, key })), destination: "/feed", permanent: false },
      { source: "/", destination: "/shelf", permanent: false },
    ];
  },
  // Where `/` leads changes with every sign-in and sign-out, so nobody may keep the answer.
  async headers() {
    return [{ source: "/", headers: [{ key: "Cache-Control", value: "no-store" }] }];
  },
};

export default nextConfig;
