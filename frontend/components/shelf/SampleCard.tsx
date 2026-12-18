"use client";

import { Button, Notice } from "@/components/ui";
import type { useSample } from "./useSample";
import styles from "./shelf.module.css";

/**
 * "Or read the sample first" on the empty shelf: a quiet link, shown only when the server has the sample. Until the feed
 * exists, the sample is the only manga a new visitor can read. A click installs it (no model call) and opens the reader.
 */
export function SampleCard({ sample }: { sample: ReturnType<typeof useSample> }) {
  if (!sample.live) return null;
  return (
    <div className={styles.sample}>
      <Button
        variant="quiet"
        size="sm"
        loading={sample.opening}
        accessibleName={sample.opening ? "Or read the sample first: opening" : undefined}
        onClick={() => sample.open()}
      >
        {sample.opening ? "Opening" : "Or read the sample first"}
      </Button>
      {sample.error ? (
        <Notice tone="needs" role="alert" title="The sample could not be opened.">
          {sample.error}
        </Notice>
      ) : null}
    </div>
  );
}
