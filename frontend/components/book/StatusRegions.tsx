/**
 * The page's two standing live regions. They are there from the first paint and only their text changes, so a change is read out once.
 * The run's line (page 1 is ready, the run stopped) and the words of a check (startCheck.ts) have one each: a status region is read as a
 * whole, so two sentences in one region would be run together and the run's line read again with each change of the check's words.
 */
export function StatusRegions({ run, note }: { run: string; note: string | null }) {
  return (
    <>
      <p className="sr-only" role="status">
        {run}
      </p>
      <p className="sr-only" role="status">
        {note ?? ""}
      </p>
    </>
  );
}
