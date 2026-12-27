import Link from "next/link";
import { fetchAhead } from "@/lib/fetchAhead";
import { SHARED } from "@/lib/words";
import styles from "./SharedStrip.module.css";

/** Over the reader of a shared page (B4Guest): who shared it, and the way to more. Not for the person who made it. */
export function SharedStrip({ title, maker }: { title: string; maker: string }) {
  return (
    <div role="note" className={styles.strip}>
      <div className={styles.row}>
        <p className={styles.says}>
          <b>@{maker}</b>
          {SHARED.shared}
          <bdi className={styles.title}>{title}</bdi>
          {SHARED.withYou}
        </p>
        <Link href="/feed" prefetch={fetchAhead("/feed")} className={styles.feed}>
          {SHARED.feed}
        </Link>
      </div>
    </div>
  );
}
