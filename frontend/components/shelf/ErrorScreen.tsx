"use client";

import { useEffect } from "react";
import { Button, RetryIcon, ShelfIcon, TextLink } from "@/components/ui";
import { useSignedIn } from "@/lib/me";
import { GITHUB_URL, shelfButton } from "@/lib/words";
import { PageShell } from "./PageShell";
import { StateScreen } from "./StateScreen";

/**
 * The crash page (B3Crash): inside the app frame. One plain sentence and two actions: Reload (the orange one: it reloads
 * the page, as before) and the shelf. The error id (Next's digest) is shown quietly when there is one. No error text and
 * no stack trace on the page: the detail goes to the console for the person who reports it.
 */
export function ErrorScreen({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => {
    document.title = "Error | PanelSummary";
    console.error(error);
  }, [error]);
  const signedIn = useSignedIn();
  return (
    <PageShell>
      <StateScreen
        word="KRAK!"
        torn
        title="Something broke on this page."
        actions={
          <>
            <Button variant="primary" size="lg" iconStart={<RetryIcon size={22} />} onClick={() => window.location.reload()}>
              Reload
            </Button>
            <Button href="/shelf" variant="secondary" size="lg" iconStart={<ShelfIcon size={22} />}>
              {shelfButton(signedIn)}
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
        Your books and pages are safe. Reload to try again.
      </StateScreen>
    </PageShell>
  );
}
