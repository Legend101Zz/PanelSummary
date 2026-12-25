/** Times of the server's day, said by the reader's own calendar and clock. */

/** The calendar day in a time zone, as a day number, so two days can be compared. */
function dayNumber(at: Date, timeZone: string | undefined): number {
  const part: Record<string, number> = {};
  for (const p of new Intl.DateTimeFormat("en-US", { timeZone, calendar: "gregory", numberingSystem: "latn", year: "numeric", month: "numeric", day: "numeric" }).formatToParts(at)) part[p.type] = Number(p.value);
  return Date.UTC(part.year, part.month - 1, part.day) / 86_400_000;
}

/** Whether the reader's own language writes the time with am and pm. */
const readsTwelveHours = (): boolean => new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12 ?? false;

/**
 * When something comes back: "today at 5:30 am", "tomorrow at 5:30 am" (or "at 05:30" for a reader with a 24 hour clock). The day is
 * the reader's, not the server's: 00:00 UTC is an afternoon in Los Angeles. A day further away is named by its date. Empty for a time that
 * cannot be read. `timeZone` and `hour12` are for tests: the reader's own when they are left out.
 */
export function backAt(iso: string, now: Date, timeZone?: string, hour12: boolean = readsTwelveHours()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const clock = new Intl.DateTimeFormat("en-US", hour12 ? { timeZone, hour: "numeric", minute: "2-digit", hour12: true } : { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .format(at)
    .replace(/\s/g, " ") // some browsers put a narrow no-break space before am and pm
    .toLowerCase();
  const days = dayNumber(at, timeZone) - dayNumber(now, timeZone);
  const day = days === 0 ? "today" : days === 1 ? "tomorrow" : `on ${new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "long" }).format(at)}`;
  return `${day} at ${clock}`;
}
