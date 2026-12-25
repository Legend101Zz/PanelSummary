import { ANDERSEN_SAMPLE_ID } from "@/components/shelf/sampleFacts";
import { sampleHref } from "@/components/shelf/useSample";
import { listSamples } from "@/lib/api";

/** Where "Read the example first" leads: the public copy of the sample. null when this site has none. */
export async function exampleHref(): Promise<string | null> {
  const copy = (await listSamples()).find((sample) => sample.id === ANDERSEN_SAMPLE_ID);
  return copy?.installed && copy.book_id && copy.edition_id ? sampleHref({ book_id: copy.book_id, edition_id: copy.edition_id }) : null;
}
