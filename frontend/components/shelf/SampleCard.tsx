"use client";

import { Button, Notice } from "@/components/ui";
import type { useSample } from "./useSample";
import styles from "./shelf.module.css";

/**
 * "Or read the sample first" on the empty shelf: a quiet link, shown only when the server has the sample. A click installs it
 * (no model call) and opens the reader. Its room is there before and without it: the stand and the words around it stay where they are.
 */
export function SampleCard({ sample }: { sample: ReturnType<typeof useSample> }) {
  if (!sample.live || sample.mode === "none") return <div aria-hidden="true" className={styles.sample} data-reserve="sample" />;
  const href = sample.hrefFor();
  return (
    <div className={styles.sample}>
      {href ? (
        // a person who cannot install it: a link to the public copy, never a POST
        <Button variant="quiet" size="sm" href={href}>
          Or read the sample first
        </Button>
      ) : (
        <Button
          variant="quiet"
          size="sm"
          loading={sample.opening}
          accessibleName={sample.opening ? "Or read the sample first: opening" : undefined}
          onClick={() => sample.open()}
        >
          {sample.opening ? "Opening" : "Or read the sample first"}
        </Button>
      )}
      {sample.error ? (
        <Notice tone="needs" role="alert" title="The sample could not be opened.">
          {sample.error}
        </Notice>
      ) : null}
    </div>
  );
}
