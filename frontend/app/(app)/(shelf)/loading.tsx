import { ShelfLoading } from "@/components/shelf/ShelfScreen";

/**
 * The loading view of the shelf route only (B3ShelfLoading): the same skeleton the shelf shows while it loads its own books,
 * so the page does not change shape between the route and the data. The other routes of the group have the neutral one.
 */
export default function Loading() {
  return <ShelfLoading />;
}
