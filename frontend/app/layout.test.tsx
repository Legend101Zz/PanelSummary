import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { WholeWays } from "@/components/reader/WholeWays";
import { elementsWith } from "@/lib/testing/stage";
import RootLayout from "./layout";

vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-nonce": "bm9uY2UtMQ==" }) }));

it("every script that the layout writes carries the nonce of this request: without it the policy blocks the script", async () => {
  const html = renderToStaticMarkup(await RootLayout({ children: <p>page</p> }));
  const scripts = html.match(/<script[^>]*>/g) ?? [];
  expect(scripts.length).toBeGreaterThan(0);
  for (const tag of scripts) expect(tag).toContain('nonce="bm9uY2UtMQ=="');
  expect(html).toContain("<p>page</p>");
});

it("the guard of a secret address is no part of a page: a crash, which takes the page away, leaves it there", async () => {
  const tree = await RootLayout({ children: <p>page</p> });
  const body = elementsWith(tree, "children").find((e) => e.type === "body")!;
  expect((body.props.children as { type: unknown }[]).filter((e) => e.type === WholeWays)).toHaveLength(1);
});
