import { Fragment } from "react";
import { TextLink } from "@/components/ui/TextLink";
import { PRIVACY_SECTIONS, PRIVACY_TITLE, PRIVACY_UPDATED } from "@/lib/words";
import type { PrivacyPart } from "@/lib/words";
import styles from "./privacy.module.css";

/** One paragraph: its runs of words, with the links in them. */
function Paragraph({ parts }: { parts: readonly PrivacyPart[] }) {
  return (
    <p className={styles.p}>
      {parts.map((part, i) =>
        typeof part === "string" ? (
          <Fragment key={i}>{part}</Fragment>
        ) : (
          <TextLink key={i} href={part.href} rel="noopener noreferrer">
            {part.link}
          </TextLink>
        ),
      )}
    </p>
  );
}

/**
 * /privacy: what the site keeps, sends and shows, in plain words (lib/words.ts). A static page that anyone can read, signed in
 * or not: it asks the server for nothing. The sections are set like the landing's: the heading beside the text, under a rule.
 */
export function PrivacyScreen() {
  return (
    <main id="main" className={styles.main}>
      <h1 className={styles.h1}>{PRIVACY_TITLE}</h1>
      <p className={styles.updated}>{PRIVACY_UPDATED}</p>
      {PRIVACY_SECTIONS.map((s) => (
        <section key={s.id} className={styles.section} aria-labelledby={`privacy-${s.id}`}>
          <h2 id={`privacy-${s.id}`} className={styles.h2}>
            {s.title}
          </h2>
          <div className={styles.body}>
            {s.paragraphs.map((parts, i) => (
              <Paragraph key={i} parts={parts} />
            ))}
          </div>
        </section>
      ))}
    </main>
  );
}
