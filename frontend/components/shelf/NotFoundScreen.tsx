import { FEATURES } from "@/lib/features";
import { Button, FeedIcon, ShelfIcon } from "@/components/ui";
import { NOT_HERE, notFoundLine } from "@/lib/words";
import { PageShell } from "./PageShell";
import { StateScreen } from "./StateScreen";

/**
 * The 404 page (B3NotFound): inside the app frame, so the rail or the tab bar is there too. One orange way back:
 * the feed when the feed exists (it does not yet), otherwise the shelf.
 */
export function NotFoundScreen() {
  const feed = FEATURES.feed;
  return (
    <PageShell>
      <StateScreen
        word="HUH?!"
        title="This page is not here."
        actions={
          <>
            {feed ? (
              <Button href="/feed" variant="primary" size="lg" iconStart={<FeedIcon size={22} />}>
                Go to the feed
              </Button>
            ) : null}
            <Button href="/" variant={feed ? "secondary" : "primary"} size="lg" iconStart={<ShelfIcon size={22} />}>
              Go to my shelf
            </Button>
          </>
        }
      >
        {notFoundLine(FEATURES)}
      </StateScreen>
    </PageShell>
  );
}

/**
 * A manga that does not exist or is not for this person (a private one answers like a missing one), inside the app frame of
 * the book route (the frame is already there): the same page as the 404, with its own sentences. The one orange control is the way back to the shelf.
 */
export function BookNotFound() {
  return (
    <StateScreen
      word="HUH?!"
      title={NOT_HERE.title}
      actions={
        <Button href="/" variant="primary" size="lg" iconStart={<ShelfIcon size={22} />}>
          Go to my shelf
        </Button>
      }
    >
      {NOT_HERE.hint}
    </StateScreen>
  );
}
