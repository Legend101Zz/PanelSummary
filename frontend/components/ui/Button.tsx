import Link from "next/link";
import type { ButtonHTMLAttributes, ReactElement, ReactNode } from "react";
import { useId } from "react";
import { fetchAhead } from "@/lib/fetchAhead";
import { DotsIcon } from "./icons";
import { cx } from "./cx";
import styles from "./Button.module.css";

/** danger has no look of its own in design B: it is the secondary button; the word and the bin icon say it. */
export type ButtonVariant = "primary" | "secondary" | "quiet" | "danger";
/** lg = 56 px, md = 48 px, sm = 44 px. */
export type ButtonSize = "lg" | "md" | "sm";

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "aria-label"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** The visible label. Labels never wrap. */
  children: ReactNode;
  /**
   * The accessible name, when it must differ from the visible label.
   * A busy button shows "Starting" and is named "Generate manga: starting".
   */
  accessibleName?: string;
  /** Renders a link (an anchor) that looks like the button. */
  href?: string;
  /** Links only. false: the page behind the link is not fetched before it is pressed (the link would tell the server what is on the screen). */
  prefetch?: false;
  iconStart?: ReactNode;
  iconEnd?: ReactNode;
  /** Busy: three still dots before the label (the label is a verb such as "Starting"). The button is off. */
  loading?: boolean;
  /** Off, with a reason. The reason is written beside the button, in words. Needs `disabled`. */
  why?: ReactNode;
  fullWidth?: boolean;
}

/** The data-* attributes of a button (test hooks): the only extra attributes a link button keeps. */
function dataAttributes(rest: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(rest).filter(([k]) => k.startsWith("data-")));
}

/**
 * Design B buttons: primary (orange, ink lettering: the one main action of a screen), secondary (card),
 * quiet (underlined, no frame). A 3 px ink outline and a hard shadow; pressed drops the shadow.
 * Off (disabled or busy) is aria-disabled: the button stays focusable so its reason can be found,
 * it has no click handler and it never submits a form. Errors never show on a button: use a Notice.
 */
export function Button({
  variant = "secondary",
  size = "md",
  children,
  accessibleName,
  href,
  prefetch,
  iconStart,
  iconEnd,
  loading = false,
  disabled = false,
  why,
  fullWidth = false,
  className,
  type = "button",
  onClick,
  "aria-current": ariaCurrent,
  ...rest
}: ButtonProps) {
  const whyId = useId();
  const off = disabled || loading;
  const cls = cx(styles.btn, styles[variant], styles[size], fullWidth && styles.full, off && styles.off, className);
  const inner = (
    <>
      {loading ? <DotsIcon size={20} /> : iconStart}
      <span>{children}</span>
      {!loading && iconEnd}
    </>
  );
  let el: ReactElement;
  if (href && !off) {
    el = (
      <Link href={href} prefetch={prefetch ?? fetchAhead(href)} className={cls} aria-label={accessibleName} aria-current={ariaCurrent} {...dataAttributes(rest)}>
        {inner}
      </Link>
    );
  } else {
    el = (
      <button
        {...rest}
        type={off ? "button" : type}
        className={cls}
        onClick={off ? undefined : onClick}
        aria-disabled={off || undefined}
        aria-busy={loading || undefined}
        aria-label={accessibleName}
        aria-current={ariaCurrent}
        aria-describedby={why ? whyId : rest["aria-describedby"]}
      >
        {inner}
      </button>
    );
  }
  if (!why) return el;
  return (
    <span className={styles.wrap}>
      {el}
      <span id={whyId} className={styles.why}>
        {why}
      </span>
    </span>
  );
}
