import { ApiError } from "@/lib/api";
import { Button, Notice, TextLink } from "@/components/ui";
import styles from "./source.module.css";

/** The server's own sentence about a page it gave no picture of, and whether trying again can help. Null: nothing of its own to say. */
export type PageProblem = { text: string; retry: boolean } | null;

/** 422: the page is too heavy or cannot be shown, now and later. 503: too many pages at once, for the moment. */
export function pageProblem(e: unknown): PageProblem {
  if (!(e instanceof ApiError) || (e.status !== 422 && e.status !== 503) || /^The server answered \d+$/.test(e.message)) return null;
  return { text: e.message, retry: e.status === 503 };
}

/** In the place of a page picture that did not come: why, "Try again" where that can help, and the way back. */
export function PageFailed({ problem, onRetry, back, backLabel }: { problem: PageProblem; onRetry: () => void; back: string; backLabel: string }) {
  return (
    <div className={styles.state}>
      {problem ? (
        <Notice tone="needs" role="alert" title={problem.text} />
      ) : (
        <Notice tone="needs" role="alert" title="This page could not be shown.">
          Try again, or go to another PDF page.
        </Notice>
      )}
      <div className={styles.actions}>
        {problem && !problem.retry ? null : (
          <Button variant="primary" size="md" onClick={onRetry}>
            Try again
          </Button>
        )}
        <TextLink href={back}>{backLabel}</TextLink>
      </div>
    </div>
  );
}
