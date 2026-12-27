import { NextResponse, type NextRequest } from "next/server";
import { API_URL } from "@/lib/api";
import { hostsPolicy, policy } from "@/lib/csp";
import { underLink } from "@/lib/shareAddress";

const CSP = "content-security-policy";

/**
 * Every page gets the policy of lib/csp.ts with a nonce of its own. Next takes the nonce from the policy on the request and puts it on its scripts;
 * the root layout takes it from x-nonce for the head script. Both work only on a page that is rendered for this request, not on one from the build.
 */
export function middleware(request: NextRequest) {
  const production = process.env.NODE_ENV === "production";
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
  const csp = policy({ nonce, api: API_URL, dev: !production });
  const both = `${csp}, ${hostsPolicy({ api: API_URL, dev: !production })}`; // a comma stands between two policies
  // /dev/components is the component gallery. It is for development only: a production build answers 404 (#94).
  // The page calls notFound() too, but a streamed page has sent its status (200) before notFound() runs, so the status is set here.
  // A plain answer, not a rewrite: started with `-H 127.0.0.1` behind an https proxy, Next takes any rewrite address for another
  // server and answers 500.
  if (production && /^\/dev(\/|$)/.test(request.nextUrl.pathname)) {
    return new NextResponse("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", [CSP]: both } });
  }
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set(CSP, csp);
  // a robot that does not say who it is: next.config.ts (htmlLimitedBots) is not asked about it, and it would get the tags too late
  if (!headers.get("user-agent")) headers.set("user-agent", "unknown");
  const response = NextResponse.next({ request: { headers } });
  response.headers.set(CSP, both);
  if (underLink(request.nextUrl.pathname)) {
    // the address itself is the secret: no other site and no other page of ours is told it, and nobody keeps the page
    response.headers.set("Referrer-Policy", "no-referrer");
    response.headers.set("X-Robots-Tag", "noindex");
    response.headers.set("Cache-Control", "no-store");
  }
  return response;
}

// Every address but the site's own files, which keep their caching. No exception for what is fetched ahead (Next's documentation has one): the
// browser may show that answer later as the page. next.config.ts gives the files a policy of their own: its list and this one must fit together.
export const config = { matcher: ["/((?!_next/static/|fonts/|favicon\\.ico$|icon\\.svg$).*)"] };
