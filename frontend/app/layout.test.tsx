import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import RootLayout from "./layout";

vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-nonce": "bm9uY2UtMQ==" }) }));

it("every script that the layout writes carries the nonce of this request: without it the policy blocks the script", async () => {
  const html = renderToStaticMarkup(await RootLayout({ children: <p>page</p> }));
  const scripts = html.match(/<script[^>]*>/g) ?? [];
  expect(scripts.length).toBeGreaterThan(0);
  for (const tag of scripts) expect(tag).toContain('nonce="bm9uY2UtMQ=="');
  expect(html).toContain("<p>page</p>");
});
