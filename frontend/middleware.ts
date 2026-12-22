import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

// /dev/components is the component gallery. It is for development only: a production build answers 404 (#94).
// The page calls notFound() too, but a streamed page has sent its status (200) before notFound() runs, so the status is set here.
// The rewrite is a clone of request.nextUrl with only the path changed, not an address built from request.url.
export function middleware(request: NextRequest) {
  if (process.env.NODE_ENV === "production") {
    const url = request.nextUrl.clone();
    url.pathname = "/_not-found-dev-gallery";
    return NextResponse.rewrite(url, { status: 404 });
  }
  return NextResponse.next();
}

export const config = { matcher: ["/dev/:path*"] };
