import { mayHaveWorked } from "@/components/account/deleteAccount";
import { REPORT } from "@/lib/words";

/** What to say when a report did not come back as sent. A second one of the same person does no harm: the counts are only a hint to the site owner. */
export const reportError = (e: unknown): string => (mayHaveWorked(e) ? REPORT.unclear : REPORT.failed);
