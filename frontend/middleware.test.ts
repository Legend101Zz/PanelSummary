import { afterEach, describe, expect, it, vi } from "vitest";
import { middleware } from "./middleware";

// Behind the proxy, a rewrite on a production server was proxied to "another server", and /dev/components answered 500
// where it must answer 404. So the answer is made here, with no rewrite.
describe("middleware on /dev", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("answers a plain 404 itself on a production build", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const response = middleware();
    expect(response.status).toBe(404);
    expect(response.headers.get("x-middleware-rewrite")).toBeNull();
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await response.text()).toBe("Not found");
  });

  it("lets the request go on outside production", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(middleware().headers.get("x-middleware-next")).toBe("1");
  });
});
