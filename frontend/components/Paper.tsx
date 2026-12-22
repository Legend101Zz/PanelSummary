/**
 * Paper objects: the manuscript sheet (pencil-blue guides and crop marks, used
 * for anything not inked yet).
 */
import type { ReactNode } from "react";
import styles from "./Paper.module.css";

/** Manga manuscript paper: inner frame, trim line and crop marks in non-photo blue. */
export function ManuscriptGuides({ tone = "pencil" }: { tone?: "pencil" | "redpen" }) {
  const c = (x: number, y: number, dx: number, dy: number) => `M${x} ${y - dy * 10}V${y}M${x - dx * 10} ${y}H${x}`;
  const marks = [c(14, 14, 1, 1), c(186, 14, -1, 1), c(14, 286, 1, -1), c(186, 286, -1, -1)].join("");
  const centres = "M100 3V11M96 7H104M100 289V297M96 293H104M3 150H11M7 146V154M189 150H197M193 146V154";
  return (
    <svg className={`${styles.guides} ${tone === "redpen" ? styles.guidesRedpen : ""}`} viewBox="0 0 200 300" preserveAspectRatio="none" aria-hidden="true">
      <path d={marks + centres} />
      <rect x="26" y="32" width="148" height="236" className={styles.innerFrame} />
    </svg>
  );
}

export function Sheet({
  children,
  tone = "pencil",
  className = "",
  busy = false,
}: {
  children?: ReactNode;
  tone?: "pencil" | "redpen";
  className?: string;
  busy?: boolean;
}) {
  return (
    <div data-tone={tone} className={`${styles.sheet} ${tone === "redpen" ? styles.sheetRedpen : ""} ${busy ? styles.busy : ""} ${className}`}>
      <ManuscriptGuides tone={tone} />
      {children ? <div className={styles.sheetContent}>{children}</div> : null}
    </div>
  );
}
