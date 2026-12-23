import { NextResponse } from "next/server";

// /dev/components is the component gallery. It is for development only: a production build answers 404 (#94).
// The page calls notFound() too, but a streamed page has sent its status (200) before notFound() runs, so the status is set here.
// A plain answer, not a rewrite: started with `-H 127.0.0.1` behind an https proxy, Next takes any rewrite address for another
// server and answers 500.
export function middleware() {
  if (process.env.NODE_ENV === "production") {
    return new NextResponse("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  return NextResponse.next();
}

export const config = { matcher: ["/dev/:path*"] };
