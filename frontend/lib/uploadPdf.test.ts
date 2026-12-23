import { afterEach, describe, expect, it, vi } from "vitest";
import { uploadPdf } from "./api";

/** An upload answered with `status` and `response` (what the browser made of the body: null when it is not JSON). */
function answered(status: number, response: unknown) {
  vi.stubGlobal(
    "XMLHttpRequest",
    class {
      upload = {};
      status = status;
      response = response;
      onload = () => undefined;
      open() {}
      send() {
        this.onload();
      }
    },
  );
  return uploadPdf(new File(["%PDF"], "a.pdf")).catch((e) => e);
}
afterEach(() => vi.unstubAllGlobals());

describe("uploadPdf: the reason of a refusal", () => {
  it("is the server's sentence", async () => {
    expect(await answered(429, { detail: "Try again tomorrow." })).toMatchObject({ status: 429, message: "Try again tomorrow." });
  });
  it("is the bare status when there is no sentence: not JSON, none, or an empty one", async () => {
    for (const body of [null, {}, { detail: "" }, { detail: " " }]) expect(await answered(500, body)).toMatchObject({ status: 500, message: "The server answered 500" });
  });
});
