import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { middleware } from "./middleware";

// Behind the proxy the request says it came in over https while this server listens on plain http. A rewrite to an address that
// Next takes for another server is proxied there, and /dev/components answered 500 where it must answer 404.
describe("middleware on a production build", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "production");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const target = (response: Response) => new URL(response.headers.get("x-middleware-rewrite")!);

  it("answers 404 from the same address the request came in on", () => {
    const request = new NextRequest("http://localhost:3100/dev/components", { headers: { "x-forwarded-proto": "https", host: "panels.example.test" } });
    const response = middleware(request);
    expect(response.status).toBe(404);
    expect(target(response).origin).toBe(request.nextUrl.origin);
    expect(target(response).pathname).toBe("/_not-found-dev-gallery");
  });

  it("follows request.nextUrl, not request.url", () => {
    const request = new NextRequest("https://localhost:3100/dev/components");
    request.nextUrl.protocol = "http:";
    const response = middleware(request);
    expect(response.status).toBe(404);
    expect(target(response).origin).toBe("http://localhost:3100");
    expect(target(response).pathname).toBe("/_not-found-dev-gallery");
  });
});
