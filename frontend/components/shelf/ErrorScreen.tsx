"use client";

import { useEffect } from "react";
import { Button, RetryIcon, ShelfIcon, TextLink } from "@/components/ui";
import { GITHUB_URL } from "@/lib/words";
import { PageShell } from "./PageShell";
import { StateScreen } from "./StateScreen";

/**
 * The crash page (B3Crash): inside the app frame. One plain sentence and two actions: Try again (the orange one: it reloads
 * the page, as before) and the shelf. The error id (Next's digest) is shown quietly when there is one. No error text and
 * no stack trace on the page: the detail goes to the console for the person who reports it.
 */
export function ErrorScreen({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => {
    document.title = "Error | PanelSummary";
    console.error(error);
  }, [error]);
  return (
    <PageShell>
      <StateScreen
        word="KRAK!"
        torn
        title="Something broke on this page."
        actions={
          <>
            <Button variant="primary" size="lg" iconStart={<RetryIcon size={22} />} onClick={() => window.location.reload()}>
              Try again
            </Button>
            <Button href="/" variant="secondary" size="lg" iconStart={<ShelfIcon size={22} />}>
              Go to my shelf
            </Button>
          </>
        }
        note={
          <>
            If it keeps happening, it’s on our side.{error.digest ? ` Error ID ${error.digest}.` : ""}{" "}
            <TextLink href={`${GITHUB_URL}/issues/new`} rel="noopener noreferrer">
              Report it on GitHub
            </TextLink>
          </>
        }
      >
        Your books and pages are safe. Try again to reload the page.
      </StateScreen>
    </PageShell>
  );
}
