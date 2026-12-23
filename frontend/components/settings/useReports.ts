import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, getReports, type ReportedBook } from "@/lib/api";

/**
 * The site owner's list of reports. Asked for only where it is shown, and only for them. `undefined`: on its way; null: it did not come. A list
 * that is there stays when the next one does not come. `onRefused`: the server knows no such list for this person (they signed out in another tab).
 */
export function useReports(siteOwner: boolean, onRefused: () => void) {
  const [reports, setReports] = useState<ReportedBook[] | null | undefined>(undefined);
  const latest = useRef(0);
  const refused = useRef(onRefused);
  refused.current = onRefused;
  /** Ask again. What came; null when nothing did. */
  const load = useCallback(async (): Promise<ReportedBook[] | null> => {
    const mine = ++latest.current;
    try {
      const list = await getReports();
      if (mine === latest.current) setReports(list);
      return list;
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) refused.current();
      if (mine === latest.current) setReports((before) => before ?? null);
      return null;
    }
  }, []);
  useEffect(() => {
    if (siteOwner) void load();
  }, [siteOwner, load]);
  /** Change one row here: the server did it, and no list came that shows it. */
  const change = useCallback((bookId: string, now: Partial<ReportedBook>) => setReports((all) => all && all.map((r) => (r.book_id === bookId ? { ...r, ...now } : r))), []);
  return { reports, load, change };
}
