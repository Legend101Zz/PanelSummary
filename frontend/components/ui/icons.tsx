/**
 * App icon set (design B, components.md section 32). Line icons drawn in currentColor, round caps and
 * joins, no fills (only the pressed moon fills). Decorative by default (aria-hidden). Pass `title` to name one.
 * The design B icons sit on a 24 x 24 grid with a 2.4 grid-unit line, as in the frames: the line grows with
 * the size (2 px at 20 px). Pass `strokeWidth` for the heavier lines the frames use (3 for bold ticks and
 * close, 2.6 in status boxes, 3.2 in the section checkbox, 2 for the big file icon).
 * The few icons with no design B twin (info, moon, menu, chevron up and down, dots, step marks) keep the
 * v0.2 20 x 20 grid with a 2.2 px line on screen.
 * Do not use components/Icons.tsx here: the reader owns that file.
 */
import type { ReactNode, SVGProps } from "react";

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, "children" | "width" | "height"> {
  /** Drawn size in px. Default 20. */
  size?: number;
  title?: string;
}

/** Stroke width in grid units for a 2.2 px line at the drawn size (the v0.2 20 x 20 icons). */
export const iconStroke = (size: number, line = 2.2) => (line * 20) / size;

function svg(grid: number, paths: ReactNode, stroke: (size: number) => number) {
  return function Icon({ size = 20, title, strokeWidth, ...rest }: IconProps) {
    return (
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${grid} ${grid}`}
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth ?? stroke(size)}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden={title ? undefined : true}
        role={title ? "img" : undefined}
        focusable="false"
        {...rest}
      >
        {title ? <title>{title}</title> : null}
        {paths}
      </svg>
    );
  };
}

/** A design B icon: 24 x 24 grid, 2.4 line in grid units. */
const draw = (paths: ReactNode, stroke = 2.4) => svg(24, paths, () => stroke);
/** A v0.2 icon: 20 x 20 grid, 2.2 px line on screen at any size. */
const make = (paths: ReactNode, opts: { line?: number } = {}) => svg(20, paths, (size) => iconStroke(size, opts.line));

// ---- design B icons (components.md section 32; the number is the row there) ----------------------

/** 1 · Feed: a page with a play mark. */
export const FeedIcon = draw(<><rect x="5" y="3" width="14" height="18" rx="2" /><path d="M10 9l5 3-5 3z" /></>);
/** 2 · My shelf: books on a shelf. */
export const ShelfIcon = draw(<path d="M5 4v15M10 4v15M14.5 5l4 14M3 20h18" />);
/** 3 · Settings. */
export const SettingsIcon = draw(<><circle cx="12" cy="12" r="3.2" /><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" /></>);
/** 4 · Plus: Make, Add. */
export const PlusIcon = draw(<path d="M12 5v14M5 12h14" />);
/** 5 · Arrow left: Back. */
export const ArrowLeftIcon = draw(<path d="M19 12H5M11 6l-6 6 6 6" />);
/** 6 · Open book: Read, Start reading. */
export const BookIcon = draw(<><path d="M3 5h6a3 3 0 0 1 3 3v12a2 2 0 0 0-2-2H3z" /><path d="M21 5h-6a3 3 0 0 0-3 3v12a2 2 0 0 1 2-2h7z" /></>);
/** 7 · Globe: Public. */
export const GlobeIcon = draw(<><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18" /></>);
/** 8 · Lock: Private. */
export const LockIcon = draw(<><rect x="5" y="10" width="14" height="10" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></>);
/** 9 · Envelope: Email. */
export const MailIcon = draw(<><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" /></>);
/** 10 · Circular arrow: Resume drawing, Retry failed pages, Try again. */
export const RetryIcon = draw(<><path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 4v7h-7" /></>);
/** 11 · Person: You, Sign in. */
export const PersonIcon = draw(<><circle cx="12" cy="8" r="4" /><path d="M4 21c1-4 4.5-6 8-6s7 2 8 6" /></>);
/** 12 · Chevron left: Previous. */
export const ChevronLeftIcon = draw(<path d="M15 5l-7 7 7 7" />);
/** 13 · Chevron right: Next. */
export const ChevronRightIcon = draw(<path d="M9 5l7 7-7 7" />);
/** 14 · Arrow up. */
export const ArrowUpIcon = draw(<path d="M12 19V5M6 11l6-6 6 6" />);
/** 15 · Arrow down: Put back. */
export const ArrowDownIcon = draw(<path d="M12 5v14M6 13l6 6 6-6" />);
/** 16 · Bookmark: Save, Saved. */
export const BookmarkIcon = draw(<path d="M6 3h12v18l-6-4-6 4z" />);
/** 17 · Share: a tray with an up arrow. */
export const ShareIcon = draw(<><path d="M12 3v12M7 8l5-5 5 5" /><path d="M5 13v7h14v-7" /></>);
/** 18 · X: Close, Cancel. */
export const CloseIcon = draw(<path d="M6 6l12 12M18 6L6 18" />);
/** 19 · Tick: Finished, done. */
export const CheckIcon = draw(<path d="M5 12.5l4.5 4.5L19 7" />);
/** 20 · Left-right arrows: swipe to turn. */
export const SwipeIcon = draw(<path d="M8 8l-4 4 4 4M16 8l4 4-4 4M4 12h16" />);
/** 21 · External link. */
export const ExternalIcon = draw(<><path d="M14 4h6v6M20 4l-9 9" /><path d="M18 14v6H4V6h6" /></>);
/** 22 · Sign out. */
export const SignOutIcon = draw(<path d="M15 4h4v16h-4M10 8l-4 4 4 4M6 12h11" />);
/** 23 · Bin: Delete, Remove key. */
export const BinIcon = draw(<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />);
/** 24 · Pencil: Drawing now, Generate manga. */
export const PencilIcon = draw(<><path d="M4 20l4-1 11-11-3-3L5 16z" /><path d="M14 6l3 3" /></>);
/** 25 · Pause bars: Stopped. */
export const PauseIcon = draw(<path d="M9 5v14M15 5v14" />);
/** 26 · Dashed circle: Not drawn yet. */
export const NotDrawnIcon = draw(<circle cx="12" cy="12" r="8" strokeDasharray="3 3.3" />);
/** 27 · Upload tray: Add a book, Choose a PDF. */
export const UploadIcon = draw(<><path d="M12 16V4M7 9l5-5 5 5" /><path d="M4 16v4h16v-4" /></>);
/** 28 · Arrow right: Book page, See progress. */
export const ArrowRightIcon = draw(<path d="M5 12h14M13 6l6 6-6 6" />);
/** 29 · Stacked pages: manga pages (estimate). */
export const PagesIcon = draw(<><rect x="7" y="3" width="12" height="16" rx="1" /><path d="M5 6v15h11" /></>);
/** 30 · Clock: time estimate, Testing the key. */
export const ClockIcon = draw(<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>);
/** 31 · Coins: cost estimate. */
export const CoinsIcon = draw(<><ellipse cx="12" cy="7" rx="7" ry="3" /><path d="M5 7v5c0 1.7 3.1 3 7 3s7-1.3 7-3V7M5 12v5c0 1.7 3.1 3 7 3s7-1.3 7-3v-5" /></>);
/** 32 · Warning triangle: errors, over the limit, some pages failed. */
export const ProblemIcon = draw(<><path d="M12 3l10 18H2z" /><path d="M12 10v5M12 18v.5" /></>);
/** 33 · Stop square: Stop drawing. */
export const StopIcon = draw(<rect x="6" y="6" width="12" height="12" rx="1" />);
/** 34 · Grid: All pages. */
export const GridIcon = draw(<><rect x="4" y="4" width="7" height="7" /><rect x="13" y="4" width="7" height="7" /><rect x="4" y="13" width="7" height="7" /><rect x="13" y="13" width="7" height="7" /></>);
/** 35 · Single page: Page (reader mode), This page. */
export const PageIcon = draw(<rect x="5" y="3" width="14" height="18" rx="1" />);
/** 36 · Panels: Panels (reader mode). */
export const PanelsIcon = draw(<><rect x="4" y="3" width="16" height="18" rx="1" /><path d="M4 10h16M12 10v11" /></>);
/** 37 · Document with lines: Sources. */
export const SourcesIcon = draw(<><path d="M5 4h10l4 4v12H5z" /><path d="M8 11h8M8 15h6" /></>);
/** 38 · PDF file (the frames draw it with a 2 line at 38 px). */
export const FileIcon = draw(<><path d="M6 2h8l4 4v16H6z" /><path d="M14 2v4h4" /></>);
/** 39 · Key: My own key, Waits for a key. */
export const KeyIcon = draw(<><circle cx="8" cy="15" r="4" /><path d="M11 12l9-9M16 7l3 3M14 9l2 2" /></>);
/** 40 · Ticket: Free pages. */
export const TicketIcon = draw(<><path d="M3 7h18v4a2 2 0 0 0 0 4v4H3v-4a2 2 0 0 0 0-4z" /><path d="M14 7v12" strokeDasharray="2 2" /></>);
/** 41 · Browser window: Keep this tab open. */
export const BrowserIcon = draw(<><rect x="3" y="5" width="18" height="15" rx="1" /><path d="M3 9h18M7 5v4" /></>);
/** 42 · Lightning: Test key, Calls to MiniMax. */
export const BoltIcon = draw(<path d="M13 2L4 14h7l-1 8 9-12h-7z" />);
/** 43 · Eye: Show (key). */
export const EyeIcon = draw(<><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>);
/** 44 · Link. */
export const LinkIcon = draw(<><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></>);
/** 45 · Copy: Copy link. */
export const CopyIcon = draw(<><rect x="8" y="8" width="12" height="12" rx="1" /><path d="M16 8V4H4v12h4" /></>);
/** 46 · Speech bubble (a chat app, never its real logo). */
export const ChatIcon = draw(<path d="M12 3a8.5 8.5 0 0 0-7.4 12.7L3.5 20.5l4.9-1.2A8.5 8.5 0 1 0 12 3z" />);
/** 47 · Screen with lines (a posting app, never its real logo). */
export const PostIcon = draw(<><rect x="3" y="4" width="18" height="14" rx="2" /><path d="M7 9h10M7 13h6M8 18l-2 3" /></>);
/** 48 · Paper plane (a messaging app, never its real logo). */
export const PlaneIcon = draw(<><path d="M21 3L3 11l7 2 2 7z" /><path d="M10 13l11-10" /></>);
/** 49 · Three dots: More. */
export const MoreIcon = draw(<><circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" /></>);

// ---- v0.2 icons with no design B twin -------------------------------------------------------------

export const InfoIcon = make(
  <>
    <circle cx="10" cy="10" r="7.4" />
    <path d="M10 9.2v4.4" />
    <path d="M10 6.3v.1" />
  </>,
);
export const MoonIcon = make(<path d="M16.5 12.5A7 7 0 0 1 7.5 3.5a7 7 0 1 0 9 9z" />);
/** The pressed moon: the one filled icon. */
export function MoonFilledIcon(props: IconProps) {
  return <MoonIcon {...props} fill="currentColor" />;
}
export const MenuIcon = make(<path d="M3 6h14M3 10h14M3 14h14" />);
export const ChevronDownIcon = make(<path d="M5 7.5l5 5 5-5" />);
export const ChevronUpIcon = make(<path d="M5 12.5l5-5 5 5" />);
/** Three dots in a row. The loading dots use a wider line so they read as dots. */
export const DotsIcon = make(<path d="M4 10v.01M10 10v.01M16 10v.01" />, { line: 3.4 });
/** Step marks (v0.2). The step list now draws its own marks: a tick, a pencil, an empty dashed square. */
export const StepNowIcon = make(
  <>
    <circle cx="10" cy="10" r="7.4" />
    <path d="M8.6 7.2v5.6l4.4-2.8z" />
  </>,
);
export const StepNextIcon = make(<circle cx="10" cy="10" r="7.4" />);
/** The v0.2 wordmark's mark (the old header, now removed). The design B mark is `Mark` in Mark.tsx. */
export function PanelMark({ width = 14, height = 20 }: { width?: number; height?: number }) {
  return (
    <svg width={width} height={height} viewBox="0 0 18 26" fill="none" stroke="currentColor" strokeWidth={2.6} aria-hidden="true" focusable="false">
      <rect x="1" y="1" width="16" height="24" />
      <path d="M1 10h16M9 10v15M1 18h8" />
    </svg>
  );
}
